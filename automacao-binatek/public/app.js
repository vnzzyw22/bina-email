const el = (id) => document.getElementById(id)
const web = document.documentElement.dataset.mode === 'web'
  ? await import('/browser-mode.js')
  : null
const openLocalPanel = () => window.open('http://127.0.0.1:3030/', '_blank', 'noopener')
const rowLabels = {
  pending: 'Pendente', processing: 'Em andamento', processed: 'Processado',
  invalid: 'Com erro', error: 'Com erro',
}
const eventLabels = {
  import: 'Planilha', validation: 'Validação', outlook: 'Conexão', batch: 'Processamento',
  stop: 'Interrupção', 'draft-error': 'Falha', processed: 'Rascunho', attempt: 'Tentativa', error: 'Falha',
}
const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Sao_Paulo',
})
let state
let selected
let busy = false
let lastHistory
let errorMessage = ''

const set = (id, value) => {
  const item = el(id)
  if (item.textContent !== String(value)) item.textContent = value
}

async function request(path, options) {
  if (web) return web.request(path, options)
  const response = await fetch(path, options)
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error)
  return payload
}

function showSelection(refresh = false) {
  const row = state?.rows.find((item) => item.line === selected)
  const frame = el('preview')
  frame.hidden = el('details').hidden = !row
  el('preview-empty').hidden = Boolean(row)
  for (const button of el('contacts').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.line) === selected))
  }
  if (!row) {
    frame.removeAttribute(web ? 'srcdoc' : 'src')
    return
  }
  set('company', row.company || 'Empresa em branco')
  set('email', row.email || '—')
  set('subject', state.subject)
  set('phone', row.phone || '—')
  set('plan', row.plan || '—')
  const issue = [...row.issues, row.failure].filter(Boolean).join(' ')
  set('issue', issue)
  el('issue').hidden = !issue
  if (web) {
    const html = web.renderMail(row)
    if (frame.srcdoc !== html) frame.srcdoc = html
    return
  }
  const src = `/api/preview?line=${row.line}`
  if (refresh || frame.getAttribute('src') !== src) frame.setAttribute('src', src)
}

function renderContacts(reset) {
  const list = el('contacts')
  if (reset || list.children.length !== state.rows.length) {
    list.replaceChildren()
    for (const row of state.rows) {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.line = row.line
      const company = document.createElement('strong')
      const email = document.createElement('span')
      const badge = document.createElement('span')
      email.className = 'address'
      company.textContent = row.company || `Linha ${row.line} sem empresa`
      email.textContent = row.email || 'E-mail em branco'
      button.append(company, email, badge)
      button.addEventListener('click', () => { selected = row.line; showSelection() })
      item.append(button)
      list.append(item)
    }
  }
  state.rows.forEach((row, index) => {
    const badge = list.children[index].querySelector('span:last-child')
    const label = rowLabels[row.status]
    if (badge.textContent !== label) badge.textContent = label
    badge.className = `badge ${row.status}`
  })
}

function render(next, reset = false) {
  if (state?.history[0]?.id > next.history[0]?.id) return
  const importId = next.history.find((item) => item.type === 'import')?.id
  const previousImport = state?.history.find((item) => item.type === 'import')?.id
  reset ||= next.filename !== state?.filename || (importId && importId !== previousImport)
  state = next
  if (reset || !state.rows.some((row) => row.line === selected)) selected = state.rows[0]?.line
  set('filename', state.filename || 'Nenhuma planilha carregada')
  for (const [id, count] of Object.entries(state.counts)) set(id, count)
  set('message', errorMessage || state.message || 'Selecione um arquivo Excel ou carregue os seis contatos de teste.')
  el('message').classList.toggle('issue', Boolean(errorMessage))
  const connection = state.connection
  const labels = {
    ready: 'Outlook clássico conectado',
    checking: 'Verificando Outlook…',
    error: 'Falha na conexão com o Outlook',
    unknown: 'Outlook ainda não verificado',
    web: 'Outlook disponível no painel local',
  }
  set('outlook-status', labels[connection.status])
  el('outlook-status').dataset.status = connection.status
  el('outlook-status').title = connection.message ?? ''
  el('check').disabled = busy || state.running || connection.status === 'checking'
  for (const id of ['upload', 'sample']) el(id).disabled = busy || state.running
  el('start').disabled = busy || state.running || !state.rows.some((row) => ['pending', 'error'].includes(row.status))
  el('stop').hidden = !state.running
  el('stop').disabled = busy || state.stopRequested
  renderContacts(reset)
  showSelection(reset)
  if (lastHistory === state.history[0]?.id) return
  lastHistory = state.history[0]?.id
  el('history-empty').hidden = state.history.length > 0
  el('history').replaceChildren(...state.history.map((item) => {
    const li = document.createElement('li')
    const time = document.createElement('time')
    const label = document.createElement('strong')
    const message = document.createElement('span')
    time.dateTime = item.time
    time.textContent = dateFormat.format(new Date(item.time))
    label.textContent = eventLabels[item.type]
    message.textContent = item.message
    li.append(time, label, message)
    return li
  }))
}

async function operate(path, body, isImport = false) {
  if (busy) return
  busy = true
  errorMessage = ''
  if (state) render(state)
  try {
    const next = await request(path, { method: 'POST', headers: { 'X-Binatek-Local': '1' }, body })
    if (path === '/api/outlook') {
      errorMessage = next.connection.message ?? ''
    }
    render(next, isImport)
  } catch (error) {
    errorMessage = error.message
    set('message', errorMessage)
    el('message').classList.add('issue')
  } finally {
    busy = false
    if (state) render(state)
  }
}

async function refresh() {
  if (busy) return
  try {
    const next = await request('/api/state')
    if (!busy) render(next)
  } catch {
    if (!busy) set('message', web ? 'Não foi possível carregar o painel.' : 'A aplicação local está indisponível. Confira o terminal.')
  }
}

el('upload').addEventListener('click', () => el('file').click())
el('file').addEventListener('change', () => {
  const file = el('file').files[0]
  if (file) void operate(`/api/import?name=${encodeURIComponent(file.name)}`, file, true)
  el('file').value = ''
})
el('sample').addEventListener('click', () => operate('/api/sample', undefined, true))
el('start').addEventListener('click', web ? openLocalPanel : () => operate('/api/start'))
el('stop').addEventListener('click', () => operate('/api/stop'))
el('check').addEventListener('click', web ? openLocalPanel : () => operate('/api/outlook'))
if (web) {
  set('intro-description', 'Carregue os contatos e revise a prévia. Para salvar rascunhos, abra o painel local no Windows e carregue a planilha nele.')
  set('check', 'Abrir painel local')
  set('start', 'Criar rascunhos no Windows')
}
await refresh()
if (!web) setInterval(refresh, 1200)
