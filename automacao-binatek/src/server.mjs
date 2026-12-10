import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { lockInstance, openHistory } from './history.mjs'
import { createOutlook } from './outlook.mjs'
import { createWorkflow } from './workflow.mjs'
import { loadConfig } from './config.mjs'
import { loadTemplates } from './template.mjs'
import { maxUpload } from './workbook.mjs'

const host = '127.0.0.1'
const root = new URL('../', import.meta.url)
const staticFiles = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['public/style.css', 'text/css; charset=utf-8']],
])
const artworkHost = 'https://raw.githubusercontent.com'
const fail = (message, status = 400) => Object.assign(new Error(message), { status })

async function body(req, max, errorMessage) {
  const declared = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(declared) || declared < 1 || declared > max) throw fail(errorMessage, 413)
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > max) throw fail(errorMessage, 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function jsonBody(req) {
  if (req.headers['content-type'] !== 'application/json') throw fail('Envie os dados da confirmação em JSON.', 415)
  const raw = await body(req, 2048, 'Confirmação acima do limite ou ausente.')
  try {
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
    return data
  } catch {
    throw fail('Confirmação em formato inválido.')
  }
}

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

export function openServer(config, mailTemplates = loadTemplates(config.bannerUrl, { signature: config.signature }), outlook = createOutlook(config)) {
  const origins = (mailTemplates.renderMail ? [mailTemplates] : mailTemplates.map((slot) => slot.template))
    .map((item) => item?.bannerOrigin)
  // data: cobre as imagens embutidas no modelo corporativo; imagem não executa script.
  const imageSources = [...new Set([artworkHost, ...origins].filter(Boolean)), 'data:'].join(' ')
  const pagePolicy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src " +
    imageSources + "; connect-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
  const previewPolicy = "default-src 'none'; img-src " +
    imageSources + "; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox"
  const directory = config.dataDir || fileURLToPath(new URL('dados-locais/', root))
  const unlock = lockInstance(directory)
  let history
  try {
    history = openHistory(directory)
  } catch (error) {
    unlock()
    throw error
  }
  const flow = createWorkflow(history, outlook, config, mailTemplates)
  const token = randomBytes(32).toString('base64url')
  const authorization = Buffer.from('Bearer ' + token)
  const authorized = (header) => {
    const provided = Buffer.from(header ?? '')
    return provided.length === authorization.length && timingSafeEqual(provided, authorization)
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const authority = host + ':' + server.address().port
    if (req.headers.host !== authority) return json(res, 403, { error: 'Abra o endereço local indicado no terminal.' })
    try {
      const base = 'http://' + authority
      const url = new URL(req.url, base)
      if (url.origin !== base || !req.url.startsWith('/')) throw fail('Endereço inválido.')
      const path = url.pathname
      if (req.method === 'GET' && staticFiles.has(path)) {
        const [file, type] = staticFiles.get(path)
        const content = readFileSync(new URL(file, root))
        res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': pagePolicy })
        return res.end(content)
      }
      if (!path.startsWith('/api/')) return json(res, 404, { error: 'Endereço não encontrado.' })
      if ((req.headers.origin && req.headers.origin !== base) || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
        throw fail('Abra a interface local para executar esta operação.', 403)
      }
      if (!authorized(req.headers.authorization)) throw fail('Abra o link de acesso impresso neste terminal.', 401)
      if (req.method === 'GET') {
        if (path === '/api/state') return json(res, 200, flow.state())
        if (path === '/api/reprocess') {
          return json(res, 200, flow.reprocessDetails(Number(url.searchParams.get('line')), url.searchParams.get('sheetVersion')))
        }
        if (path === '/api/preview') {
          const html = flow.preview(Number(url.searchParams.get('line')), url.searchParams.get('sheetVersion'))
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': previewPolicy })
          return res.end(html)
        }
      }
      if (req.method === 'POST') {
        if (req.headers['x-binatek-local'] !== '1') throw fail('Abra a interface local para executar esta operação.', 403)
        if (path === '/api/import') {
          const name = url.searchParams.get('name') ?? ''
          if (!/^[^/\\\x00-\x1f\x7f]{1,250}\.xlsx$/i.test(name)) throw fail('Selecione um arquivo .xlsx.')
          await flow.load(() => body(req, maxUpload, 'Envie um arquivo .xlsx de até 4 MB.'), name,
            req.headers['x-binatek-sheet-version'], url.searchParams.get('template') ?? undefined)
        } else if (path === '/api/sample') {
          await flow.loadSample(req.headers['x-binatek-sheet-version'], url.searchParams.get('template') ?? undefined)
        } else if (path === '/api/keep-sheet') {
          flow.keepSheet(await jsonBody(req))
        } else if (path === '/api/pilot-approve') {
          flow.approvePilot(await jsonBody(req))
        } else if (path === '/api/reprocess') {
          flow.authorizeReprocess(await jsonBody(req))
        } else if (path === '/api/prepare') {
          await flow.prepare(await jsonBody(req))
        } else if (path === '/api/start') {
          flow.start(await jsonBody(req))
          return json(res, 202, flow.state())
        } else if (path === '/api/stop') {
          flow.stop()
        } else if (path === '/api/outlook') {
          await flow.probe()
        } else {
          return json(res, 404, { error: 'Endereço não encontrado.' })
        }
        return json(res, 200, flow.state())
      }
      return json(res, 404, { error: 'Endereço não encontrado.' })
    } catch (error) {
      if (!error.status) console.error('Falha interna do painel. Verifique a configuração e o histórico locais.')
      if (!res.destroyed) return json(res, error.status || 500, { error: error.status ? error.message : 'Falha local. Consulte o terminal.' })
    }
  })

  const close = () => { history.close(); unlock() }
  server.once('close', close)
  server.once('error', (error) => {
    if (server.listening) return
    server.removeListener('close', close)
    close()
    if (error.code === 'EADDRINUSE') console.error('A porta local está em uso. Feche a instância anterior ou escolha BINATEK_PORT.')
  })
  server.listen(config.port, host)
  return { server, token }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { server, token } = openServer(loadConfig())
    server.once('error', () => { process.exitCode = 1 })
    server.once('listening', () => {
      if (process.stdout.isTTY) {
        console.log('Abra no navegador local: http://' + host + ':' + server.address().port + '/#access=' + token)
      } else {
        console.log('Painel local iniciado. Execute em um terminal interativo para obter o link privado de acesso.')
      }
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
