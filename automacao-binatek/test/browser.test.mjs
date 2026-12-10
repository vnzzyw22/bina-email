import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { createAgent, createAgentClient, pairAgent } from '../src/agent.mjs'
import { createCampaignHandlers } from '../src/campaign-api.mjs'
import { schema } from '../src/campaign-schema.mjs'
import { createCampaignStore } from '../src/campaign-store.mjs'
import { sampleContacts } from '../src/contact-data.mjs'
import { openServer } from '../src/server.mjs'
import { openHistory } from '../src/history.mjs'
import { loadTemplates, template } from '../src/template.mjs'
import { account, config, ready, workbook } from './fixtures.mjs'

const candidates = [process.env.BINATEK_TEST_CHROME]
for (const folder of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
  if (folder) candidates.push(join(folder, 'Google/Chrome/Application/chrome.exe'), join(folder, 'Microsoft/Edge/Application/msedge.exe'))
}
candidates.push('/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
const chromium = candidates.find((file) => file && existsSync(file))

async function until(check, description) {
  const end = Date.now() + 10_000
  while (Date.now() < end) {
    try {
      const value = await check()
      if (value) return value
    } catch { /* The window or its frame can be replaced during navigation. */ }
    await delay(60)
  }
  throw new Error('O navegador não confirmou: ' + description)
}

async function connectToPage(port) {
  const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) })
  const page = (await response.json()).find(({ type }) => type === 'page')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', () => reject(new Error('Chromium DevTools indisponível.')), { once: true })
  })
  const pending = new Map()
  let id = 0
  let uncaughtErrors = 0
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data)
    if (reply.method === 'Runtime.exceptionThrown') uncaughtErrors += 1
    const waiter = pending.get(reply.id)
    if (waiter) {
      pending.delete(reply.id)
      if (reply.error) waiter.reject(new Error('O Chromium recusou ' + waiter.method))
      else waiter.resolve(reply.result)
    }
  })
  function send(method, params = {}, sessionId) {
    const callId = ++id
    let timer
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        pending.delete(callId)
        reject(new Error('Tempo esgotado no comando ' + method))
      }, 3000)
      pending.set(callId, { method, resolve, reject })
      socket.send(JSON.stringify({ id: callId, method, params, sessionId }))
    }).finally(() => clearTimeout(timer))
  }
  async function evaluate(expression, sessionId, contextId) {
    const result = await send('Runtime.evaluate', { expression, contextId, returnByValue: true }, sessionId)
    if (result.exceptionDetails) throw new Error('Não foi possível ler a página de teste.')
    return result.result.value
  }
  async function frameContents(expression) {
    const targets = (await send('Target.getTargets')).targetInfos
    const target = targets.find(({ type, url }) => type === 'iframe' && url.startsWith('about:srcdoc'))
    if (target) {
      const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
      try {
        return await evaluate(expression, sessionId)
      } finally {
        await send('Target.detachFromTarget', { sessionId })
      }
    }
    const { frameTree } = await send('Page.getFrameTree')
    const inline = frameTree.childFrames?.find(({ frame }) => frame.url.startsWith('about:srcdoc'))
    if (!inline) return
    const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: inline.frame.id, worldName: 'binatek-test' })
    return evaluate(expression, undefined, executionContextId)
  }
  return { send, evaluate, frameContents, errors: () => uncaughtErrors, close: () => socket.close() }
}

const browserAvailable = chromium ? false : 'Chrome, Chromium ou Edge indisponível'

test('Chromium percorre acesso, importação, prévia e piloto com Outlook simulado', {
  skip: browserAvailable, timeout: 60_000,
}, async (t) => {
  const systemTemp = await realpath(tmpdir())
  const directory = await mkdtemp(join(systemTemp, 'binatek-browser-test-'))
  let server
  let browser
  let chrome
  let closed
  let drafts = 0
  try {
    const templates = loadTemplates(undefined, { signature: 'Assinatura Fictícia' })
    const opened = openServer({ ...config, dataDir: join(directory, 'sqlite') }, templates, async (mode, data) => {
      if (mode === 'probe') return ready
      assert.equal(mode, 'draft')
      assert.match(data.email, /\.invalid$/)
      assert.equal(data.account.email, account.email)
      return { status: 'created', entryId: 'browser-mock-' + ++drafts, account }
    })
    server = opened.server
    await once(server, 'listening')
    const base = 'http://127.0.0.1:' + server.address().port + '/'
    const profile = join(directory, 'chrome-profile')
    chrome = spawn(chromium, [
      '--headless', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir=' + profile, 'about:blank',
    ], { stdio: 'ignore', windowsHide: true })
    closed = once(chrome, 'close')
    void closed.catch(() => {})
    const portFile = await until(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8'), 'porta DevTools')
    browser = await connectToPage(portFile.split(/\r?\n/)[0])
    const { send, evaluate, frameContents } = browser

    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url: base })
    await until(() => evaluate("document.getElementById('message')?.textContent.includes('link de acesso')"), 'acesso recusado sem token')
    await t.test('aceita o link privado na mesma aba e remove o token da URL', async () => {
      await evaluate("location.hash = " + JSON.stringify('access=' + opened.token))
      await until(() => evaluate("!location.hash && Boolean(sessionStorage.getItem('binatek-access')) && " +
        "document.documentElement.dataset.runMode === 'test'"), 'acesso na mesma aba')
    })
    await evaluate("document.getElementById('template').value = 'padrao'")

    async function upload(bytes, filename) {
      await evaluate("(() => { const transfer = new DataTransfer(); const bytes = Uint8Array.from(atob(" +
        JSON.stringify(bytes.toString('base64')) + "), c => c.charCodeAt(0)); transfer.items.add(new File([bytes], " +
        JSON.stringify(filename) + ")); const field = document.getElementById('file'); field.files = transfer.files; " +
        "field.dispatchEvent(new Event('change', { bubbles: true })); })()")
    }
    await upload(Buffer.from('invalid xlsx'), 'invalida.xlsx')
    await until(() => evaluate("document.getElementById('message').classList.contains('issue') && !document.getElementById('upload').disabled"), 'mensagem de planilha inválida')

    const rows = [sampleContacts[0], ['Luísa & <Equipe>', 'primeiro@exemplo.invalid'], ...sampleContacts.slice(2)]
    await upload(workbook(rows), 'contatos-ficticios.xlsx')
    await until(() => evaluate("document.getElementById('pending').textContent === '6' && document.querySelector('iframe').srcdoc.includes('Lu\\u00edsa')"), 'planilha importada')
    assert.equal(await evaluate("document.querySelector('iframe').getAttribute('sandbox')"), '')
    const preview = await until(() => frameContents("document.body?.textContent.includes('Lu\\u00edsa & <Equipe>') && " +
      "({ hasScript: Boolean(document.querySelector('script')), images: [...document.images].map(i => i.src)," +
      " links: [...document.querySelectorAll('a[href]')].map(a => new URL(a.href).protocol).sort() })"), 'conteúdo renderizado no iframe')
    assert.deepEqual(preview, {
      hasScript: false,
      images: ['https://raw.githubusercontent.com/DesenvolvedorProtmar02/email-juliana/42eff9b71113656e4abb0607c0da892b3e1686ef/botao-whatsapp.png'],
      // WhatsApp button and its text fallback share the same https link.
      links: ['https:', 'https:', 'mailto:'],
    })
    await evaluate("document.querySelectorAll('#contacts button')[1].click()")
    await until(() => frameContents("document.body?.textContent.includes('Pessoa de teste 2')"), 'troca da prévia individual')

    await evaluate("document.getElementById('pilot').click(); document.getElementById('start').click()")
    await until(() => evaluate("!document.getElementById('confirmation').hidden && !document.getElementById('confirm-start').disabled"), 'painel de confirmação')
    assert.equal(await evaluate("document.getElementById('confirmation-details').lastElementChild.textContent"), '3')
    assert.ok(await evaluate("document.getElementById('confirmation-details').textContent.includes(" + JSON.stringify(account.email) + ")"))
    assert.equal(drafts, 0)
    await evaluate("document.getElementById('confirm-start').click()")
    await until(() => evaluate("document.getElementById('processed').textContent === '3'"), 'resultado do piloto')
    assert.equal(drafts, 3)

    const replacement = workbook([sampleContacts[0], ['Novo Contato', 'novo@exemplo.invalid'], rows[1]])
    assert.equal(await evaluate("document.getElementById('upload').textContent"), 'Trocar planilha')
    await upload(replacement, 'substituta.xlsx')
    assert.ok(await evaluate("document.getElementById('sheet-replacement').open"))
    assert.ok(await evaluate("document.getElementById('sheet-replacement-summary').textContent.includes('contatos-ficticios.xlsx')"))
    assert.equal(await evaluate("document.getElementById('filename').textContent"), 'contatos-ficticios.xlsx')
    await evaluate("document.getElementById('cancel-sheet-replacement').click()")
    assert.equal(await evaluate("document.getElementById('contacts').children.length"), 6)
    await upload(replacement, 'substituta.xlsx')
    await evaluate("document.getElementById('confirm-sheet-replacement').click()")
    await until(() => evaluate("document.getElementById('filename').textContent === 'substituta.xlsx' && " +
      "document.getElementById('contacts').children.length === 2 && document.getElementById('processed').textContent === '1'"),
    'planilha trocada com um contato já processado')
    await until(() => frameContents("document.body?.textContent.includes('Novo Contato')"), 'prévia da planilha substituta')
    assert.equal(drafts, 3)
    assert.equal(await evaluate("document.getElementById('start').disabled"), false)
    assert.ok(await evaluate("document.getElementById('contacts-summary').textContent.includes('Bloqueados: 1')"))

    await upload(workbook([sampleContacts[0], rows[1]]), 'ja-processado.xlsx')
    await evaluate("document.getElementById('confirm-sheet-replacement').click()")
    await until(() => evaluate("document.getElementById('filename').textContent === 'ja-processado.xlsx' && " +
      "document.getElementById('start').disabled && document.getElementById('contacts-blocked-notice').textContent.includes('Todos os contatos')"),
    'aviso de planilha inteiramente bloqueada')
    await evaluate("document.getElementById('allow-reprocess').click()")
    await until(() => evaluate("document.getElementById('reprocess-dialog').open"), 'confirmação individual')
    assert.equal(await evaluate("document.getElementById('reprocess-email').textContent"), 'primeiro@exemplo.invalid')
    assert.ok(await evaluate("document.getElementById('reprocess-history').textContent.includes('Rascunho criado')"))
    await evaluate("document.getElementById('cancel-reprocess').click()")
    assert.equal(await evaluate("document.getElementById('start').disabled"), true)
    assert.equal(drafts, 3)
    await evaluate("document.getElementById('allow-reprocess').click()")
    await until(() => evaluate("document.getElementById('reprocess-dialog').open"), 'confirmação reaberta')
    await evaluate("document.getElementById('confirm-reprocess').click()")
    await until(() => evaluate("!document.getElementById('start').disabled && " +
      "document.getElementById('contacts').textContent.includes('Reprocessamento autorizado')"), 'autorização de um contato')
    assert.equal(drafts, 3)
    assert.equal(browser.errors(), 0, 'O painel não deve lançar erros JavaScript durante o fluxo.')

    await t.test('Gmail no seletor conserva o assunto e personaliza a prévia', async () => {
      const subject = 'Laudo NR-12 em menos de 30 minutos por máquina'
      assert.equal(await evaluate("document.querySelector('#template option[value=gmail]').disabled"), false)
      await evaluate("document.getElementById('template').value = 'gmail'")
      await upload(workbook([sampleContacts[0], ['Luísa & <Equipe>', 'contato-gmail@exemplo.invalid']]), 'gmail-ficticio.xlsx')
      await evaluate("document.getElementById('confirm-sheet-replacement').click()")
      await until(() => evaluate("document.getElementById('active-template').textContent.endsWith('Gmail') && " +
        "document.getElementById('subject').textContent === " + JSON.stringify(subject)), 'modelo Gmail vinculado')
      await until(() => frameContents("document.body?.textContent.includes('Luísa & <Equipe>') && " +
        "[...document.querySelectorAll('strong')].some(element => element.textContent === 'Bina' && " +
        "element.parentElement.textContent.includes('boas festas,')) && !document.body.textContent.includes('Assinatura Fictícia')"),
      'saudação e assinatura renderizadas no Gmail')
      assert.equal(drafts, 3)
      assert.equal(browser.errors(), 0)
    })
  } finally {
    if (chrome && chrome.exitCode === null) {
      try { await browser?.send('Browser.close') } catch { /* Chrome can close the socket before answering. */ }
      if (!await Promise.race([closed.then(() => true, () => true), delay(3000, false, { ref: false })])) {
        chrome.kill()
        await closed
      }
    }
    browser?.close()
    if (server?.listening) {
      const stopped = once(server, 'close')
      server.close()
      await stopped
    }
    const target = await realpath(directory)
    assert.equal(dirname(target), systemTemp, 'O perfil e o SQLite temporários devem ficar diretamente na pasta temporária.')
    await rm(target, { recursive: true, maxRetries: 8, retryDelay: 250 })
  }
})

test('Chromium usa o build de produção para parear, importar, liberar o piloto e acompanhar a fila', {
  skip: browserAvailable, timeout: 70_000,
}, async () => {
  const source = fileURLToPath(new URL('../', import.meta.url))
  const env = { BINATEK_WEB_USER: 'teste-web', BINATEK_WEB_PASSWORD: randomBytes(24).toString('hex') }
  const fakeQueueKey = randomBytes(32).toString('base64url')
  const fakeDatabaseUrl = 'postgresql://mock:' + randomBytes(12).toString('hex') + '@example.invalid/binatek'
  execFileSync(process.execPath, ['src/build-web.mjs'], { cwd: source, env: {
    ...process.env, ...env, BINATEK_SIGNATURE: '', BINATEK_BANNER_URL: '',
    BINATEK_QUEUE_KEY: fakeQueueKey, BINATEK_DATABASE_URL: fakeDatabaseUrl,
  }, windowsHide: true })
  const systemTemp = await realpath(tmpdir())
  const directory = await mkdtemp(join(systemTemp, 'binatek-web-test-'))
  const db = new PGlite()
  const history = openHistory(join(directory, 'sqlite'))
  let server
  let browser
  let chrome
  let closed
  let timer
  try {
    await db.exec(schema)
    const auth = 'Basic ' + Buffer.from(env.BINATEK_WEB_USER + ':' + env.BINATEK_WEB_PASSWORD).toString('base64')
    const handlers = createCampaignHandlers(() => store, env)
    const store = createCampaignStore(db, randomBytes(32))
    const vercel = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'))
    const csp = vercel.headers[0].headers.find(({ key }) => key === 'Content-Security-Policy').value
    const files = new Map([['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
      ['/browser-mode.js', ['browser-mode.js', 'text/javascript']], ['/campaign-panel.js', ['campaign-panel.js', 'text/javascript']],
      ['/style.css', ['style.css', 'text/css']]])
    server = createServer(async (req, res) => {
      try {
        const origin = 'http://127.0.0.1:' + server.address().port
        const url = new URL(req.url, origin)
        if (url.pathname === '/api/campaign') {
          const reply = await handlers.panel(new Request(url, {
            method: req.method, headers: { ...req.headers, Authorization: auth },
            ...(req.method === 'POST' && { body: Readable.toWeb(req), duplex: 'half' }),
          }))
          res.writeHead(reply.status, Object.fromEntries(reply.headers))
          res.end(Buffer.from(await reply.arrayBuffer()))
          return
        }
        const file = files.get(url.pathname)
        if (!file) { res.writeHead(404).end(); return }
        const payload = await readFile(join(source, 'dist', file[0]))
        assert.ok(!payload.includes(env.BINATEK_WEB_PASSWORD))
        assert.ok(!payload.includes(fakeQueueKey) && !payload.includes(fakeDatabaseUrl))
        res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8', 'Content-Security-Policy': csp }).end(payload)
      } catch { res.writeHead(500).end() }
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const profile = join(directory, 'chrome-profile')
    chrome = spawn(chromium, [
      '--headless', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir=' + profile, 'about:blank',
    ], { stdio: 'ignore', windowsHide: true })
    closed = once(chrome, 'close')
    void closed.catch(() => {})
    const portFile = await until(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8'), 'porta DevTools')
    browser = await until(() => connectToPage(portFile.split(/\r?\n/)[0]), 'conexão com o DevTools')
    const { send, evaluate } = browser
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port })
    await until(() => evaluate("!document.getElementById('agent-pair')?.disabled && document.getElementById('agent-connection')?.textContent.includes('pareamento')"), 'pareamento habilitado')
    assert.ok(await evaluate("(() => { const gmail = document.querySelector('#template option[value=gmail]'); return !gmail.disabled && gmail.textContent === 'Gmail' })()"))
    assert.equal(await evaluate("document.getElementById('start').disabled"), true)
    await evaluate("document.getElementById('agent-pair').click()")
    const code = await until(() => evaluate("document.getElementById('agent-code')?.textContent"), 'código de uso único')
    const base = 'https://agent.test'
    const fetcher = (url, options) => handlers.agent(new Request(url, options))
    const paired = await pairAgent(base, code, { fetcher })
    let drafts = 0
    const agent = createAgent({ id: paired.id, history, config: { ...config, preferred: account.email, fallback: false },
      templates: [{ id: 'padrao', status: 'ready', template }], send: createAgentClient(base, paired.token, { fetcher }),
      outlook: async (mode, data) => {
        if (mode === 'probe') return ready
        assert.match(data.email, /\.invalid$/)
        assert.equal(data.account.email, account.email)
        return { status: 'created', entryId: 'browser-web-' + ++drafts, account }
      },
    })
    await agent.tick()
    timer = setInterval(() => { void agent.tick().catch(() => {}) }, 60)
    await until(() => evaluate("document.getElementById('agent-account').textContent.includes('@')"), 'conta validada')
    await evaluate("document.getElementById('template').value='padrao'")
    const bytes = workbook(sampleContacts)
    await evaluate("(() => { const transfer = new DataTransfer(); const bytes = Uint8Array.from(atob(" +
      JSON.stringify(bytes.toString('base64')) + "), c => c.charCodeAt(0)); transfer.items.add(new File([bytes], 'ficticia.xlsx')); " +
      "const field = document.getElementById('file'); field.files = transfer.files; field.dispatchEvent(new Event('change')); })()")
    await until(() => evaluate("!document.getElementById('start').disabled && document.querySelector('iframe').srcdoc.includes('Pessoa de teste 1')"), 'prévia e lote habilitado')
    await evaluate("document.getElementById('start').click(); document.getElementById('campaign-create').click()")
    await until(() => evaluate("!document.getElementById('campaign-launch').hidden && !document.getElementById('campaign-launch').disabled"), 'histórico conferido')
    assert.equal(drafts, 0)
    await evaluate("document.getElementById('campaign-launch').click()")
    await until(() => evaluate("document.getElementById('ask-dialog').open"), 'confirmação visual do piloto')
    assert.ok((await evaluate("document.getElementById('ask-text').textContent")).includes(account.email))
    assert.equal(drafts, 0)
    await evaluate("document.getElementById('ask-ok').click()")
    await until(() => evaluate("!document.getElementById('campaign-pilot').hidden"), 'piloto disponível')
    assert.equal(drafts, 1)
    assert.equal(await evaluate("document.getElementById('campaign-approve').disabled"), true)
    await evaluate("document.getElementById('campaign-reviewed').click(); document.getElementById('campaign-approve').click()")
    await until(() => evaluate("document.getElementById('campaign-percent').textContent === '100%'"), 'fila concluída')
    assert.equal(drafts, 6)
    assert.equal(await evaluate("document.getElementById('campaign-rows').rows.length"), 6)
    assert.equal(browser.errors(), 0)
  } finally {
    clearInterval(timer)
    if (chrome && chrome.exitCode === null) {
      try { await browser?.send('Browser.close') } catch {}
      if (!await Promise.race([closed.then(() => true, () => true), delay(3000, false, { ref: false })])) {
        chrome.kill()
        await closed
      }
    }
    browser?.close()
    if (server?.listening) {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
    history.close()
    await db.close()
    const target = await realpath(directory)
    assert.equal(dirname(target), systemTemp)
    await rm(target, { recursive: true, maxRetries: 8, retryDelay: 250 })
  }
})
