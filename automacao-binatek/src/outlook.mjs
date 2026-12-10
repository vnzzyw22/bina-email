import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const script = fileURLToPath(new URL('./outlook.ps1', import.meta.url))
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const systemError = (message, flags) => Object.assign(new Error(message), flags)

export function createOutlook(config) {
  const { mode: executionMode, preferred, fallback } = config
  return function outlook(mode, data) {
    if (process.platform !== 'win32') {
      return Promise.reject(systemError('O Outlook clássico via COM requer Windows.', { stopBatch: true }))
    }
    const payload = mode === 'probe' ? { executionMode, preferred, fallback } : { ...data, executionMode }
    return new Promise((resolve, reject) => {
      // Bypass vale só para este processo: o Windows Home vem com a política Restricted e o pacote baixado carrega a marca da internet.
      const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', script, mode], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      let timedOut = false
      let invalidOutput = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill()
      }, mode === 'probe' ? 25000 : 90000)
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        if (invalidOutput) return
        stdout += chunk
        if (stdout.length > 65_536) {
          invalidOutput = true
          child.kill()
        }
      })
      child.stderr.resume()
      child.stdin.on('error', () => {
        // The process exit and its JSON response determine whether it attempted a save.
      })
      child.on('error', () => {
        clearTimeout(timer)
        reject(systemError('Não foi possível iniciar o Windows PowerShell.', { stopBatch: true }))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (timedOut) {
          reject(systemError('O Outlook não respondeu a tempo. Confira Rascunhos antes de retomar.', { uncertain: mode === 'draft', stopBatch: true }))
          return
        }
        let result
        if (!invalidOutput) {
          try { result = JSON.parse(stdout.trim()) } catch { /* A missing result leaves the draft uncertain. */ }
        }
        if (code === 0 && result?.status && result.status !== 'error') {
          resolve(result)
          return
        }
        const stage = result?.status === 'error' ? result.stage : undefined
        const uncertain = mode === 'draft' && (!stage || ['buscar duplicados', 'salvar rascunho', 'confirmar rascunho'].includes(stage))
        const stopBatch = !stage || ['conectar', 'reservar acesso aos rascunhos', 'selecionar conta', 'validar entrada', 'preencher assunto'].includes(stage)
        const detail = result?.message || 'O PowerShell encerrou sem uma resposta válida.'
        reject(systemError('Falha no Outlook' + (stage ? ' (' + stage + ')' : '') + '. ' + detail,
          { uncertain, stopBatch, entryId: typeof result?.entryId === 'string' ? result.entryId : undefined }))
      })
      child.stdin.end(JSON.stringify(payload))
    })
  }
}
