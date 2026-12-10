import { validEmail, validName } from './contact-data.mjs'

export const maxContacts = 500
export const maxBody = 1024 * 1024
export const heartbeatMs = 30_000
export const leaseMs = 60_000
export const retentionMs = 72 * 60 * 60_000
export const slots = new Set(['padrao', 'gmail', 'corporativo'])
export const taskStates = new Set(['pending', 'processing', 'created', 'existing', 'previous', 'blocked', 'failed', 'unconfirmed'])
export const finalStates = new Set(['completed', 'completed_with_errors', 'cancelled', 'expired'])
export const isUuid = (value) => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
export const isHash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const isCredential = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
export const isCode = (value) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
export const problem = (status, message) => Object.assign(new Error(message), { status })
export function check(condition, message = 'Solicitação inválida.', status = 400) {
  if (!condition) throw problem(status, message)
}

export function campaignContacts(input, mode) {
  check(Array.isArray(input) && input.length > 0 && input.length <= maxContacts,
    'O lote deve conter de 1 a ' + maxContacts + ' contatos válidos.')
  const lines = new Set()
  const emails = new Set()
  return input.map((row) => {
    check(row && typeof row === 'object')
    const { line, name, email } = row
    check(Number.isInteger(line) && line >= 2 && line <= 10_000 && !lines.has(line), 'Linha inválida ou repetida no lote.')
    check(typeof name === 'string' && name.length <= 500 && validName(name) &&
      typeof email === 'string' && email === email.toLowerCase() && validEmail(email) && !emails.has(email) &&
      (mode === 'test' ? email.endsWith('.invalid') : !email.endsWith('.invalid')), 'Há destinatários inválidos ou impedidos para este modo.')
    lines.add(line)
    emails.add(email)
    return { line, name, email }
  }).sort((a, b) => a.line - b.line)
}

export function parseConnection(input) {
  if (input?.status === 'ready') {
    const { account, folder, identity, mode, templates } = input
    check(typeof account === 'string' && validEmail(account) && typeof folder === 'string' &&
      folder.length > 0 && folder.length <= 250 && !/[\p{Cc}\p{Cf}]/u.test(folder) && isHash(identity) &&
      ['test', 'campaign'].includes(mode) && templates && typeof templates === 'object' && !Array.isArray(templates) &&
      Object.entries(templates).every(([slot, hash]) => slots.has(slot) && isHash(hash)))
    return { status: 'ready', account, folder, identity, mode, templates }
  }
  check(['checking', 'account', 'outlook'].includes(input?.status))
  return { status: input.status }
}
