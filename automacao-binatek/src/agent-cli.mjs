import { spawn } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { normalizeSignature, validEmail } from './contact-data.mjs'
import { createAgent, createAgentClient, pairAgent } from './agent.mjs'
import { loadConfig, parseBannerUrl } from './config.mjs'
import { lockInstance, openHistory } from './history.mjs'
import { isCredential, isUuid } from './campaign-protocol.mjs'
import { createOutlook } from './outlook.mjs'
import { loadTemplates } from './template.mjs'

const root = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Binatek')
const folder = root && join(root, 'Agente')
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const credentialScript = fileURLToPath(new URL('../windows/credential.ps1', import.meta.url))

function accessCredential(action, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', credentialScript, action],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    // O primeiro PowerShell após o logon (antivírus, carga do .NET) pode levar mais de 10 s.
    const timer = setTimeout(() => child.kill(), 30_000)
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (value) => { output += value; if (output.length > 8192) child.kill() })
    child.stdin.on('error', () => {})
    child.on('error', () => { clearTimeout(timer); reject(new Error()) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(output.trim())
      else reject(new Error())
    })
    child.stdin.end(input ? JSON.stringify(input) : undefined)
  })
}

async function readInput() {
  let data = ''
  for await (const part of process.stdin.setEncoding('utf8')) {
    data += part
    if (data.length > 4096) throw new Error()
  }
  return JSON.parse(data)
}

function validSettings(settings) {
  return typeof settings.account === 'string' && validEmail(settings.account) && ['test', 'campaign'].includes(settings.mode)
}

async function pair() {
  const input = await readInput()
  const settings = { base: input.base, account: input.account?.trim()?.toLowerCase(), mode: input.mode,
    bannerUrl: parseBannerUrl(input.banner)?.href, signature: normalizeSignature(input.signature) }
  if (!validSettings(settings)) throw new Error()
  const paired = await pairAgent(settings.base, input.code)
  await accessCredential('Write', { ...settings, id: paired.id, token: paired.token })
  console.log('Notebook pareado. Selecione o dispositivo exibido no painel.')
}

async function run() {
  const settings = JSON.parse(await accessCredential('Read'))
  if (!validSettings(settings) || !isUuid(settings.id) || !isCredential(settings.token)) throw new Error()
  const config = { ...loadConfig(), mode: settings.mode, preferred: settings.account, fallback: false,
    bannerUrl: settings.bannerUrl, signature: settings.signature }
  const dataDir = config.dataDir ?? join(root, 'Historico')
  const unlock = lockInstance(dataDir)
  let history
  const startedAt = Date.now()
  let stopped = false
  const stop = () => { stopped = true }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    history = openHistory(dataDir)
    const agent = createAgent({
      id: settings.id, send: createAgentClient(settings.base, settings.token), history,
      outlook: createOutlook(config), config, templates: loadTemplates(config.bannerUrl, { signature: config.signature }),
    })
    let faults = 0
    while (!stopped) {
      try {
        // A new process ignores an old stop request. Pairing state and the draft ledger stay on disk.
        if (statSync(join(folder, 'stop')).mtimeMs >= startedAt) break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      try {
        await agent.tick()
        faults = 0
      } catch (error) {
        if (error.status === 401) break
        if (faults++ === 0) console.error('Binatek: comunicação com o painel interrompida. Aguardando retorno.')
      }
      if (!stopped) await delay(faults ? Math.min(30_000, 2000 * (faults + 1)) : agent.hasWork ? 2000 : 10_000)
    }
    agent.stop()
    while (agent.busy) await delay(250)
    // Final status, if the network is reachable. A restart otherwise reconciles through SQLite.
    try { await agent.tick({ claim: false }) } catch {}
  } finally {
    history?.close()
    unlock()
  }
}

try {
  if (process.platform !== 'win32' || !folder) throw new Error()
  mkdirSync(folder, { recursive: true })
  if (process.argv[2] === 'pair') await pair()
  else if (process.argv[2] === 'run') await run()
  else throw new Error()
} catch {
  console.error('Não foi possível concluir a operação do agente. Confira o pareamento, o perfil do Windows e a configuração local.')
  process.exitCode = 1
}
