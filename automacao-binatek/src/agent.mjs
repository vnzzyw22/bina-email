import { createHash } from 'node:crypto'
import { createWorkflow } from './workflow.mjs'
import { isCredential, isUuid, taskStates } from './campaign-protocol.mjs'

const emptyWork = new Set(['blocked', 'previous', 'created', 'existing'])

export function createAgentClient(base, token, { fetcher = fetch } = {}) {
  const url = new URL(base)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Informe a origem HTTPS do painel.')
  }
  const endpoint = new URL('/api/agent', url)
  return async (action, payload = {}) => {
    const response = await fetcher(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8500),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify({ ...payload, action }),
    })
    if (!response.ok) throw Object.assign(new Error('O painel recusou o pedido do agente.'), { status: response.status })
    return response.json()
  }
}

export function createAgent({ id, send, history, outlook, config, templates, clock = Date.now }) {
  const models = Object.fromEntries(templates.filter((slot) => slot.status === 'ready' && slot.template.campaignReady)
    .map(({ id: slot, template }) => [slot, template.fingerprint]))
  let connection = { status: 'checking' }
  let probe = -1
  let nextProbe = 0
  let active
  let polling = false

  // The profile and Outlook store identifiers stay on the notebook.
  function identity(account) {
    return createHash('sha256').update(JSON.stringify([id, account.email, account.profile, account.storeId, account.folderId])).digest('hex')
  }

  async function verify() {
    nextProbe = clock() + 20_000
    if (!config.preferred) {
      connection = { status: 'account' }
      return
    }
    try {
      const result = await outlook('probe')
      const account = result?.account
      if (result.status !== 'ready' || account?.email !== config.preferred || account.isFallback ||
        ![account.profile, account.storeId, account.folderId, result.folder].every((value) => typeof value === 'string' && value)) {
        connection = { status: 'account' }
        return
      }
      connection = { status: 'ready', account: account.email, folder: result.folder, identity: identity(account),
        mode: config.mode, templates: models }
    } catch {
      connection = { status: 'outlook' }
    }
  }

  function tasks(run) {
    return (run.flow?.state().rows ?? []).map((row) => ({
      id: run.tasks.get(row.line),
      state: row.fromAnotherCampaign ? 'previous' : taskStates.has(row.status) ? row.status : 'blocked',
    }))
  }

  async function execute(run) {
    const { job } = run
    const finish = (outcome, reason) => { run.outcome = outcome; run.reason = reason }
    try {
      if (connection.status !== 'ready' || job.identity !== connection.identity || job.mode !== config.mode) return finish('hold', 'account')
      if (models[job.template] !== job.fingerprint) return finish('hold', 'template')
      const flow = createWorkflow(history, outlook, { ...config, campaignId: job.id, pilotRequired: true }, templates)
      run.flow = flow
      await flow.loadCampaign(job.contacts, job.template)
      const state = flow.state()
      if (job.review) return finish(tasks(run).every((task) => emptyWork.has(task.state)) ? 'done' : 'ready')
      if (state.pilot.status === 'awaiting') {
        if (!job.approved) return finish('awaiting')
        flow.approvePilot({ eventId: state.pilot.eventId, confirmed: true })
      } else if (job.approved && state.pilot.status !== 'approved') {
        // A restored or replaced SQLite history must retain the pilot before any following draft.
        return finish('hold', 'history')
      }
      if (tasks(run).every((task) => emptyWork.has(task.state))) return finish('done')
      let prepared
      try { prepared = await flow.prepare() } catch { return finish('hold', 'outlook') }
      if (prepared.account.isFallback || identity(prepared.account) !== job.identity) return finish('hold', 'account')
      if (run.stopping) return finish('paused')
      await flow.start({ id: prepared.id, confirmed: true }, {
        beforeDraft: async (line) => {
          // Uma falha de rede isolada (ou o Neon saindo da suspensão) não deve pausar o lote: tenta mais duas vezes.
          // Uma resposta run:false do site é definitiva e não é repetida; o servidor também recusa repetir a mesma tarefa na mesma reserva.
          for (let attempt = 0; attempt < 3 && !run.stopping; attempt++) {
            try {
              const result = await send('step', { id: job.id, lease: job.lease, task: run.tasks.get(line) })
              if (result.run && !run.stopping) return true
              break
            } catch {
              if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)))
            }
          }
          run.stopping = true
          return false
        },
      })
      const latest = flow.state()
      if (latest.pilot.status === 'awaiting') return finish('awaiting')
      if (run.stopping) return finish('paused')
      if (latest.rows.some((row) => row.status === 'unconfirmed')) return finish('hold', 'uncertain')
      if (latest.stopRequested) return finish('hold', 'batch')
      return finish('done')
    } catch {
      return finish('hold', 'history')
    }
  }

  function stopRun() {
    if (!active || active.outcome || active.stopping) return
    active.stopping = true
    try { active.flow?.stop() } catch {}
  }

  async function tick({ claim = true } = {}) {
    if (polling) return
    polling = true
    try {
      if (claim && !active && clock() >= nextProbe) await verify()
      const report = active && { id: active.job.id, lease: active.job.lease, tasks: tasks(active),
        outcome: active.outcome, reason: active.reason }
      const response = await send('poll', { connection, report, claim })
      if (probe !== response.probe) {
        if (probe !== -1) nextProbe = 0
        probe = response.probe
      }
      if (active?.outcome && (response.accepted || !response.run || response.job)) {
        active = undefined
        nextProbe = 0
      } else if (active && !response.run) stopRun()
      if (response.job && !active) {
        const job = response.job
        active = { job, tasks: new Map(job.tasks.map(({ line, id: task }) => [line, task])) }
        void execute(active)
      }
      return true
    } catch (error) {
      stopRun()
      throw error
    } finally {
      polling = false
    }
  }

  return {
    tick, stop: stopRun,
    get busy() { return Boolean(active && !active.outcome) },
    get hasWork() { return Boolean(active) },
  }
}

export async function pairAgent(base, code, fetchOptions) {
  const data = await createAgentClient(base, undefined, fetchOptions)('pair', { code: code.toLowerCase().trim() })
  if (!isUuid(data?.id) || !isCredential(data.token)) throw new Error('O painel não devolveu uma credencial válida.')
  return data
}
