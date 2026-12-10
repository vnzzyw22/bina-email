import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { draftKey, importContacts, legacyDraftKey } from '../src/contacts.mjs'
import { validEmail, parseContacts, sampleContacts } from '../src/contact-data.mjs'
import { applyFixedFields, createMessageTemplate } from '../src/message.mjs'
import { readConfig } from '../src/config.mjs'
import { openHistory } from '../src/history.mjs'
import { createMailTemplate, loadTemplates, template } from '../src/template.mjs'
import { createWorkflow } from '../src/workflow.mjs'
import { account, ready, config, finish, temporaryDirectory, temporaryHistory, workbook } from './fixtures.mjs'

test('abre a planilha definitiva de 108 linhas, preserva posições, acentos e nomes longos', async () => {
  const grid = [
    [], [' NOME ', ' eMaiL '],
    [' João  & Maria <Equipe> ', ' UM@exemplo.invalid '],
    [], ['Ísis ' + 'Longo '.repeat(60), 'outro@exemplo.invalid'],
    ...Array.from({ length: 106 }, (_, n) => ['Nome ' + n, 'contato-' + n + '@exemplo.invalid']),
  ]
  const rows = await importContacts(workbook(grid), 'test')
  assert.equal(rows.length, 108)
  assert.deepEqual(rows.slice(0, 2).map(({ line, email }) => [line, email]), [[3, 'um@exemplo.invalid'], [5, 'outro@exemplo.invalid']])
  assert.equal(rows[0].name, 'João & Maria <Equipe>')
  assert.ok(rows.every((row) => !row.issues.length))
  assert.ok(rows[1].name.length > 300)
  const html = template.renderMail(rows[0])
  for (const expected of ['Olá, João &amp; Maria &lt;Equipe&gt;, tudo bem?', 'Vem aí a Bina!', 'botao-whatsapp.png', 'https://wa.me/']) {
    assert.ok(html.includes(expected))
  }
  assert.equal(template.subject, 'Lembra do NR-12 Software? Agora ele tem a Bina')
  assert.equal(template.campaignReady, true)
  assert.ok(!/\[(NOME|EMAIL|NOME DA EMPRESA)\]|\uFFFD/.test(html))
  assert.ok(!html.includes(rows[0].email))
})

test('trata campos faltantes, duplicidade normalizada, separadores de destinatários e modo real', () => {
  const headers = sampleContacts[0]
  const rows = parseContacts([headers, ['A', ' X@exemplo.invalid '], ['B', 'x@exemplo.INVALID'],
    ['', 'nome..errado@exemplo.invalid'], ['D', ''], ['E', 'um@example.com']])
  assert.ok(rows[0].duplicate && rows[1].duplicate)
  assert.deepEqual(rows[2].issues, ['Nome em branco.', 'Endereço de e-mail inválido.'])
  assert.deepEqual(rows[3].issues, ['Email em branco.'])
  assert.match(rows[4].issues[0], /modo de testes/)
  assert.equal(parseContacts([headers, ['A', 'um@example.com']], 'campaign')[0].issues.length, 0)
  assert.throws(() => parseContacts([['Nome']]), /Email/)
  assert.throws(() => parseContacts([['Email']]), /Nome/)
  assert.throws(() => parseContacts([[...headers, 'E-mail']]), /Coluna repetida/)
  assert.throws(() => parseContacts([headers, []]), /não contém destinatários/)
  assert.ok(validEmail('contato+tag@exemplo.com.br'))
  assert.ok(validEmail('contato@exemplo.xn--p1ai'))
  assert.ok(!validEmail('um@exemplo.invalid;dois@example.com'))
  for (const name of ['123', 'um@example.com', '[NOME]', 123]) {
    assert.deepEqual(parseContacts([headers, [name, 'pessoa@exemplo.invalid']])[0].issues, ['Nome inválido.'])
  }
  const [legacy] = parseContacts([['Nome', 'Email', 'Nome da empresa'], ['Ágata', 'pessoa@exemplo.invalid', 'Legado']])
  assert.equal(Object.hasOwn(legacy, 'company'), false)
})

test('limita planilhas inválidas e coordenadas excessivas antes da leitura', async () => {
  await assert.rejects(importContacts(Buffer.from('arquivo inválido'), 'test'), /planilha .xlsx válida/)
  const excessive = zipSync({
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row r="999999999"><c r="A999999999"/></row></sheetData></worksheet>'),
  })
  await assert.rejects(importContacts(excessive, 'test'), /limite de 10.000/)
  const oversized = zipSync({ 'xl/non-sheet.xml': new Uint8Array(33 * 1024 * 1024) })
  await assert.rejects(importContacts(oversized, 'test'), /limite de descompactação/)
})

test('lê cabeçalhos reordenados e aplica os limites de upload e da última linha', async () => {
  const headers = [' E-mail ', 'NOME']
  const grid = Array.from({ length: 10_000 }, () => [])
  grid[0] = headers
  grid[9_999] = ['último@exemplo.invalid', 'Ágata']
  const [row] = await importContacts(workbook(grid), 'test')
  assert.equal(row.line, 10_000)
  assert.equal(row.name, 'Ágata')
  assert.match(row.issues.join(' '), /Endereço de e-mail inválido/)
  grid.push(['outro@exemplo.invalid', 'Nome'])
  await assert.rejects(importContacts(workbook(grid), 'test'), /limite de 10.000/)
  await assert.rejects(importContacts(workbook([[]]), 'test'), /vazia|planilha .xlsx válida/)
  await assert.rejects(importContacts(workbook([headers]), 'test'), /não contém destinatários/)
  await assert.rejects(importContacts(Buffer.alloc(4 * 1024 * 1024 + 1), 'test'), /até 4 MB/)
})

test('personaliza só o nome e mantém idênticos o HTML, os links e as imagens', () => {
  const first = template.renderMail({ name: 'Ana & <Equipe>', email: 'ana@example.com' })
  const second = template.renderMail({ name: 'Mário', email: 'mario@example.com' })
  assert.ok(first.includes('Olá, Ana &amp; &lt;Equipe&gt;, tudo bem?'))
  assert.ok(second.includes('Olá, Mário, tudo bem?'))
  assert.ok(first.replace('Ana &amp; &lt;Equipe&gt;', 'Mário') === second)
  assert.ok(!first.includes('ana@example.com') && !second.includes('mario@example.com'))
  assert.throws(() => template.renderMail({ name: ' ' }), /nome válido/)
})

test('mantém os links do original e usa arte estática HTTPS sem CID', () => {
  const original = readFileSync(new URL('../templates/email.trials.original.html', import.meta.url), 'utf8')
  const links = (body) => [...body.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gi)].map(([, href]) => href)
  const images = (body) => [...body.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map(([, src]) => src)
  const originalSubject = original.match(/<title>([^<]+)<\/title>/)[1]
  const whatsapp = 'https://raw.githubusercontent.com/DesenvolvedorProtmar02/email-juliana/42eff9b71113656e4abb0607c0da892b3e1686ef/botao-whatsapp.png'
  const banner = 'https://media.example.com/bina-trials-banner.png'
  const hosted = createMailTemplate(banner)
  const defaultBody = template.renderMail({ name: 'Ágata' })
  const hostedBody = hosted.renderMail({ name: 'Ágata' })
  assert.equal(template.subject, originalSubject)
  assert.equal(hosted.subject, originalSubject)
  assert.deepEqual(images(defaultBody), [whatsapp])
  assert.deepEqual(images(hostedBody), [banner, whatsapp])
  for (const body of [defaultBody, hostedBody]) {
    // The only addition is the text fallback, which repeats the WhatsApp button link.
    const whatsappLink = links(original).find((href) => href.startsWith('https://wa.me/'))
    assert.deepEqual(links(body).filter((href, index, all) => all.indexOf(href) === index), links(original))
    assert.equal(links(body).filter((href) => href === whatsappLink).length, 2)
    assert.ok(!/cid:|data:image|\.gif|<script\b|<link\b/i.test(body))
  }
  const fromText = (body) => body.slice(body.indexOf('<!-- Texto -->')).replace(/\r\n/g, '\n')
    .replace(/\s*<!-- Link em texto[\s\S]*?<\/p>/, '')
  const expectedBody = fromText(original).replace('[NOME]', 'Ágata').replace(/data:image\/png;base64,[^"]+/, whatsapp)
  assert.ok(fromText(defaultBody) === expectedBody, 'O texto comercial e o restante do HTML devem ser preservados.')
  assert.notEqual(hosted.fingerprint, template.fingerprint)
})

test('rejeita HTML incompleto ou malformado e marcadores além de Nome', () => {
  const html = (body, subject = 'Assunto') => '<html><head><title>' + subject + '</title></head><body>' + body + '</body></html>'
  assert.throws(() => createMessageTemplate(html('<p>[NOME]</p>', ' ')), /título válido/)
  assert.throws(() => createMessageTemplate(html('<p>Sem nome.</p>')), /placeholder/)
  assert.throws(() => createMessageTemplate(html('<p>[NOME] [EMAIL]</p>')), /exclusivamente/)
  assert.throws(() => createMessageTemplate(html('<p>[NOME] [NOME DA EMPRESA]</p>')), /exclusivamente/)
  assert.throws(() => createMessageTemplate(html('<a href="[NOME]">[NOME]</a>')), /texto visível/)
  assert.throws(() => createMessageTemplate(html('<div>[NOME]')), /malformado/)
  assert.throws(() => createMessageTemplate('<title>Assunto</title><p>[NOME]</p>'), /malformado/)
})

test('valida configuração e abre o .env pelo caminho da aplicação', (t) => {
  assert.equal(readConfig({}).mode, 'test')
  assert.equal(readConfig({}).fallback, true)
  assert.throws(() => readConfig({ BINATEK_MODE: '' }), /BINATEK_MODE/)
  assert.throws(() => readConfig({ BINATEK_MODE: 'campaign' }), /BINATEK_CAMPAIGN_ID/)
  assert.throws(() => readConfig({ OUTLOOK_FALLBACK_TO_DEFAULT: '' }), /FALLBACK/)
  assert.throws(() => readConfig({ OUTLOOK_PREFERRED_ACCOUNT: 'inválido' }), /PREFERRED/)
  assert.throws(() => readConfig({ BINATEK_DATA_DIR: 'cwd-relativo' }), /absoluto/)
  for (const url of ['http://example.com/banner.png', 'https://user:pass@example.com/banner.png',
    'https://example.com/banner.gif', 'https://example.com/banner.png?token=example', 'https://127.0.0.1/banner.png']) {
    assert.throws(() => readConfig({ BINATEK_BANNER_URL: url }), /BINATEK_BANNER_URL/)
  }

  const root = temporaryDirectory(t)
  const childDir = temporaryDirectory(t)
  const { file, result } = runConfigFromAnotherDirectory(root, childDir)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).campaignId, 'id-do-arquivo')
  assert.equal(JSON.parse(result.stdout).fallback, false)
  assert.equal(JSON.parse(result.stdout).preferred, file)
})

function runConfigFromAnotherDirectory(root, cwd) {
  const file = 'conta@example.invalid'
  const configUrl = new URL('../src/config.mjs', import.meta.url)
  const source = fileURLToPath(configUrl)
  const contact = fileURLToPath(new URL('../src/contact-data.mjs', import.meta.url))
  const modulePath = join(root, 'src')
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { mkdirSync, copyFileSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";' +
    'import { pathToFileURL } from "node:url";' +
    'const [dir, config, contacts, root, email] = process.argv.slice(1);' +
    'mkdirSync(dir);' +
    'try { copyFileSync(config, dir + "/config.mjs"); copyFileSync(contacts, dir + "/contact-data.mjs");' +
    'writeFileSync(root + "/.env", "BINATEK_CAMPAIGN_ID=id-do-arquivo\\nOUTLOOK_PREFERRED_ACCOUNT=" + email + "\\nOUTLOOK_FALLBACK_TO_DEFAULT=false\\n");' +
    'const { loadConfig } = await import(pathToFileURL(dir + "/config.mjs")); console.log(JSON.stringify(loadConfig()));' +
    '} finally { unlinkSync(dir + "/config.mjs"); unlinkSync(dir + "/contact-data.mjs"); rmdirSync(dir); }',
    modulePath, source, contact, root, file],
  { cwd, env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8' })
  return { result, file }
}

test('confirma piloto de 3, congela a conta e impede uma segunda execução', async (t) => {
  const history = temporaryHistory(t)
  let unblock
  const gate = new Promise((resolve) => { unblock = resolve })
  const calls = []
  const flow = createWorkflow(history, async (mode, data) => {
    if (mode === 'probe') return ready
    calls.push(data)
    await gate
    return { status: 'created', entryId: 'id-' + calls.length, account }
  }, config, template)
  await flow.loadSample()
  assert.throws(() => flow.start({ confirmed: true }), /confirme/)
  const plan = await flow.prepare({ limit: 3 })
  assert.equal(plan.batchSize, 3)
  assert.equal(plan.total, 6)
  flow.start({ id: plan.id, confirmed: true })
  assert.throws(() => flow.start({ id: plan.id, confirmed: true }), /andamento/)
  await assert.rejects(flow.probe(), /andamento/)
  unblock()
  const state = await finish(flow)
  assert.equal(state.lastBatch.created, 3)
  assert.equal(state.lastBatch.account, account.email)
  assert.equal(calls.length, 3)
  assert.ok(calls.every(({ account: pinned }) => pinned === account))
  const events = state.history.filter(({ type }) => type === 'created')
  assert.equal(events.length, 3)
  assert.ok(events.every((event) => event.campaign_id === config.campaignId && event.email && event.contact_name === null && event.entry_id && event.account === account.email && event.time))
})

test('reconhece o HTML oficial e mantém a confirmação explícita para a conta alternativa', async (t) => {
  const history = temporaryHistory(t)
  const campaign = { ...config, mode: 'campaign' }
  const input = workbook([sampleContacts[0], ['Pessoa fictícia', 'responsavel@example.com']])
  const alternate = { ...account, email: 'alternativa@example.invalid', isFallback: true }
  const mock = async (mode) => mode === 'probe'
    ? { ...ready, account: alternate }
    : { status: 'created', entryId: 'teste-1', account: alternate }
  const blocked = createWorkflow(history, mock, campaign, { ...template, campaignReady: false })
  await blocked.load(input, 'consulta.xlsx')
  await assert.rejects(blocked.prepare(), /modelo HTML válido/)
  const flow = createWorkflow(history, mock, campaign, template)
  await flow.load(input, 'consulta.xlsx')
  const plan = await flow.prepare()
  assert.ok(plan.requiresFallbackConfirmation)
  assert.throws(() => flow.start({ id: plan.id, confirmed: true }), /conta alternativa/)
  flow.start({ id: plan.id, confirmed: true, confirmFallback: true })
  assert.equal((await finish(flow)).rows[0].status, 'created')
})

test('interrompe se a conta mudar e se três falhas definitivas ocorrerem', async (t) => {
  const history = temporaryHistory(t)
  const change = createWorkflow(history, async (mode) => mode === 'probe' ? ready : ({
    status: 'created', entryId: 'indefinido', account: { ...account, storeId: 'mudou' },
  }), config, template)
  await change.loadSample()
  const plan = await change.prepare()
  change.start({ id: plan.id, confirmed: true })
  const changed = await finish(change)
  assert.deepEqual(changed.rows.slice(0, 2).map(({ status }) => status), ['unconfirmed', 'pending'])
  assert.equal(changed.rows[0].entryId, 'indefinido')

  let calls = 0
  const broken = createWorkflow(history, async (mode) => {
    if (mode === 'probe') return ready
    calls += 1
    throw new Error('Falha simulada antes do Save.')
  }, { ...config, campaignId: 'outra-campanha' }, template)
  await broken.loadSample()
  const again = await broken.prepare()
  broken.start({ id: again.id, confirmed: true })
  assert.match((await finish(broken)).message, /três falhas consecutivas/)
  assert.equal(calls, 3)
})

test('interrompe antes de chamar o Outlook se a personalização deixar um marcador', async (t) => {
  const history = temporaryHistory(t)
  const modes = []
  const flow = createWorkflow(history, async (mode) => {
    modes.push(mode)
    return ready
  }, config, { ...template, renderMail: () => '<p>Olá, [NOME]</p>' })
  await flow.loadSample()
  const plan = await flow.prepare({ limit: 1 })
  flow.start({ id: plan.id, confirmed: true })
  const state = await finish(flow)
  assert.deepEqual(modes, ['probe'])
  assert.match(state.message, /marcadores sem substituição/)
  assert.equal(state.rows[0].status, 'pending')
})

test('reabre histórico, reconcilia tentativa sem confirmação e isola campanhas', async (t) => {
  let history
  const dir = temporaryDirectory(t, () => history?.close())
  const firstHistory = openHistory(dir)
  const row = parseContacts(sampleContacts)[0]
  row.key = draftKey(config.mode, config.campaignId, row.email)
  firstHistory.add('attempt', 'Operação interrompida.', { row, ...config, account })
  firstHistory.close()
  history = openHistory(dir)
  let calls = 0
  const flow = createWorkflow(history, async (mode, data) => {
    if (mode === 'probe') return ready
    calls += 1
    assert.equal(data.reconcileOnly, true)
    return calls === 1 ? { status: 'not-found', account } : { status: 'existing', account, entryId: 'rascunho-localizado' }
  }, config, template)
  await flow.loadSample()
  assert.equal(flow.state().rows[0].status, 'unconfirmed')
  for (let i = 0; i < 2; i++) {
    const plan = await flow.prepare({ limit: 1 })
    flow.start({ id: plan.id, confirmed: true })
    await finish(flow)
  }
  assert.equal(flow.state().rows[0].status, 'existing')
  const resumed = createWorkflow(history, async () => ready, config, template)
  await resumed.loadSample()
  assert.equal(resumed.state().rows[0].status, 'existing')
  assert.equal(resumed.state().rows[0].entryId, 'rascunho-localizado')
  assert.equal((await resumed.prepare({ limit: 6 })).batchSize, 5)
  const independent = createWorkflow(history, async () => ready, { ...config, campaignId: 'outra' }, template)
  await independent.loadSample()
  assert.equal(independent.state().rows[0].status, 'existing')
})

test('autoriza individualmente sem apagar histórico e bloqueia duplicidade entre campanhas', async (t) => {
  const history = temporaryHistory(t)
  const requests = []
  const mock = async (mode, data) => {
    if (mode === 'probe') return ready
    requests.push(data)
    return { status: 'created', entryId: 'rascunho-' + requests.length, account }
  }
  const original = createWorkflow(history, mock, config, template)
  const sheet = workbook(sampleContacts.slice(0, 3))
  await original.load(sheet, 'antes.xlsx')
  let plan = await original.prepare()
  original.start({ id: plan.id, confirmed: true })
  const first = await finish(original)
  const firstDraft = first.history.find((event) => event.entry_id === 'rascunho-1')
  const nextConfig = { ...config, campaignId: 'outra-campanha' }
  const next = createWorkflow(history, mock, nextConfig, template)
  await next.load(sheet, 'mesmos-contatos.xlsx')
  assert.deepEqual(next.state().contactTotals, {
    total: 2, valid: 2, invalid: 0, duplicates: 0, alreadyProcessed: 2, available: 0, blocked: 2, reconcilable: 0,
  })
  await assert.rejects(next.prepare(), /Nenhum contato disponível/)
  const detail = next.reprocessDetails(2, 1)
  assert.equal(detail.email, sampleContacts[1][1])
  assert.equal(detail.previousEventId, firstDraft.id)
  const payload = { line: 2, sheetVersion: 1, previousEventId: firstDraft.id }
  assert.throws(() => next.authorizeReprocess(payload), /Confirme explicitamente/)
  assert.throws(() => next.authorizeReprocess({ ...payload, previousEventId: -1, confirmed: true }), /histórico mudou/)
  assert.equal(requests.length, 2)
  next.authorizeReprocess({ ...payload, confirmed: true })
  assert.throws(() => next.authorizeReprocess({ ...payload, confirmed: true }), /Já existe uma autorização/)
  assert.deepEqual(next.state().rows.map((row) => row.status), ['authorized', 'created'])
  assert.equal(requests.length, 2)
  const authorization = next.state().history.find((event) => event.type === 'reprocess-authorized')
  assert.equal(authorization.reprocess_of, firstDraft.id)
  assert.equal(authorization.campaign_id, nextConfig.campaignId)
  assert.ok(Date.parse(authorization.time))

  const third = createWorkflow(history, mock, { ...config, campaignId: 'terceira' }, template)
  await third.load(sheet, 'mesmos-contatos.xlsx')
  assert.throws(() => third.reprocessDetails(2, 1), /Já existe uma autorização/)
  assert.equal(third.state().rows[0].status, 'blocked')
  const resumed = createWorkflow(history, mock, nextConfig, template)
  const mixed = workbook([sampleContacts[0], sampleContacts[1], sampleContacts[2],
    ['Pessoa Nova', 'nova@exemplo.invalid'], ['Duplicada', 'nova@exemplo.invalid']])
  await resumed.load(mixed, 'mista.xlsx')
  assert.deepEqual(resumed.state().rows.map((row) => row.status), ['authorized', 'created', 'invalid', 'invalid'])
  plan = await resumed.prepare()
  assert.equal(plan.batchSize, 1)
  resumed.start({ id: plan.id, confirmed: true })
  await finish(resumed)
  assert.equal(requests.length, 3)
  assert.notEqual(requests[2].key, requests[0].key)
  assert.equal(requests[2].legacyKey, undefined)
  assert.equal(history.latest(requests[0].key).entry_id, 'rascunho-1')
  assert.equal(history.latest(requests[2].key).entry_id, 'rascunho-3')
  const reload = createWorkflow(history, mock, nextConfig, template)
  await reload.load(sheet, 'mesmos-contatos.xlsx')
  await assert.rejects(reload.prepare(), /Nenhum contato disponível/)
})

test('reprocessamento incerto não recebe nova autorização nem grava de novo durante reconciliação', async (t) => {
  const history = temporaryHistory(t)
  let operationKey
  let drafts = 0
  const mock = async (mode, data) => {
    if (mode === 'probe') return ready
    drafts += 1
    if (drafts === 1) return { status: 'created', entryId: 'original', account }
    if (drafts === 2) {
      operationKey = data.key
      throw Object.assign(new Error('Sem resposta do Outlook'), { uncertain: true })
    }
    assert.equal(data.key, operationKey)
    assert.equal(data.reconcileOnly, true)
    if (drafts === 3) return { status: 'not-found', account }
    return { status: 'existing', entryId: 'confirmado-na-busca', account }
  }
  const flow = createWorkflow(history, mock, config, template)
  const sheet = workbook(sampleContacts.slice(0, 2))
  await flow.load(sheet, 'amostra.xlsx')
  let plan = await flow.prepare()
  flow.start({ id: plan.id, confirmed: true })
  await finish(flow)
  const { previousEventId } = flow.reprocessDetails(2, 1)
  flow.authorizeReprocess({ line: 2, sheetVersion: 1, previousEventId, confirmed: true })
  plan = await flow.prepare()
  flow.start({ id: plan.id, confirmed: true })
  assert.throws(() => flow.reprocessDetails(2, 1), /andamento/)
  await finish(flow)
  assert.throws(() => flow.reprocessDetails(2, 1), /Reconcilie/)

  const changed = createWorkflow(history, mock, { ...config, campaignId: 'depois-da-falha' }, template)
  await changed.load(sheet, 'amostra.xlsx')
  await assert.rejects(changed.prepare(), /Nenhum contato disponível/)
  assert.throws(() => changed.reprocessDetails(2, 1), /Reconcilie/)
  const resumed = createWorkflow(history, mock, config, template)
  await resumed.load(sheet, 'amostra.xlsx')
  assert.equal(resumed.state().contactTotals.available, 0)
  assert.equal(resumed.state().contactTotals.reconcilable, 1)
  plan = await resumed.prepare()
  assert.equal(plan.manualRecovery, false)
  resumed.start({ id: plan.id, confirmed: true, retryUnconfirmed: true })
  const missing = await finish(resumed)
  assert.equal(missing.rows[0].status, 'unconfirmed')
  assert.match(missing.rows[0].failure, /bloqueada até a reconciliação/)
  assert.throws(() => resumed.reprocessDetails(2, 1), /Reconcilie/)
  plan = await resumed.prepare()
  resumed.start({ id: plan.id, confirmed: true, retryUnconfirmed: true })
  assert.equal((await finish(resumed)).rows[0].status, 'existing')
  assert.equal(drafts, 4)
})

test('migra SQLite legado, preserva registros e impede reutilizar o ID com outro HTML', async (t) => {
  let history
  const dir = temporaryDirectory(t, () => history?.close())
  const db = new DatabaseSync(join(dir, 'historico.sqlite'))
  db.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, time TEXT NOT NULL, type TEXT NOT NULL, message TEXT NOT NULL, draft_key TEXT, company TEXT)')
  db.prepare('INSERT INTO events VALUES (1, ?, ?, ?, ?, ?)').run(new Date().toISOString(), 'processed', 'Histórico legado.', legacyDraftKey('contato-1@exemplo.invalid'), 'Empresa histórica')
  db.close()
  history = openHistory(dir)
  const local = { ...config, campaignId: 'binatek-teste' }
  const flow = createWorkflow(history, async () => ready, local, template)
  await flow.loadSample()
  assert.equal(flow.state().rows[0].status, 'existing')
  assert.equal(flow.state().history.find(({ id }) => id === 1).message, 'Histórico legado.')
  assert.equal(history.bindCampaign(local.mode, local.campaignId, 'modelo-anterior'), true)
  const plan = await flow.prepare()
  assert.throws(() => flow.start({ id: plan.id, confirmed: true }), /outro HTML/)
  const inspection = new DatabaseSync(join(dir, 'historico.sqlite'), { readOnly: true })
  try {
    assert.equal(inspection.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(inspection.prepare('SELECT message FROM events WHERE id = 1').get().message, 'Histórico legado.')
    assert.equal(inspection.prepare('SELECT company FROM events WHERE id = 1').get().company, 'Empresa histórica')
    assert.equal(inspection.prepare('SELECT count(company) AS total FROM events').get().total, 1)
  } finally {
    inspection.close()
  }
})

test('trata timeout como incerto e exige revisão explícita para tentar gravar novamente', async (t) => {
  const history = temporaryHistory(t)
  let attempts = 0
  const flow = createWorkflow(history, async (mode, data) => {
    if (mode === 'probe') return ready
    attempts += 1
    if (attempts === 1) throw Object.assign(new Error('O Outlook não respondeu a tempo.'), { uncertain: true })
    if (attempts === 2) {
      assert.equal(data.reconcileOnly, true)
      return { status: 'not-found', account }
    }
    assert.equal(data.reconcileOnly, false)
    return { status: 'created', entryId: 'após-revisão', account }
  }, config, template)
  await flow.loadSample()
  for (const retryUnconfirmed of [false, false, true]) {
    const plan = await flow.prepare({ limit: 1 })
    flow.start({ id: plan.id, confirmed: true, retryUnconfirmed })
    await finish(flow)
  }
  assert.equal(attempts, 3)
  assert.equal(flow.state().rows[0].status, 'created')
  assert.equal(flow.state().rows[1].status, 'pending')
})

test('não importa como válidas linhas ocultas, fórmulas em Nome/Email, colunas ou aba ocultas', async () => {
  const grid = [['Nome', 'Email'], ['Ana', 'ana@exemplo.invalid'], ['Bia', 'bia@exemplo.invalid'],
    ['Caio', 'caio@exemplo.invalid'], ['Duda', 'duda@exemplo.invalid']]
  const rows = await importContacts(workbook(grid, { hiddenRows: [3], formulas: ['B4', 'A5'] }), 'test')
  assert.deepEqual(rows[0].issues, [])
  assert.match(rows[1].issues.join(' '), /Linha oculta/)
  assert.match(rows[2].issues.join(' '), /coluna Email usa fórmula/)
  assert.match(rows[3].issues.join(' '), /coluna Nome usa fórmula/)
  await assert.rejects(importContacts(workbook(grid, { hiddenColumns: [2] }), 'test'), /Reexiba a\(s\) coluna\(s\) Email/)
  await assert.rejects(importContacts(workbook(grid, { hiddenSheet: true }), 'test'), /primeira aba da planilha está oculta/)
})

test('importação rejeitada bloqueia a lista anterior até a decisão explícita de mantê-la', async (t) => {
  const history = temporaryHistory(t)
  const flow = createWorkflow(history, async (mode) => mode === 'probe' ? ready
    : { status: 'created', entryId: 'id', account }, config, template)
  await flow.loadSample()
  await assert.rejects(flow.load(Buffer.from('não é xlsx'), 'quebrada.xlsx', '1'), /bloqueada até você decidir/)
  const state = flow.state()
  assert.equal(state.filename, 'Amostra fictícia')
  assert.equal(state.rejectedImport.name, 'quebrada.xlsx')
  await assert.rejects(flow.prepare(), /foi rejeitada/)
  assert.throws(() => flow.keepSheet({ sheetVersion: 1 }), /explicitamente/)
  assert.throws(() => flow.keepSheet({ sheetVersion: 0, confirmed: true }), /confirme a troca/)
  flow.keepSheet({ sheetVersion: 1, confirmed: true })
  assert.equal(flow.state().rejectedImport, undefined)
  assert.ok((await flow.prepare()).batchSize > 0)
  assert.throws(() => flow.keepSheet({ sheetVersion: 1, confirmed: true }), /Não há importação rejeitada/)
})

test('piloto obrigatório grava 1 rascunho e só libera os demais após aprovação explícita', async (t) => {
  const history = temporaryHistory(t)
  const calls = []
  const mock = async (mode, data) => {
    if (mode === 'probe') return ready
    calls.push(data)
    return { status: 'created', entryId: 'id-' + calls.length, account }
  }
  const flow = createWorkflow(history, mock, { ...config, pilotRequired: undefined }, template)
  await flow.loadSample()
  assert.equal(flow.state().pilot.status, 'needed')
  const pilot = await flow.prepare({ limit: 5 })
  assert.equal(pilot.batchSize, 1)
  assert.equal(pilot.pilot, true)
  flow.start({ id: pilot.id, confirmed: true })
  await finish(flow)
  assert.equal(calls.length, 1)
  assert.match(calls[0].expected.greeting, /tudo bem\?/)
  const awaiting = flow.state().pilot
  assert.equal(awaiting.status, 'awaiting')
  assert.equal(awaiting.email, calls[0].email)
  await assert.rejects(flow.prepare(), /piloto/i)
  assert.throws(() => flow.approvePilot({ eventId: awaiting.eventId }), /revisou/)
  assert.throws(() => flow.approvePilot({ eventId: awaiting.eventId + 99, confirmed: true }), /mudou/)
  flow.approvePilot({ eventId: awaiting.eventId, confirmed: true })
  assert.equal(flow.state().pilot.status, 'approved')
  const rest = await flow.prepare()
  assert.equal(rest.pilot, false)
  assert.ok(rest.batchSize > 1)
  flow.start({ id: rest.id, confirmed: true })
  await finish(flow)
  assert.equal(calls.length, 1 + rest.batchSize)
  // The approval is stored per campaign: a restarted panel does not ask for a new pilot.
  const restarted = createWorkflow(history, mock, { ...config, pilotRequired: undefined }, template)
  assert.equal(restarted.state().pilot.status, 'approved')
})

test('modelos Gmail e corporativo exigem seleção explícita e não misturam campanhas', async (t) => {
  const history = temporaryHistory(t)
  const calls = []
  const mock = async (mode, data) => {
    if (mode === 'probe') return ready
    calls.push(data)
    return { status: 'created', entryId: 'id-' + calls.length, account }
  }
  const slots = [
    { id: 'padrao', label: 'Modelo atual', file: 'email.html', status: 'ready', template },
    { id: 'gmail', label: 'Gmail', file: 'email-gmail.html', status: 'ready', template: { ...template, subject: 'Assunto Gmail' } },
    { id: 'corporativo', label: 'Corporativo e outros provedores', file: 'email-corporativo.html', status: 'missing', error: 'ausente' },
  ]
  const flow = createWorkflow(history, mock, config, slots)
  assert.equal(flow.state().activeTemplate, undefined)
  assert.match(flow.state().blockedReason, /Selecione o modelo/)
  await assert.rejects(flow.loadSample(), /Selecione explicitamente/)
  await assert.rejects(flow.loadSample('0', 'corporativo'), /não está disponível/)
  await flow.loadSample('0', 'gmail')
  assert.deepEqual(flow.state().activeTemplate, { id: 'gmail', label: 'Gmail', file: 'email-gmail.html' })
  assert.equal(flow.state().campaignId, config.campaignId + '--gmail')
  assert.equal(flow.state().templates.find(({ id }) => id === 'corporativo').status, 'missing')
  const plan = await flow.prepare()
  assert.equal(plan.template, 'Gmail')
  assert.equal(plan.subject, 'Assunto Gmail')
  flow.start({ id: plan.id, confirmed: true })
  await finish(flow)
  assert.ok(calls.length > 0 && calls.every(({ subject }) => subject === 'Assunto Gmail'))
  // Switching the model for the same contacts keeps the cross-campaign duplicate block.
  await flow.loadSample('1', 'padrao')
  assert.equal(flow.state().campaignId, config.campaignId)
  assert.equal(flow.state().contactTotals.available, 0)
  assert.ok(flow.state().rows.every((row) => row.status !== 'pending'))
})

test('a saudação e os links esperados vêm do modelo personalizado', () => {
  const expected = template.expectations({ name: 'Ana &amp; Bia' })
  assert.equal(expected.greeting, 'Olá, Ana &amp; Bia, tudo bem?')
  assert.ok(expected.links.includes('https://wa.me/5544991192816?text=Oi%21%20Tenho%20cadastro%20no%20NR-12%20Software%2C%20recebi%20o%20e-mail%20sobre%20a%20Bina%20e%20quero%20ver%20ela%20funcionando.'))
  assert.ok(expected.links.some((link) => link.endsWith('botao-whatsapp.png')))
  assert.ok(template.renderMail({ name: 'Ana' }).includes('fale com a gente pelo WhatsApp: (44) 99119-2816'))
})

test('modelos oficiais Gmail e corporativo: conteúdo íntegro, assunto próprio e só o nome personalizado', () => {
  const original = (file) => readFileSync(new URL('../templates/' + file, import.meta.url), 'utf8')
  const gmailBytes = readFileSync(new URL('../templates/email-gmail.html', import.meta.url))
  assert.equal(createHash('sha256').update(gmailBytes).digest('hex'),
    'b6339ed3134a080869d280c2655f599eb8eff421fc9100fa2ce54e1df5bc76fc')

  const slots = Object.fromEntries(loadTemplates().map((slot) => [slot.id, slot]))
  assert.ok(['padrao', 'gmail', 'corporativo'].every((id) => slots[id].status === 'ready'))
  assert.equal(slots.gmail.template.subject, 'Laudo NR-12 em menos de 30 minutos por máquina')
  assert.equal(slots.corporativo.template.subject, 'Lembra do NR-12 Software? Agora ele tem a Bina')
  for (const id of ['gmail', 'corporativo']) {
    const { template: model, file } = slots[id]
    const html = model.renderMail({ name: 'Ana Teste' })
    assert.equal(html.split('Ana Teste').join('[NOME]'), original(file))
    assert.equal(model.expectations({ name: 'Ana Teste' }).greeting, 'Olá, Ana Teste, tudo bem?')
    assert.ok(model.expectations({ name: 'Ana' }).links.every((link) => link.startsWith('https://wa.me/5544991192816?text=')))
  }
  const gmail = slots.gmail.template.renderMail({ name: 'Ana' })
  assert.ok(gmail.includes('<strong>Bina</strong><br>'))
  assert.ok(!gmail.includes('[ASSINATURA]'))
  const other = loadTemplates(undefined, { signature: 'Outra Pessoa' }).find(({ id }) => id === 'gmail')
  assert.equal(other.template.renderMail({ name: 'Ana' }), gmail)
  assert.equal(other.template.fingerprint, slots.gmail.template.fingerprint)
  // O banner configurado só substitui a área própria do modelo atual.
  const banner = loadTemplates('https://exemplo.com.br/banner.png', { signature: 'Assinatura Fictícia' })
  assert.ok(banner.every(({ status }) => status === 'ready'))
  assert.equal(banner.find(({ id }) => id === 'corporativo').template.fingerprint, slots.corporativo.template.fingerprint)
})

test('a assinatura é texto simples, escapado e configurado fora do modelo', () => {
  const page = '<html><head><title>A</title></head><body><p>Olá, [NOME]</p><p>[ASSINATURA]</p></body></html>'
  assert.throws(() => applyFixedFields(page), /BINATEK_SIGNATURE/)
  assert.equal(applyFixedFields('<p>sem marcador</p>'), '<p>sem marcador</p>')
  assert.ok(applyFixedFields(page, { signature: "Ana & D'Ávila" }).includes('<p>Ana &amp; D&#39;Ávila</p>'))
  for (const signature of ['[NOME]', '<b>Ana</b>', 'x'.repeat(81), '123']) {
    assert.throws(() => applyFixedFields(page, { signature }), /BINATEK_SIGNATURE/)
    assert.throws(() => readConfig({ BINATEK_SIGNATURE: signature }), /BINATEK_SIGNATURE/)
  }
  assert.equal(readConfig({ BINATEK_SIGNATURE: '  Ana   Souza ' }).signature, 'Ana Souza')
  assert.equal(readConfig({}).signature, undefined)
})

test('domínios reais: aceitos só na prévia web; o Outlook em teste continua exigindo .invalid', () => {
  const grid = [['Nome', 'E-mail'], ['Ana Teste', 'ana@gmail.com'], ['Bruno Teste', 'bruno@outlook.com'],
    ['Carla Teste', 'carla@empresa-ficticia.com.br'], ['Ana Repetida', 'ANA@gmail.com'], ['Sem Domínio', 'x@y']]
  const issues = (mode) => parseContacts(grid, mode).map((row) => row.issues.join(' '))
  const preview = issues('preview')
  assert.deepEqual(preview.slice(1, 3), ['', ''])
  assert.match(preview[0] + preview[3], /duplicad|repetid/i)
  assert.match(preview[4], /inválido/)
  assert.ok(issues('test').slice(0, 3).every((issue) => /\.invalid/.test(issue)))
  assert.ok(issues('campaign').slice(1, 3).every((issue) => issue === ''))
  assert.ok(!issues('campaign').some((issue) => /exige/.test(issue)))
})
