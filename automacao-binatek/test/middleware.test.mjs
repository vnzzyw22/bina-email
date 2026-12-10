import test from 'node:test'
import assert from 'node:assert/strict'

// Middleware de roteamento da Vercel, na raiz Git: protege o painel e deixa só o endpoint do agente autenticar por conta própria.
const { default: middleware, config } = await import(new URL('../../middleware.js', import.meta.url))
const user = 'operadora'
const password = 'senha-forte-de-teste'
const basic = (value) => 'Basic ' + Buffer.from(value).toString('base64')
const call = (path, headers = {}) => middleware(new Request('https://painel.example' + path, { headers }))

test('o middleware cobre todas as rotas e exige Basic no painel, nos arquivos e na API da campanha', async (t) => {
  assert.equal(config.matcher, '/:path*')
  t.after(() => { delete process.env.BINATEK_WEB_USER; delete process.env.BINATEK_WEB_PASSWORD })
  process.env.BINATEK_WEB_USER = user
  process.env.BINATEK_WEB_PASSWORD = password
  for (const path of ['/', '/app.js', '/api/campaign', '/api/campaign?id=x', '/api/agentx', '/api/agent/extra', '/API/AGENT']) {
    const response = call(path)
    assert.equal(response?.status, 401, path)
    assert.match(response.headers.get('www-authenticate'), /^Basic realm="Binatek"/)
    assert.equal(call(path, { authorization: basic(user + ':errada-errada') })?.status, 401, path)
    assert.equal(call(path, { authorization: 'Basic %%%' })?.status, 401, path)
  }
  assert.equal(call('/', { authorization: basic(user + ':' + password) }), undefined)
  assert.equal(call('/api/campaign', { authorization: basic(user + ':' + password) }), undefined)
})

test('o endpoint do agente passa ao handler sem exigir a senha do painel', async (t) => {
  t.after(() => { delete process.env.BINATEK_WEB_USER; delete process.env.BINATEK_WEB_PASSWORD })
  process.env.BINATEK_WEB_USER = user
  process.env.BINATEK_WEB_PASSWORD = password
  assert.equal(call('/api/agent'), undefined)
  assert.equal(call('/api/agent?cron=1'), undefined)
  assert.equal(call('/api/agent', { authorization: 'Bearer ' + 'a'.repeat(43) }), undefined)
  // Sem configuração do painel, a página fica indisponível, mas o agente continua chegando à própria autenticação.
  delete process.env.BINATEK_WEB_PASSWORD
  assert.equal(call('/')?.status, 503)
  assert.equal(call('/api/agent'), undefined)
  process.env.BINATEK_WEB_PASSWORD = 'curta'
  assert.equal(call('/')?.status, 503)
})
