import { readSheet } from 'read-excel-file/browser'
import { parseContacts, readContactSheet } from './contact-data.mjs'
import { createMessageTemplate } from './message.mjs'
import template from '../templates/email.html'

const { subject, renderMail } = createMessageTemplate(template)
export { renderMail }

const sample = [
  ['Empresa', 'Telefone', 'Plano', 'E-mail de teste'],
  ...Array.from({ length: 6 }, (_, index) => {
    const number = index + 1
    return [`Empresa de teste ${number}`, '(00) 00000-0000', 'Demonstração', `contato-${number}@exemplo.invalid`]
  }),
]
let rows = []
let filename = ''
let message = 'Selecione um arquivo Excel ou carregue os seis contatos de teste.'
let eventId = 0
const history = []

function record(type, description) {
  history.unshift({ id: ++eventId, time: new Date().toISOString(), type, message: description })
  if (history.length > 200) history.pop()
}

function state() {
  const errors = rows.filter((row) => row.issues.length).length
  return {
    rows,
    filename,
    message,
    connection: { status: 'web' },
    subject,
    counts: { processed: 0, pending: rows.length - errors, errors },
    history: history.slice(),
  }
}

function load(grid, name) {
  rows = parseContacts(grid)
  for (const row of rows) {
    row.status = row.issues.length ? 'invalid' : 'pending'
    if (row.issues.length) record('validation', `Linha ${row.line}: ${row.issues.join(' ')}`)
  }
  filename = name
  message = 'Contatos carregados nesta aba. Selecione uma empresa para revisar a prévia.'
  record('import', `${name}: ${rows.length} destinatário(s) carregado(s).`)
}

export async function request(path, options) {
  if (path === '/api/state') return state()
  if (path === '/api/sample') {
    load(sample, 'Amostra de demonstração')
    return state()
  }
  if (path.startsWith('/api/import?')) {
    const file = options?.body
    try {
      if (!file || !/\.xlsx$/i.test(file.name) || file.size > 4 * 1024 * 1024) {
        throw new Error('Selecione um arquivo .xlsx de até 4 MB.')
      }
      load(await readContactSheet(readSheet, file), file.name)
      return state()
    } catch (error) {
      record('error', error.message)
      throw error
    }
  }
  throw new Error('Abra o painel local no Windows para usar o Outlook.')
}
