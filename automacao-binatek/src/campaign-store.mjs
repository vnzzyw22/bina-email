import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  campaignContacts, check, finalStates, heartbeatMs, isCode, isHash, isUuid, leaseMs,
  parseConnection, retentionMs, slots, taskStates,
} from './campaign-protocol.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const json = (value) => JSON.stringify(value)
const active = "state NOT IN ('completed','completed_with_errors','cancelled','expired')"
const terminalTasks = "('created','existing','previous','blocked')"
// O código vai embutido no instalador baixado: 30 minutos cobrem baixar, extrair e executar. Continua de uso único.
const pairTtl = 30 * 60_000
const reasons = new Set(['outlook', 'account', 'template', 'uncertain', 'batch', 'history'])
const get = async (db, sql, params = []) => (await db.query(sql, params)).rows[0]
const publicAgent = (row, now) => ({
  id: row.id, label: row.label, lastSeen: Number(row.seen_at), connected: now - Number(row.seen_at) < heartbeatMs,
  connection: row.connection, probe: row.probe,
})

function encryption(key) {
  return {
    seal(value, context) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(context))
      const result = Buffer.concat([cipher.update(json(value)), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), result]).toString('base64')
    },
    open(value, context) {
      const data = Buffer.from(value, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      decipher.setAAD(Buffer.from(context))
      decipher.setAuthTag(data.subarray(12, 28))
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString())
    },
  }
}

const contextFor = (id, agent, owner) => id + ':' + agent + ':' + owner
const online = (agent, now) => now - Number(agent.seen_at) < heartbeatMs && agent.connection.status === 'ready'

export function createCampaignStore(db, key, { clock = Date.now } = {}) {
  const crypto = encryption(key)
  function expire(tx, now) {
    return tx.query(`UPDATE binatek_queue.binatek_campaigns SET state='expired', payload=NULL, lease=NULL, lease_until=NULL,
      updated_at=$1 WHERE expires_at <= $1 AND payload IS NOT NULL`, [now])
  }

  async function rateLimit(tx, bucket, now, max) {
    const limit = await get(tx, `INSERT INTO binatek_queue.binatek_rate_limits AS r (bucket,minute_start,attempts) VALUES ($1,$2,1)
      ON CONFLICT(bucket) DO UPDATE SET minute_start=EXCLUDED.minute_start,
      attempts=CASE WHEN r.minute_start=EXCLUDED.minute_start THEN LEAST(r.attempts+1,$3+1) ELSE 1 END RETURNING attempts`,
    [bucket, Math.floor(now / 60_000), max])
    return limit.attempts <= max
  }

  const withAgent = (credential, operation) => db.transaction(async (tx) => {
    const agent = await get(tx, 'SELECT * FROM binatek_queue.binatek_agents WHERE credential=$1 AND revoked_at IS NULL FOR UPDATE', [hash(credential)])
    check(agent, 'Agente não autorizado.', 401)
    return operation(tx, agent, clock())
  })

  async function issue(owner) {
    const result = await db.transaction(async (tx) => {
      const now = clock()
      if (!(await rateLimit(tx, 'issue:' + owner, now, 5))) return null
      const code = randomBytes(16).toString('hex')
      await tx.query('DELETE FROM binatek_queue.binatek_pair_codes WHERE expires_at <= $1', [now])
      await tx.query('INSERT INTO binatek_queue.binatek_pair_codes (digest,owner,expires_at) VALUES ($1,$2,$3)',
        [hash(code), owner, now + pairTtl])
      return { code, expiresAt: now + pairTtl }
    })
    check(result, 'Aguarde antes de gerar outro código.', 429)
    return result
  }

  async function pair(input) {
    const result = await db.transaction(async (tx) => {
      const now = clock()
      if (!(await rateLimit(tx, 'pair', now, 40))) return { limited: true }
      if (!isCode(input.code)) return null
      const entry = await get(tx, 'DELETE FROM binatek_queue.binatek_pair_codes WHERE digest=$1 AND expires_at>$2 RETURNING owner',
        [hash(input.code), now])
      if (!entry) return null
      const id = randomUUID()
      const token = randomBytes(32).toString('base64url')
      const label = 'Notebook ' + id.slice(0, 8)
      await tx.query('INSERT INTO binatek_queue.binatek_agents (id,owner,credential,label,seen_at,connection) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, entry.owner, hash(token), label, 0, json({ status: 'checking' })])
      return { id, token, label }
    })
    check(!result?.limited, 'Aguarde antes de tentar novamente.', 429)
    check(result, 'Código inválido, expirado ou já utilizado.', 401)
    return result
  }

  async function dashboard(owner, id) {
    const now = clock()
    const view = (row) => row && !finalStates.has(row.state) && Number(row.expires_at) <= now
      ? { ...row, state: 'expired', pausePending: false } : row
    const agents = (await db.query('SELECT * FROM binatek_queue.binatek_agents WHERE owner=$1 AND revoked_at IS NULL ORDER BY seen_at DESC', [owner]))
      .rows.map((row) => publicAgent(row, now))
    const columns = 'id,agent,template,mode,stats,state,approved,error,created_at,updated_at,expires_at,lease_until'
    const list = (await db.query(`SELECT ${columns} FROM binatek_queue.binatek_campaigns WHERE owner=$1 ORDER BY created_at DESC LIMIT 20`, [owner])).rows.map(view)
    const job = id ? view(await get(db, `SELECT ${columns} FROM binatek_queue.binatek_campaigns WHERE owner=$1 AND id=$2`, [owner, id])) : list[0]
    const tasks = job ? (await db.query('SELECT id,line,state,attempts FROM binatek_queue.binatek_tasks WHERE campaign=$1 ORDER BY line', [job.id])).rows : []
    return { agents, list, job: job && { ...job, tasks, pausePending: job.state === 'paused' && Number(job.lease_until) > now } }
  }

  async function start(owner, input) {
    const { id, agent: agentId, template, fingerprint, identity, mode, confirmed } = input
    check(isUuid(id) && isUuid(agentId) && slots.has(template) && isHash(fingerprint) && isHash(identity) &&
      ['test', 'campaign'].includes(mode) && confirmed === true)
    const contacts = campaignContacts(input.contacts, mode)
    const { invalid = 0, duplicates = 0 } = input.stats ?? {}
    check([invalid, duplicates].every((n) => Number.isInteger(n) && n >= 0) &&
      contacts.length + invalid + duplicates <= 10_000)
    const stats = { valid: contacts.length, invalid, duplicates }
    const digest = createHmac('sha256', key).update('campaign-input:').update(json({
      agentId, template, fingerprint, identity, mode, contacts, stats,
    })).digest('hex')
    return db.transaction(async (tx) => {
      const now = clock()
      const agent = await get(tx, 'SELECT * FROM binatek_queue.binatek_agents WHERE owner=$1 AND id=$2 AND revoked_at IS NULL FOR UPDATE', [owner, agentId])
      check(agent, 'Notebook não autorizado.', 404)
      await expire(tx, now)
      const existing = await get(tx, 'SELECT owner,input_digest FROM binatek_queue.binatek_campaigns WHERE id=$1', [id])
      if (existing) {
        check(existing.owner === owner && existing.input_digest === digest, 'O identificador já está vinculado a outro lote.', 409)
        return { id }
      }
      check(online(agent, now) && agent.connection.identity === identity && agent.connection.mode === mode,
        'O agente está desconectado ou a conta e a pasta mudaram. Verifique a conexão novamente.', 409)
      check(agent.connection.templates[template] === fingerprint, 'O modelo instalado no notebook é diferente da prévia.', 409)
      check(!(await get(tx, `SELECT id FROM binatek_queue.binatek_campaigns WHERE owner=$1 AND ${active}`, [owner])),
        'Já existe uma campanha ativa neste painel.', 409)
      const payload = crypto.seal(contacts, contextFor(id, agentId, owner))
      const inserted = await get(tx, `INSERT INTO binatek_queue.binatek_campaigns
        (id,agent,owner,input_digest,template,fingerprint,identity,mode,payload,stats,state,created_at,updated_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'reviewing',$11,$11,$12) ON CONFLICT DO NOTHING RETURNING id`,
      [id, agentId, owner, digest, template, fingerprint, identity, mode, payload, json(stats), now, now + retentionMs])
      check(inserted, 'Já existe uma campanha ativa ou o identificador do lote foi usado.', 409)
      const tasks = contacts.map(({ line }) => ({ id: randomUUID(), line }))
      await tx.query(`INSERT INTO binatek_queue.binatek_tasks (id,campaign,line,created_at,updated_at)
        SELECT id,$1,line,$2,$2 FROM jsonb_to_recordset($3::jsonb) AS t(id uuid,line int)`, [id, now, json(tasks)])
      return { id }
    })
  }

  async function control(owner, input) {
    const { action, id } = input
    check(isUuid(id))
    return db.transaction(async (tx) => {
      const now = clock()
      if (action === 'refresh' || action === 'revoke') {
        const agent = await get(tx, 'SELECT id FROM binatek_queue.binatek_agents WHERE owner=$1 AND id=$2 AND revoked_at IS NULL FOR UPDATE', [owner, id])
        check(agent, 'Notebook não autorizado.', 404)
        if (action === 'refresh') await tx.query('UPDATE binatek_queue.binatek_agents SET probe=probe+1 WHERE id=$1', [id])
        else {
          await tx.query('UPDATE binatek_queue.binatek_agents SET revoked_at=$2 WHERE id=$1', [id, now])
          await tx.query(`UPDATE binatek_queue.binatek_campaigns SET state='cancelled',payload=NULL,lease=NULL,lease_until=NULL,
            updated_at=$2 WHERE agent=$1 AND ${active}`, [id, now])
        }
        return { id }
      }
      const link = await get(tx, 'SELECT agent FROM binatek_queue.binatek_campaigns WHERE id=$1 AND owner=$2', [id, owner])
      check(link, 'Campanha não encontrada.', 404)
      const agent = await get(tx, 'SELECT * FROM binatek_queue.binatek_agents WHERE id=$1 FOR UPDATE', [link.agent])
      await expire(tx, now)
      const job = await get(tx, 'SELECT * FROM binatek_queue.binatek_campaigns WHERE id=$1 FOR UPDATE', [id])
      if (action === 'pause') {
        if (job.state === 'paused') return { id }
        check(['reviewing', 'queued', 'running'].includes(job.state), 'A campanha não pode ser pausada neste estado.', 409)
        await tx.query("UPDATE binatek_queue.binatek_campaigns SET state='paused',updated_at=$2 WHERE id=$1", [id, now])
      } else if (action === 'cancel') {
        check(['paused', 'ready', 'awaiting'].includes(job.state) && (!job.lease || Number(job.lease_until) <= now),
          'Aguarde o agente confirmar a pausa para encerrar a campanha.', 409)
        await tx.query("UPDATE binatek_queue.binatek_campaigns SET state='cancelled',payload=NULL,lease=NULL,lease_until=NULL,updated_at=$2 WHERE id=$1", [id, now])
      } else {
        check(['launch', 'approve', 'resume'].includes(action), 'Ação desconhecida.')
        if (action === 'approve') {
          check(input.confirmed === true, 'Confirme a revisão do piloto.', 409)
          if (job.approved) return { id }
          check(job.state === 'awaiting', 'O piloto ainda não está disponível para aprovação.', 409)
        } else if (action === 'launch') {
          check(input.confirmed === true, 'Confirme a conta e a pasta para criar o piloto.', 409)
          if (job.launched) return { id }
          check(job.state === 'ready', 'Aguarde a conferência dos contatos no notebook.', 409)
        } else {
          if (['reviewing', 'queued', 'running'].includes(job.state)) return { id }
          check(job.state === 'paused', 'A campanha não está pausada.', 409)
          check(!job.lease || Number(job.lease_until) <= now, 'Aguarde o agente concluir a operação em curso.', 409)
        }
        check(!agent.revoked_at && online(agent, now) && agent.connection.identity === job.identity &&
          agent.connection.templates[job.template] === job.fingerprint && agent.connection.mode === job.mode,
        'Conecte o notebook original com a mesma conta, pasta e modelo.', 409)
        const launched = action === 'launch' || job.launched
        await tx.query('UPDATE binatek_queue.binatek_campaigns SET state=$2,approved=$3,launched=$4,error=NULL,updated_at=$5 WHERE id=$1',
          [id, launched ? 'queued' : 'reviewing', action === 'approve' || job.approved, launched, now])
      }
      return { id }
    })
  }

  function poll(credential, { connection, report, claim = true } = {}) {
    const status = parseConnection(connection)
    check(typeof claim === 'boolean')
    if (report) {
      check(isUuid(report.id) && isUuid(report.lease) && Array.isArray(report.tasks) && report.tasks.length <= 500)
      check(report.tasks.every((row) => isUuid(row?.id) && taskStates.has(row?.state)) &&
        new Set(report.tasks.map((row) => row.id)).size === report.tasks.length)
      check(report.outcome === undefined || ['ready', 'awaiting', 'done', 'paused', 'hold'].includes(report.outcome))
      check(report.reason === undefined || reasons.has(report.reason))
    }
    return withAgent(credential, async (tx, agent, now) => {
      await expire(tx, now)
      await tx.query('UPDATE binatek_queue.binatek_agents SET seen_at=$2, connection=$3 WHERE id=$1', [agent.id, now, json(status)])
      let job = await get(tx, `SELECT * FROM binatek_queue.binatek_campaigns WHERE agent=$1 AND ${active} FOR UPDATE`, [agent.id])
      if (!job) return { probe: agent.probe }
      const matches = report?.id === job.id && report.lease === job.lease && Number(job.lease_until) > now
      if (matches) {
        if (report.tasks.length) {
          await tx.query(`UPDATE binatek_queue.binatek_tasks AS t SET state=d.state,updated_at=$2
            FROM jsonb_to_recordset($3::jsonb) AS d(id uuid,state text) WHERE t.id=d.id AND t.campaign=$1
            AND t.state NOT IN ${terminalTasks} AND d.state <> t.state`,
          [job.id, now, json(report.tasks)])
        }
        if (report.outcome) {
          const todo = await get(tx, `SELECT count(*)::int AS n FROM binatek_queue.binatek_tasks WHERE campaign=$1 AND state IN ('pending','processing','unconfirmed')`, [job.id])
          const good = await get(tx, "SELECT count(*)::int AS n FROM binatek_queue.binatek_tasks WHERE campaign=$1 AND state IN ('created','existing')", [job.id])
          const errors = await get(tx, "SELECT count(*)::int AS n FROM binatek_queue.binatek_tasks WHERE campaign=$1 AND state IN ('failed','blocked')", [job.id])
          let next = 'paused'
          if (report.outcome === 'ready' && !job.launched && job.state === 'reviewing') next = 'ready'
          if (report.outcome === 'awaiting' && !job.approved && good.n === 1) next = 'awaiting'
          if (report.outcome === 'done' && !todo.n && (job.approved || good.n === 0)) next = errors.n ? 'completed_with_errors' : 'completed'
          await tx.query(`UPDATE binatek_queue.binatek_campaigns SET state=$2,error=$3,lease=NULL,lease_until=NULL,updated_at=$4,
            payload=CASE WHEN $5 THEN NULL ELSE payload END WHERE id=$1`,
          [job.id, next, report.reason ?? (report.outcome === 'done' && next === 'paused' ? 'batch' : null), now, finalStates.has(next)])
          return { probe: agent.probe, accepted: true }
        }
        await tx.query('UPDATE binatek_queue.binatek_campaigns SET lease_until=$2,updated_at=$3 WHERE id=$1', [job.id, now + leaseMs, now])
        const run = ['reviewing', 'running'].includes(job.state) && status.status === 'ready' && status.identity === job.identity &&
          status.mode === job.mode && status.templates[job.template] === job.fingerprint
        return { probe: agent.probe, accepted: true, run, validUntil: now + leaseMs }
      }
      if (!claim || !['reviewing', 'queued', 'running'].includes(job.state) || (job.lease && Number(job.lease_until) > now) ||
        (report && !report.outcome)) return { probe: agent.probe }
      if (status.status !== 'ready' || status.identity !== job.identity || status.mode !== job.mode ||
        status.templates[job.template] !== job.fingerprint) return { probe: agent.probe }
      const lease = randomUUID()
      await tx.query('UPDATE binatek_queue.binatek_campaigns SET state=$2,lease=$3,lease_until=$4,updated_at=$5 WHERE id=$1',
        [job.id, job.launched ? 'running' : 'reviewing', lease, now + leaseMs, now])
      const contacts = crypto.open(job.payload, contextFor(job.id, agent.id, agent.owner))
      const tasks = (await tx.query('SELECT id,line FROM binatek_queue.binatek_tasks WHERE campaign=$1 ORDER BY line', [job.id])).rows
      return { probe: agent.probe, run: true, validUntil: now + leaseMs,
        job: { id: job.id, lease, review: !job.launched, approved: job.approved, template: job.template, fingerprint: job.fingerprint,
          identity: job.identity, mode: job.mode, contacts, tasks } }
    })
  }

  function step(credential, { id, lease, task } = {}) {
    check(isUuid(id) && isUuid(lease) && isUuid(task))
    return withAgent(credential, async (tx, agent, now) => {
      const job = await get(tx, "SELECT * FROM binatek_queue.binatek_campaigns WHERE id=$1 AND agent=$2 AND lease=$3 AND state='running' AND lease_until>$4 AND expires_at>$4 FOR UPDATE",
        [id, agent.id, lease, now])
      if (!job) return { run: false }
      if (!job.approved && await get(tx, "SELECT id FROM binatek_queue.binatek_tasks WHERE campaign=$1 AND state IN ('created','existing')", [id])) {
        return { run: false }
      }
      const row = await get(tx, `UPDATE binatek_queue.binatek_tasks SET state='processing', attempts=attempts+1, updated_at=$3, last_lease=$4
        WHERE id=$1 AND campaign=$2 AND last_lease IS DISTINCT FROM $4 AND state NOT IN ${terminalTasks} RETURNING id`,
      [task, id, now, lease])
      return { run: Boolean(row) }
    })
  }

  return { issue, pair, dashboard, start, control, poll, step, purge: () => expire(db, clock()) }
}
