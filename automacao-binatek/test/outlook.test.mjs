import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadTemplates, template } from '../src/template.mjs'

const script = fileURLToPath(new URL('./mock-outlook.ps1', import.meta.url))
const commercial = 'comercial@binatek.com.br'
const defaultEmail = 'padrao@example.invalid'
const preferredIdentity = { email: commercial, profile: 'Mock', storeId: 'store-commercial', folderId: 'folder-commercial' }
const defaultIdentity = { email: defaultEmail, profile: 'Mock', storeId: 'store-default', folderId: 'folder-default' }
const message = {
  key: 'a'.repeat(64), subject: 'Teste', email: 'contato@example.invalid', html: '<p>Teste</p>',
  expected: { greeting: 'Teste', links: [] },
}

function run(mode, scenario, settings = {}) {
  const payload = mode === 'probe'
    ? { executionMode: 'test', preferred: commercial, fallback: true, ...settings }
    : { executionMode: 'test', ...message, account: preferredIdentity, ...settings }
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', script, mode], {
    env: { ...process.env, BINATEK_MOCK_OUTLOOK: JSON.stringify(scenario) },
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 25000,
  })
  assert.ifError(result.error)
  assert.ok(result.stdout, result.stderr)
  return { code: result.status, ...JSON.parse(result.stdout) }
}

function assertSaved(result, email) {
  assert.equal(result.code, 0, result.message)
  assert.equal(result.status, 'created')
  assert.equal(result.account.email, email)
  assert.equal(result.entryId, 'mock:' + email)
}

function assertError(result, stage, expected) {
  assert.equal(result.code, 1)
  assert.equal(result.status, 'error')
  assert.equal(result.stage, stage)
  assert.match(result.message, expected)
}

const windows = { skip: process.platform !== 'win32' }

test('o PowerShell recebe o modelo oficial completo e bloqueia marcadores pendentes', windows, () => {
  const html = template.renderMail({ name: 'Ágata' })
  const expected = template.expectations({ name: 'Ágata' })
  assert.match(expected.greeting, /Ágata/)
  assert.ok(expected.links.some((link) => link.startsWith('https://wa.me/')))
  assertSaved(run('draft', { hasPreferred: true, clearSubjectOnBody: true }, { html, subject: template.subject, expected }), commercial)
  assertError(run('draft', { hasPreferred: true }, { html: '<p>Olá, [NOME]</p>' }),
    'validar entrada', /marcadores sem substituição/)
})

test('o PowerShell grava e reconfere os modelos Gmail e corporativo completos', windows, () => {
  for (const slot of loadTemplates(undefined, { signature: 'Assinatura Fictícia' }).filter(({ id }) => id !== 'padrao')) {
    assert.equal(slot.status, 'ready', slot.error)
    const html = slot.template.renderMail({ name: 'Ágata' })
    const expected = slot.template.expectations({ name: 'Ágata' })
    assertSaved(run('draft', { hasPreferred: true }, { html, subject: slot.template.subject, expected }), commercial)
  }
})

test('rejeita assunto vazio antes de gravar e confere o assunto persistido', windows, () => {
  const scenario = { hasPreferred: true }
  assertError(run('draft', scenario, { subject: '   ' }), 'validar entrada', /assunto válido/)
  const notAssigned = run('draft', { ...scenario, ignoreSubject: true })
  assertError(notAssigned, 'preencher assunto', /antes de salvar/)
  assert.equal(notAssigned.entryId, null)
  for (const change of [{ blankAfterSave: true }, { changeSubjectAfterSave: true }]) {
    const reopened = run('draft', { ...scenario, ...change })
    assertError(reopened, 'confirmar rascunho', /sem assunto ou com assunto diferente/)
    assert.equal(reopened.entryId, 'mock:' + commercial)
  }
  const existing = run('draft', { ...scenario, existingKey: message.key, blankExistingSubject: true })
  assertError(existing, 'buscar duplicados', /sem assunto ou com assunto diferente/)
  assert.equal(existing.entryId, 'mock:existing')
})

test('seleciona comercial e confirma SendUsingAccount no Save e na reabertura', windows, () => {
  const scenario = { hasPreferred: true, hasExplicitDefault: true }
  const probe = run('probe', scenario, { preferred: commercial.toUpperCase(), fallback: false })
  assert.equal(probe.code, 0, probe.message)
  assert.equal(probe.account.isFallback, false)
  assert.equal(probe.account.email, commercial)
  assertSaved(run('draft', scenario, { account: probe.account }), commercial)
})

test('usa a padrão disponibilizada pelo Outlook e mantém a seleção se a comercial reaparecer', windows, () => {
  const probe = run('probe', { hasExplicitDefault: true })
  assert.equal(probe.code, 0, probe.message)
  assert.equal(probe.account.isFallback, true)
  assert.match(probe.account.message, /preferencial indisponível.*Utilizando a conta padrão/)
  assertSaved(run('draft', { hasPreferred: true, hasExplicitDefault: true }, { account: probe.account }), defaultEmail)
})

test('bloqueia comercial ausente sem fallback e padrão ambígua com fallback', windows, () => {
  assertError(run('probe', { hasExplicitDefault: true }, { fallback: false }), 'selecionar conta', /Fallback desabilitado/)
  assertError(run('probe', {}), 'selecionar conta', /Não foi possível identificar a conta padrão/)
})

test('respeita a configuração se a atribuição da preferencial falhar antes do lote', windows, () => {
  const scenario = { hasPreferred: true, rejectPreferred: true, hasExplicitDefault: true }
  const probe = run('probe', scenario)
  assert.equal(probe.account.email, defaultEmail)
  assert.match(probe.account.message, /Falha ao selecionar a conta preferencial/)
  assertError(run('probe', scenario, { fallback: false }), 'selecionar conta', /Falha ao selecionar.*Fallback desabilitado/)
  assertError(run('probe', { rejectDefault: true, hasExplicitDefault: true }), 'selecionar conta', /Não foi possível usar a conta padrão/)
  assert.equal(run('probe', { singleAccount: true }, { preferred: '' }).account.email, defaultEmail)
})

test('durante o lote bloqueia mudança de perfil, pasta, conta ausente ou rejeitada', windows, () => {
  assertError(run('draft', { hasPreferred: true, profile: 'Outro' }), 'selecionar conta', /perfil do Outlook mudou/)
  assertError(run('draft', { hasPreferred: true }, { account: { ...preferredIdentity, folderId: 'outra' } }), 'selecionar conta', /pasta.*mudou/)
  assertError(run('draft', { hasExplicitDefault: true }), 'selecionar conta', /não está mais disponível/)
  const rejected = run('draft', { hasPreferred: true, rejectPreferred: true, hasExplicitDefault: true })
  assertError(rejected, 'selecionar conta', /rejeitada/)
  assert.equal(rejected.entryId, null)
})

test('separa conta disponível de uma pasta Rascunhos inacessível', windows, () => {
  const scenario = { hasPreferred: true, hasExplicitDefault: true, missingPreferredDrafts: true }
  const probe = run('probe', scenario)
  assert.equal(probe.code, 0, probe.message)
  assert.equal(probe.account.email, defaultEmail)
  assert.equal(probe.account.folderId, defaultIdentity.folderId)
  const draft = run('draft', scenario)
  assertError(draft, 'selecionar conta', /não confirmou a pasta Rascunhos/)
  assert.equal(draft.entryId, null)
})

test('busca chave na pasta legada, reconcilia sem gravar e não confirma item editado', windows, () => {
  const scenario = { hasPreferred: true, existingKey: message.key }
  const found = run('draft', scenario, { reconcileOnly: true })
  assert.equal(found.code, 0, found.message)
  assert.equal(found.status, 'existing')
  assert.equal(found.entryId, 'mock:existing')
  const missing = run('draft', { hasPreferred: true }, { reconcileOnly: true })
  assert.equal(missing.status, 'not-found')
  assert.equal(missing.entryId, undefined)
  assertError(run('draft', { ...scenario, wrongExistingAccount: true }), 'buscar duplicados', /não confirmou a conta/)
  const edited = run('draft', { ...scenario, editedExistingSubject: true }, { reconcileOnly: true })
  assertError(edited, 'buscar duplicados', /assunto diferente/)
  assert.equal(edited.entryId, 'mock:existing')
})

test('detecta perda de conta após Save e protege o modo de teste no PowerShell', windows, () => {
  const result = run('draft', { hasPreferred: true, forgetAfterSave: true })
  assertError(result, 'confirmar rascunho', /não confirmou a conta/)
  assert.equal(result.entryId, 'mock:' + commercial)
  assertError(run('draft', {}, { email: 'contato@example.com', account: defaultIdentity }), 'validar entrada', /dados da mensagem inválidos/)
  assertError(run('draft', {}, { executionMode: 'campaign', email: 'contato@example.com;outro@example.com' }), 'validar entrada', /dados da mensagem inválidos/)
})

test('mutex impede gravação quando outro processo mantém o acesso', { ...windows, timeout: 30000 }, async () => {
  const mutexName = 'Local\\BinatekOutlookMock-' + randomUUID()
  const locker = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$m = [Threading.Mutex]::new($false, $env:BINATEK_TEST_MUTEX); if (-not $m.WaitOne(3000)) { exit 2 }; " +
    "[Console]::WriteLine('held'); try { [void][Console]::ReadLine() } finally { $m.ReleaseMutex(); $m.Dispose() }"],
  { env: { ...process.env, BINATEK_TEST_MUTEX: mutexName }, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = once(locker, 'close')
  try {
    const signal = await Promise.race([once(locker.stdout, 'data'), closed.then(() => [])])
    assert.equal(String(signal[0]).trim(), 'held')
    const result = run('draft', { hasPreferred: true, mutexName })
    assertError(result, 'reservar acesso aos rascunhos', /Outra operação/)
    assert.equal(result.entryId, null)
  } finally {
    locker.stdin.end()
    await closed
  }
})

test('reabre o rascunho e só confirma com um destinatário SMTP, assunto, saudação e links esperados', windows, () => {
  const scenario = { hasPreferred: true }
  assertSaved(run('draft', { ...scenario, noSmtpProperty: true }), commercial)
  const cases = [
    [{ extraRecipient: true }, {}, /exatamente um destinatário/],
    [{ wrongRecipient: true }, {}, /destinatário efetivo/],
    [{ alterBody: true }, {}, /saudação personalizada/],
    [{}, { expected: { greeting: 'Olá, Outra Pessoa', links: [] } }, /saudação personalizada/],
    [{}, { expected: { greeting: 'Teste', links: ['https://wa.me/5500000000000'] } }, /links e imagens/],
  ]
  for (const [change, settings, expected] of cases) {
    const result = run('draft', { ...scenario, ...change }, settings)
    assertError(result, 'confirmar rascunho', expected)
    assert.equal(result.entryId, 'mock:' + commercial)
  }
  assertError(run('draft', scenario, { expected: undefined }), 'validar entrada', /critérios de conferência/)
  const existing = run('draft', { ...scenario, existingKey: message.key, wrongRecipient: true }, { reconcileOnly: true })
  assertError(existing, 'buscar duplicados', /destinatário efetivo/)
  assert.equal(existing.entryId, 'mock:existing')
})
