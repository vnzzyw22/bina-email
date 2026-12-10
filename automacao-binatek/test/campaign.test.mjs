import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, test, before, after } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { createAgent, createAgentClient, pairAgent } from '../src/agent.mjs'
import { createCampaignHandlers } from '../src/campaign-api.mjs'
import { installQueue } from '../src/campaign-migration.mjs'
import { leaseMs, retentionMs } from '../src/campaign-protocol.mjs'
import { createCampaignStore } from '../src/campaign-store.mjs'
import { importContacts } from '../src/contacts.mjs'
import { openHistory } from '../src/history.mjs'
import { template } from '../src/template.mjs'
import { account, config, ready, temporaryDirectory, temporaryHistory, workbook } from './fixtures.mjs'

const base = 'https://binatek.test'
const env = { BINATEK_WEB_USER: 'operador-teste', BINATEK_WEB_PASSWORD: randomBytes(20).toString('hex'),
  CRON_SECRET: randomBytes(20).toString('hex') }
const basic = (currentEnv) => 'Basic ' + Buffer.from(currentEnv.BINATEK_WEB_USER + ':' + currentEnv.BINATEK_WEB_PASSWORD).toString('base64')
const models = [{ id: 'padrao', status: 'ready', template }]
const contacts = (n) => Array.from({ length: n }, (_, i) => ({
  line: i + 2, name: 'Pessoa Fictícia ' + i, email: 'pessoa' + i + '@example.invalid',
}))
const agentConfig = { ...config, preferred: account.email, fallback: false }
const windowsOpenSsl = join(process.env.ProgramFiles ?? '', 'Git', 'usr', 'bin', 'openssl.exe')
const openssl = existsSync(windowsOpenSsl) ? windowsOpenSsl : 'openssl'
const canUseTls = spawnSync(openssl, ['version'], { windowsHide: true }).status === 0
let db
let runtimeDb
let endpoints
let now = Date.now()

async function panel(body, { token = basic(env), site = base, id, handlers = endpoints } = {}) {
  return handlers.panel(new Request(base + '/api/campaign' + (id ? '?id=' + id : ''), {
    headers: { ...(token && { Authorization: token }), ...(body && { 'Content-Type': 'application/json', Origin: site }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  }))
}
async function getPanel(body, options, status = 200) {
  const response = await panel(body, options)
  const result = await response.json()
  assert.equal(response.status, status, JSON.stringify(result))
  return result
}
const handleAgent = (url, options) => endpoints.agent(new Request(url, options))
const client = (token) => createAgentClient(base, token, { fetcher: handleAgent })
const freshPair = async () => pairAgent(base, (await getPanel({ action: 'pair' })).code, { fetcher: handleAgent })
const campaign = (id) => getPanel(undefined, { id }).then((result) => result.job)

function outlookMock({ entries = new Map(), failure, afterSave, probe = async () => ready } = {}) {
  const events = []
  let concurrent = 0
  const outlook = async (mode, data) => {
    if (mode === 'probe') return probe()
    assert.equal(++concurrent, 1, 'O Outlook deve receber uma operação por vez')
    try {
      events.push({ key: data.key, email: data.email, reconcile: data.reconcileOnly })
      await delay(1)
      if (entries.has(data.key)) return { ...entries.get(data.key), status: 'existing' }
      if (data.reconcileOnly) return { status: 'not-found' }
      if (failure?.(data)) throw new Error('Simulação: falha individual')
      assert.equal(data.account.email, account.email)
      assert.ok(data.subject && data.html.includes('Pessoa Fictícia'))
      const result = { status: 'created', entryId: randomUUID(), account: data.account }
      entries.set(data.key, result)
      await afterSave?.(data)
      return result
    } finally { concurrent -= 1 }
  }
  return { outlook, entries, events }
}

function runAgent(pair, history, outlook, send = client(pair.token)) {
  return createAgent({ id: pair.id, send, history, outlook, config: agentConfig, templates: models, clock: () => now })
}

async function reach(agent, id, state) {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    await agent.tick()
    const current = await campaign(id)
    if (current.state === state) return current
    await delay(10)
  }
  assert.fail('Campanha permaneceu em ' + (await campaign(id)).state + '; esperava ' + state)
}

async function register(pair, rows) {
  const dashboard = await getPanel()
  const device = dashboard.agents.find(({ id }) => id === pair.id)
  return { action: 'start', id: randomUUID(), agent: pair.id, template: 'padrao', fingerprint: template.fingerprint,
    identity: device.connection.identity, mode: 'test', confirmed: true, contacts: rows }
}

describe('Fila PostgreSQL e agente Binatek', { concurrency: false }, () => {
  before(async () => {
    db = new PGlite()
    const { rows: [{ database }] } = await db.query('SELECT current_database() AS database')
    await db.transaction((tx) => installQueue(tx, database, async () => randomBytes(32).toString('base64url')))
    runtimeDb = {
      transaction: (operate) => db.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE binatek_app')
        return operate(tx)
      }),
      query: (...args) => runtimeDb.transaction((tx) => tx.query(...args)),
    }
    const store = createCampaignStore(runtimeDb, randomBytes(32), { clock: () => now })
    endpoints = createCampaignHandlers(() => store, env)
  })
  after(async () => { await db.close() })

  test('pareamento de uso único, código inválido e expirado, Basic, origem e token revogável', async () => {
    const issued = await getPanel({ action: 'pair' })
    const pair = await pairAgent(base, issued.code, { fetcher: handleAgent })
    assert.match(pair.id, /^[a-f0-9-]{36}$/)
    await assert.rejects(() => client()('pair', { code: issued.code }), { status: 401 })
    await assert.rejects(() => client()('pair', { code: 'invalido' }), { status: 401 })
    const old = await getPanel({ action: 'pair' })
    now = old.expiresAt + 1
    await assert.rejects(() => client()('pair', { code: old.code }), { status: 401 })
    await getPanel(undefined, { token: '' }, 401)
    await getPanel({ action: 'pair' }, { site: 'https://outra-origem.test' }, 403)
    await assert.rejects(() => client(randomBytes(32).toString('base64url'))('poll', { connection: { status: 'checking' } }), { status: 401 })
    const other = { ...env, BINATEK_WEB_USER: 'outra-conta' }
    const isolated = createCampaignHandlers(() => createCampaignStore(runtimeDb, randomBytes(32)), other)
    assert.deepEqual((await getPanel(undefined, { handlers: isolated, token: basic(other) })).agents, [])
    await getPanel({ action: 'revoke', id: pair.id })
    await assert.rejects(() => client(pair.token)('poll', { connection: { status: 'checking' } }), { status: 401 })
    const persisted = await db.query('SELECT credential FROM binatek_queue.binatek_agents WHERE id=$1', [pair.id])
    assert.notEqual(persisted.rows[0].credential, pair.token)
  })

  test('pareamento e consulta usam HTTPS com validação do certificado', { skip: !canUseTls }, async (t) => {
    const directory = temporaryDirectory(t)
    const conf = join(directory, 'openssl.cnf')
    const key = join(directory, 'key.pem')
    const crt = join(directory, 'crt.pem')
    writeFileSync(conf, '[req]\ndistinguished_name=dn\n[dn]\n')
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key,
      '-out', crt, '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-config', conf],
    { windowsHide: true, stdio: 'ignore' })
    const ca = readFileSync(crt)
    const server = createServer({ key: readFileSync(key), cert: ca }, async (req, res) => {
      try {
        const response = await endpoints.agent(new Request('https://127.0.0.1:' + server.address().port + req.url, {
          method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: 'half',
        }))
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(Buffer.from(await response.arrayBuffer()))
      } catch { res.writeHead(500).end() }
    }).listen(0, '127.0.0.1')
    t.after(() => { server.closeAllConnections(); server.close() })
    await once(server, 'listening')
    const fetcher = (url, options) => new Promise((resolve, reject) => {
      const request = httpsRequest(url, { ...options, ca, agent: false }, async (res) => {
        const chunks = []
        for await (const part of res) chunks.push(part)
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode }))
      })
      request.on('error', reject)
      request.end(options.body)
    })
    const origin = 'https://127.0.0.1:' + server.address().port
    const paired = await pairAgent(origin, (await getPanel({ action: 'pair' })).code, { fetcher })
    const reply = await createAgentClient(origin, paired.token, { fetcher })('poll', { connection: { status: 'checking' } })
    assert.equal(reply.probe, 0)
    assert.throws(() => createAgentClient(origin.replace('https:', 'http:'), paired.token), /HTTPS/)
  })

  test('o Windows protege a credencial do agente no escopo do usuário com DPAPI', { skip: process.platform !== 'win32' }, (t) => {
    const directory = temporaryDirectory(t)
    const app = join(directory, 'Binatek', 'Agente')
    const vault = join(app, 'credencial.dpapi')
    mkdirSync(app, { recursive: true })
    const script = fileURLToPath(new URL('../windows/credential.ps1', import.meta.url))
    const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const run = (action, input) => execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-File', script, action], {
      env: { ...process.env, LOCALAPPDATA: directory }, input, windowsHide: true, encoding: 'utf8',
    })
    const token = randomBytes(32).toString('base64url')
    const data = JSON.stringify({ token, base })
    try {
      assert.equal(run('Write', data), '')
      assert.ok(!readFileSync(vault).includes(token))
      assert.equal(run('Read'), data)
    } finally {
      if (existsSync(vault)) unlinkSync(vault)
      rmdirSync(app)
      rmdirSync(join(directory, 'Binatek'))
    }
  })

  test('178 contatos, conferência, duplo clique, exclusão concorrente, piloto, aprovação e lote sequencial', { timeout: 65_000 }, async (t) => {
    const pair = await freshPair()
    const mock = outlookMock()
    const send = client(pair.token)
    let replayed = false
    const agent = runAgent(pair, temporaryHistory(t), mock.outlook, async (action, payload) => {
      const result = await send(action, payload)
      if (action === 'step' && !replayed) {
        replayed = true
        assert.equal((await send(action, payload)).run, false)
      }
      return result
    })
    await agent.tick()
    const sheet = workbook([['Nome', 'Email'], ...contacts(178).map(({ name, email }) => [name, email])])
    const parsed = await importContacts(sheet, 'test')
    assert.equal(parsed.length, 178)
    assert.ok(parsed.every((row) => !row.issues.length))
    const request = await register(pair, parsed)
    await getPanel({ ...request, identity: '1'.repeat(64) }, undefined, 409)
    await getPanel({ ...request, fingerprint: '1'.repeat(64) }, undefined, 409)
    await getPanel({ ...request, contacts: [parsed[0], { ...parsed[0], line: 3 }] }, undefined, 400)
    await getPanel({ ...request, contacts: [{ ...parsed[0], email: 'a@example.com' }] }, undefined, 400)
    const same = await Promise.all([getPanel(request), getPanel(request)])
    assert.deepEqual(same, [{ id: request.id }, { id: request.id }])
    await getPanel({ ...request, id: randomUUID() }, undefined, 409)
    const secondPair = await freshPair()
    const secondAgent = runAgent(secondPair, temporaryHistory(t), mock.outlook)
    await secondAgent.tick()
    await getPanel(await register(secondPair, contacts(1)), undefined, 409)
    const secretData = (await db.query('SELECT payload FROM binatek_queue.binatek_campaigns WHERE id=$1', [request.id])).rows[0].payload
    assert.ok(secretData && !secretData.includes(parsed[0].email))
    assert.equal((await reach(agent, request.id, 'ready')).tasks.length, 178)
    assert.equal(mock.entries.size, 0)
    await getPanel({ action: 'approve', id: request.id, confirmed: true }, undefined, 409)
    await getPanel({ action: 'launch', id: request.id, confirmed: false }, undefined, 409)
    await getPanel({ action: 'launch', id: request.id, confirmed: true })
    await getPanel({ action: 'launch', id: request.id, confirmed: true })
    let current = await reach(agent, request.id, 'awaiting')
    assert.equal(mock.entries.size, 1)
    assert.equal(current.tasks.filter((task) => task.state === 'pending').length, 177)
    await agent.tick()
    assert.equal(mock.entries.size, 1)
    await getPanel({ action: 'approve', id: request.id, confirmed: false }, undefined, 409)
    await getPanel({ action: 'approve', id: request.id, confirmed: true })
    current = await reach(agent, request.id, 'completed')
    assert.equal(mock.entries.size, 178)
    assert.equal(mock.events.length, 178)
    assert.equal(replayed, true)
    assert.ok(current.tasks.every((task) => task.state === 'created' && task.attempts === 1))
    assert.deepEqual(mock.events.map(({ email }) => email), contacts(178).map(({ email }) => email))
    assert.equal((await db.query('SELECT payload FROM binatek_queue.binatek_campaigns WHERE id=$1', [request.id])).rows[0].payload, null)
    assert.ok(!JSON.stringify(current).includes('@'))
    const repeated = await register(pair, contacts(2))
    await getPanel(repeated)
    const prior = await reach(agent, repeated.id, 'completed')
    assert.ok(prior.tasks.every(({ state, attempts }) => state === 'previous' && attempts === 0))
    assert.equal(mock.entries.size, 178)
  })

  test('pausa e retomada preservam o que foi criado, com falha isolada e tarefa não repetida', { timeout: 30_000 }, async (t) => {
    const pair = await freshPair()
    let id
    let paused = false
    const mock = outlookMock({
      failure: (data) => data.email === contacts(5)[2].email,
      afterSave: async (data) => {
        if (!paused && data.email === contacts(5)[1].email) {
          paused = true
          await getPanel({ action: 'pause', id })
        }
      },
    })
    const agent = runAgent(pair, temporaryHistory(t), mock.outlook)
    await agent.tick()
    const request = await register(pair, contacts(5))
    id = request.id
    await getPanel(request)
    await reach(agent, id, 'ready')
    await getPanel({ action: 'launch', id, confirmed: true })
    await reach(agent, id, 'awaiting')
    await getPanel({ action: 'approve', id, confirmed: true })
    await reach(agent, id, 'paused')
    while (agent.busy) await delay(5)
    await agent.tick()
    assert.equal(mock.entries.size, 2)
    await getPanel({ action: 'resume', id })
    const finished = await reach(agent, id, 'completed_with_errors')
    assert.deepEqual(finished.tasks.map(({ state }) => state), ['created', 'created', 'failed', 'created', 'created'])
    assert.equal(mock.entries.size, 4)
    assert.equal(mock.events.length, 5)
  })

  test('gravação sem resposta, reinício e perda da reserva reconciliam o mesmo rascunho pelo identificador', { timeout: 30_000 }, async (t) => {
    const pair = await freshPair()
    let dropped = false
    let allowNetwork = true
    const mock = outlookMock({ afterSave: () => {
      if (!dropped) {
        dropped = true
        allowNetwork = false
        throw Object.assign(new Error('O Outlook salvou e o processo perdeu a resposta.'), { uncertain: true })
      }
    } })
    const path = temporaryDirectory(t, () => history.close())
    let history = openHistory(path)
    const send = client(pair.token)
    let agent = runAgent(pair, history, mock.outlook, (action, payload) => {
      if (!allowNetwork) return Promise.reject(new Error('offline'))
      return send(action, payload)
    })
    await agent.tick()
    const request = await register(pair, contacts(3))
    await getPanel(request)
    await reach(agent, request.id, 'ready')
    await getPanel({ action: 'launch', id: request.id, confirmed: true })
    await agent.tick()
    while (agent.busy) await delay(5)
    await assert.rejects(() => agent.tick(), /offline/)
    assert.equal(mock.entries.size, 1)
    assert.equal((await campaign(request.id)).tasks[0].state, 'processing')
    history.close()
    now += leaseMs + 1
    assert.equal((await getPanel()).agents.find(({ id }) => id === pair.id).connected, false)
    history = openHistory(path)
    agent = runAgent(pair, history, mock.outlook)
    const pilot = await reach(agent, request.id, 'awaiting')
    assert.equal(pilot.tasks[0].state, 'existing')
    assert.equal(mock.events[1].reconcile, true)
    assert.equal(mock.events[1].key, mock.events[0].key)
    assert.equal(mock.entries.size, 1)
    await getPanel({ action: 'approve', id: request.id, confirmed: true })
    await reach(agent, request.id, 'completed')
    assert.equal(mock.entries.size, 3)
  })

  test('conta incorreta, pasta indisponível e agente offline impedem o início', async (t) => {
    const pair = await freshPair()
    let currentProbe = { ...ready, account: { ...account, email: 'outra@example.invalid' } }
    const mock = outlookMock({ probe: async () => {
      if (!currentProbe) throw new Error('Pasta indisponível')
      return currentProbe
    } })
    const agent = runAgent(pair, temporaryHistory(t), mock.outlook)
    await agent.tick()
    let device = (await getPanel()).agents.find(({ id }) => id === pair.id)
    assert.equal(device.connection.status, 'account')
    const blocked = { action: 'start', id: randomUUID(), agent: pair.id, template: 'padrao', fingerprint: template.fingerprint,
      identity: '4'.repeat(64), mode: 'test', confirmed: true, contacts: contacts(1) }
    await getPanel(blocked, undefined, 409)
    now += 25_000
    currentProbe = null
    await agent.tick()
    device = (await getPanel()).agents.find(({ id }) => id === pair.id)
    assert.equal(device.connection.status, 'outlook')
    now += 31_000
    device = (await getPanel()).agents.find(({ id }) => id === pair.id)
    assert.equal(device.connected, false)
    await getPanel(blocked, undefined, 409)
    assert.equal(mock.entries.size, 0)
  })

  test('proteções, expiração e mensagens operacionais sem credenciais ou dados pessoais', async (t) => {
    const pair = await freshPair()
    const mock = outlookMock()
    const agent = runAgent(pair, temporaryHistory(t), mock.outlook)
    await agent.tick()
    const request = await register(pair, contacts(1))
    await getPanel(request)
    const statsOnly = await campaign(request.id)
    assert.ok(!JSON.stringify(statsOnly).includes(request.contacts[0].email))
    assert.ok(!JSON.stringify(statsOnly).includes(request.contacts[0].name))
    const captured = []
    const broken = createCampaignHandlers(() => { throw new Error(pair.token + request.contacts[0].email) }, env)
    const log = t.mock.method(console, 'error', (...args) => captured.push(args.join(' ')))
    await getPanel(undefined, { handlers: broken }, 503)
    log.mock.restore()
    assert.equal(captured.length, 1)
    assert.ok(!captured[0].includes(pair.token) && !captured[0].includes(request.contacts[0].email))
    now += retentionMs + 1
    assert.equal((await campaign(request.id)).state, 'expired')
    const { rows: [beforeCleanup] } = await db.query('SELECT payload IS NOT NULL AS retained FROM binatek_queue.binatek_campaigns WHERE id=$1', [request.id])
    assert.equal(beforeCleanup.retained, true, 'Consultar o painel deve permanecer somente leitura')
    let result = await endpoints.agent(new Request(base + '/api/agent'))
    assert.equal(result.status, 401)
    result = await endpoints.agent(new Request(base + '/api/agent', { headers: { Authorization: 'Bearer ' + env.CRON_SECRET } }))
    assert.equal(result.status, 200)
    const row = (await db.query('SELECT state,payload FROM binatek_queue.binatek_campaigns WHERE id=$1', [request.id])).rows[0]
    assert.equal(row.state, 'expired')
    assert.equal(row.payload, null)
    assert.equal(mock.events.length, 0)
  })
})
