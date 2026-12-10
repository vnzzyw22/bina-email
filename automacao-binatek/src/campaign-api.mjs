import { createHash, timingSafeEqual } from 'node:crypto'
import { openCampaignDatabase } from './campaign-db.mjs'
import { createCampaignStore } from './campaign-store.mjs'
import { runtimeRole } from './campaign-migration.mjs'
import { check, isCredential, isUuid, maxBody, problem } from './campaign-protocol.mjs'

const bytes = (text) => createHash('sha256').update(text).digest()
const equal = (a, b) => timingSafeEqual(bytes(a), bytes(b))
const reply = (payload, status = 200, extra = {}) => Response.json(payload, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
})
const unauthorized = { 'WWW-Authenticate': 'Basic realm="Binatek", charset="UTF-8"' }

async function readJson(request) {
  check(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
    'Envie JSON.', 415)
  check(Number(request.headers.get('content-length') || 0) <= maxBody, 'Solicitação acima do limite.', 413)
  check(request.body, 'Solicitação sem dados.')
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBody) {
        void reader.cancel().catch(() => {})
        throw problem(413, 'Solicitação acima do limite.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  let payload
  try { payload = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) } catch {}
  check(payload && typeof payload === 'object' && !Array.isArray(payload))
  return payload
}

function panelOwner(request, env) {
  const { BINATEK_WEB_USER: user, BINATEK_WEB_PASSWORD: password } = env
  check(user && password?.length >= 12, 'O acesso ao painel ainda não foi configurado.', 503)
  const header = request.headers.get('authorization') ?? ''
  let given = ''
  try { if (/^Basic [A-Za-z0-9+/=]{1,2048}$/.test(header)) given = atob(header.slice(6)) } catch {}
  check(equal(given, user + ':' + password), 'Autenticação necessária.', 401)
  return bytes('binatek-owner:' + user).toString('hex')
}

export function createCampaignHandlers(getStore, env = process.env) {
  function handler(scope, execute) {
    return async (request) => {
      try {
        return reply(await execute(request))
      } catch (error) {
        const status = error.status ?? 503
        if (!error.status) console.error('Binatek: falha interna na API da fila (' + scope + ').')
        return reply({ error: error.status ? error.message : 'Fila indisponível. Verifique o serviço PostgreSQL.' },
          status, scope === 'painel' && status === 401 ? unauthorized : {})
      }
    }
  }

  const panel = handler('painel', async (request) => {
    const owner = panelOwner(request, env)
    const url = new URL(request.url)
    if (request.method === 'GET') {
      const id = url.searchParams.get('id')
      check(!id || isUuid(id))
      return getStore().dashboard(owner, id)
    }
    check(request.method === 'POST', 'Método indisponível.', 405)
    check(request.headers.get('origin') === url.origin &&
      !['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site')), 'Origem não autorizada.', 403)
    const body = await readJson(request)
    const store = getStore()
    if (body.action === 'pair') return store.issue(owner)
    if (body.action === 'start') return store.start(owner, body)
    return store.control(owner, body)
  })

  const agent = handler('agente', async (request) => {
    const header = request.headers.get('authorization') ?? ''
    if (request.method === 'GET') {
      check(env.CRON_SECRET?.length >= 16 && equal(header, 'Bearer ' + env.CRON_SECRET), 'Agente não autorizado.', 401)
      await getStore().purge()
      return { ok: true }
    }
    check(request.method === 'POST', 'Método indisponível.', 405)
    check(!request.headers.get('origin'), 'Origem não autorizada.', 403)
    const body = await readJson(request)
    if (body.action === 'pair') return getStore().pair(body)
    const credential = header.startsWith('Bearer ') ? header.slice(7) : ''
    check(isCredential(credential), 'Agente não autorizado.', 401)
    check(['poll', 'step'].includes(body.action), 'Ação desconhecida.')
    return getStore()[body.action](credential, body)
  })
  return { panel, agent }
}

let store
function getProductionStore() {
  if (store) return store
  const { BINATEK_DATABASE_URL, DATABASE_URL, BINATEK_QUEUE_KEY: encoded } = process.env
  const url = BINATEK_DATABASE_URL || DATABASE_URL
  check(url && isCredential(encoded), 'Configure o PostgreSQL e a chave da fila na Vercel.', 503)
  const address = new URL(url)
  if (address.hostname.endsWith('.neon.tech')) {
    check(address.username === runtimeRole && address.hostname.split('.')[0].endsWith('-pooler'),
      'Configure a conexão com pool da role de aplicação do Neon.', 503)
  }
  const key = Buffer.from(encoded, 'base64url')
  check(key.length === 32 && key.toString('base64url') === encoded, 'A chave da fila é inválida.', 503)
  store = createCampaignStore(openCampaignDatabase(url), key)
  return store
}

export const endpoints = createCampaignHandlers(getProductionStore)
