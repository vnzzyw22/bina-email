import { once } from 'node:events'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { get as rawGet, request as rawRequest } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { openServer } from '../src/server.mjs'
import { createMailTemplate, template } from '../src/template.mjs'
import { sampleContacts } from '../src/contact-data.mjs'
import { account, ready, config, temporaryDirectory, workbook } from './fixtures.mjs'

test('API local protege dados, confirma o lote e rejeita instância concorrente com a mesma base', { timeout: 12000 }, async (t) => {
  let server
  const dir = temporaryDirectory(t, async () => {
    if (server?.listening) {
      server.close()
      await once(server, 'close')
    }
  })
  let draftCalls = 0
  const settings = { ...config, dataDir: dir }
  const banner = 'https://media.example.com/banner.png'
  const opened = openServer(settings, createMailTemplate(banner), async (mode) => {
    if (mode === 'probe') return ready
    draftCalls += 1
    return { status: 'created', entryId: 'simulado', account }
  })
  server = opened.server
  await once(server, 'listening')
  assert.equal(server.address().address, '127.0.0.1')
  assert.throws(() => openServer(settings, template), /instância/)
  const base = 'http://127.0.0.1:' + server.address().port
  const auth = { Authorization: 'Bearer ' + opened.token }
  const mutation = { ...auth, 'X-Binatek-Local': '1', 'Content-Type': 'application/json' }
  const get = (path, headers) => fetch(base + path, { headers })
  const post = (path, body, headers = mutation) => fetch(base + path, { method: 'POST', headers, body })
  assert.equal((await get('/.env', auth)).status, 404)
  assert.equal((await get('/dados-locais/historico.sqlite', auth)).status, 404)
  assert.equal((await get('/api/state')).status, 401)
  const rejectedToken = await get('/api/state', { Authorization: 'Bearer ' + 'x'.repeat(opened.token.length) })
  assert.equal(rejectedToken.status, 401)
  assert.ok(!(await rejectedToken.text()).includes(opened.token), 'A resposta de erro não deve conter o token.')
  const privateState = await get('/api/state', auth)
  assert.equal(privateState.headers.get('Cache-Control'), 'no-store')
  assert.ok(!(await privateState.text()).includes(opened.token), 'A API não deve devolver o token.')
  const foreignHostStatus = await new Promise((resolve, reject) => {
    rawGet(base + '/api/state', { headers: { ...auth, Host: 'evil.example' } }, (response) => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(foreignHostStatus, 403)
  assert.equal((await get('/api/preview?line=2', { ...auth, Origin: 'https://evil.example' })).status, 403)
  assert.equal((await post('/api/sample', undefined, auth)).status, 403)
  assert.equal((await post('/api/sample', undefined, { ...mutation, 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await post('/api/start', '{}')).status, 409)
  assert.equal((await post('/api/prepare', '{')).status, 400)
  assert.equal((await post('/api/prepare', '[]')).status, 400)
  assert.equal((await post('/api/prepare', '{"limit":0}')).status, 400)
  assert.equal((await post('/api/send', '{}')).status, 404)
  assert.equal((await post('/api/import?name=..%2Ffoo.xlsx', Buffer.from('arquivo'))).status, 400)
  assert.equal((await post('/api/import?name=amostra.xlsx', new Uint8Array(4 * 1024 * 1024 + 1))).status, 413)

  const fixture = [sampleContacts[0], ['<img src=x onerror=alert(1)>', 'contato@exemplo.invalid']]
  const loaded = await post('/api/import?name=amostra.xlsx', workbook(fixture))
  assert.equal(loaded.status, 200, JSON.stringify(await loaded.clone().json()))
  assert.equal((await get('/api/preview?line=2')).status, 401)
  const preview = await get('/api/preview?line=2', auth)
  assert.match(preview.headers.get('Content-Security-Policy'), /sandbox/)
  assert.match(preview.headers.get('Content-Security-Policy'), /img-src https:\/\/raw.githubusercontent.com https:\/\/media.example.com data:;/)
  const previewBody = await preview.text()
  assert.ok(previewBody.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(!previewBody.includes('contato@exemplo.invalid'))
  assert.ok(previewBody.includes(banner))

  const prepared = await post('/api/prepare', '{"limit":1}')
  assert.equal(prepared.status, 200)
  const { confirmation } = await prepared.json()
  assert.equal(confirmation.batchSize, 1)
  assert.equal(confirmation.account.email, account.email)
  assert.equal(confirmation.account.storeId, undefined)
  assert.equal(draftCalls, 0)
  assert.equal((await post('/api/start', JSON.stringify({ id: confirmation.id, confirmed: false }))).status, 409)
  assert.equal((await post('/api/start', JSON.stringify({ id: 'outro-lote', confirmed: true }))).status, 409)
  assert.equal(draftCalls, 0)
  const confirm = JSON.stringify({ id: confirmation.id, confirmed: true })
  assert.equal((await post('/api/start', confirm)).status, 202)
  assert.equal((await post('/api/start', confirm)).status, 409)
  const result = await (await get('/api/state', auth)).json()
  assert.equal(result.rows[0].status, 'created')
  assert.equal(result.lastBatch.account, account.email)
  assert.equal(draftCalls, 1)
})

test('troca somente a versão confirmada e bloqueia importações durante um lote', { timeout: 15000 }, async (t) => {
  let server
  let finishDraft
  let upload
  const dir = temporaryDirectory(t, async () => {
    upload?.destroy()
    finishDraft?.()
    if (server?.listening) {
      const closed = once(server, 'close')
      server.close()
      await closed
    }
  })
  let draftCalls = 0
  const draftGate = new Promise((resolve) => { finishDraft = resolve })
  const opened = openServer({ ...config, dataDir: dir }, template, async (mode) => {
    if (mode === 'probe') return ready
    draftCalls += 1
    await draftGate
    return { status: 'created', entryId: 'id-preservado', account }
  })
  server = opened.server
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const auth = { Authorization: 'Bearer ' + opened.token }
  const mutate = { ...auth, 'X-Binatek-Local': '1' }
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { ...mutate, ...headers }, body })
  const action = (name, body) => post('/api/' + name, JSON.stringify(body), { 'Content-Type': 'application/json' })
  const state = async () => (await fetch(base + '/api/state', { headers: auth })).json()
  const version = (value) => ({ 'X-Binatek-Sheet-Version': String(value) })
  const initial = await (await post('/api/sample')).json()
  const replacement = workbook([sampleContacts[0], sampleContacts[1], ['Pessoa nova', 'novo@exemplo.invalid']])
  const path = '/api/import?name=substituta.xlsx'
  assert.equal((await post(path, replacement)).status, 409)
  const plan = (await (await action('prepare', { limit: 1 })).json()).confirmation
  assert.equal((await action('start', { id: plan.id, confirmed: true })).status, 202)
  assert.equal((await post(path, replacement, version(initial.sheetVersion))).status, 409)
  assert.equal((await post('/api/stop')).status, 200)
  assert.equal((await post('/api/sample', undefined, version(initial.sheetVersion))).status, 409)
  finishDraft()
  while ((await state()).running) await delay(15)
  const done = await state()
  const processed = done.history.find((event) => event.type === 'created')
  assert.equal(processed.entry_id, 'id-preservado')

  // Claim the import before consuming the file so an old plan cannot start mid-upload.
  const receiving = new Promise((resolve, reject) => {
    upload = rawRequest(base + path, {
      method: 'POST',
      headers: { ...mutate, ...version(initial.sheetVersion), 'Content-Length': replacement.length },
    }, resolve)
    upload.on('error', reject)
    upload.write(replacement.subarray(0, 1))
  })
  receiving.catch(() => {})
  while (!(await state()).importing) await delay(15)
  assert.equal((await action('prepare', {})).status, 409)
  upload.end(replacement.subarray(1))
  const response = await receiving
  response.resume()
  assert.equal(response.statusCode, 200)
  const updated = await state()
  assert.equal(updated.filename, 'substituta.xlsx')
  assert.deepEqual(updated.rows.map(({ status }) => status), ['created', 'pending'])
  assert.equal(updated.rows[0].entryId, 'id-preservado')
  assert.deepEqual(updated.history.find(({ id }) => id === processed.id), processed)
  assert.equal((await post(path, replacement, version(initial.sheetVersion))).status, 409)
  assert.equal((await fetch(base + '/api/preview?line=2&sheetVersion=' + initial.sheetVersion, { headers: auth })).status, 409)
  const invalid = await post(path, Buffer.from('invalida'), version(updated.sheetVersion))
  assert.equal(invalid.status, 400)
  assert.match((await invalid.json()).error, /lista anterior continua visível, mas bloqueada/)
  assert.equal((await state()).filename, 'substituta.xlsx')
  assert.ok((await state()).rejectedImport)
  assert.equal((await action('prepare', {})).status, 409)
  assert.equal((await action('keep-sheet', { sheetVersion: updated.sheetVersion })).status, 409)
  assert.equal((await action('keep-sheet', { sheetVersion: updated.sheetVersion, confirmed: true })).status, 200)
  assert.equal((await state()).rejectedImport, undefined)
  const detailPath = '/api/reprocess?line=2&sheetVersion=' + updated.sheetVersion
  assert.equal((await fetch(base + detailPath)).status, 401)
  const detail = await (await fetch(base + detailPath, { headers: auth })).json()
  assert.equal(detail.email, updated.rows[0].email)
  assert.equal(detail.previousEventId, processed.id)
  const permission = { line: 2, sheetVersion: updated.sheetVersion, previousEventId: detail.previousEventId }
  assert.equal((await action('reprocess', { ...permission, confirmed: false })).status, 409)
  assert.equal((await action('reprocess', { ...permission, confirmed: true })).status, 200)
  assert.equal((await action('reprocess', { ...permission, confirmed: true })).status, 409)
  const authorized = await state()
  assert.deepEqual(authorized.rows.map(({ status }) => status), ['authorized', 'pending'])
  assert.equal(authorized.history.find(({ type }) => type === 'reprocess-authorized').reprocess_of, processed.id)
  assert.equal(draftCalls, 1)
})

test('inicia pela linha de comando com dados isolados e oculta o token em saída redirecionada', {
  timeout: 12_000,
}, async (t) => {
  const directory = temporaryDirectory(t)
  const entry = fileURLToPath(new URL('../src/server.mjs', import.meta.url))
  const child = spawn(process.execPath, [entry], {
    cwd: directory,
    env: { ...process.env, BINATEK_MODE: 'test', BINATEK_CAMPAIGN_ID: 'teste-cli', BINATEK_DATA_DIR: directory, BINATEK_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const exited = once(child, 'close')
  try {
    const output = await Promise.race([
      once(child.stdout, 'data').then(([chunk]) => chunk.toString('utf8')),
      exited.then(() => ''),
    ])
    assert.ok(output.includes('Painel local iniciado.'), 'O servidor deveria iniciar fora da pasta do projeto.')
    assert.ok(!output.includes('#access='), 'O token deve aparecer apenas no terminal interativo.')
  } finally {
    child.kill()
    await exited
  }
})
