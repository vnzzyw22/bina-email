const el = (id) => document.getElementById(id)
const web = document.documentElement.dataset.mode === 'web'
  ? await import('/browser-mode.js')
  : null
let access = ''
function acceptAccessLink() {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('access')
  if (!fromLink || !/^[A-Za-z0-9_-]{43}$/.test(fromLink)) return false
  sessionStorage.setItem('binatek-access', fromLink)
  history.replaceState(null, '', location.pathname + location.search)
  return true
}
if (!web) {
  acceptAccessLink()
  access = sessionStorage.getItem('binatek-access') || ''
  window.addEventListener('hashchange', () => {
    if (acceptAccessLink()) location.reload()
  })
}
const modeLabels = { test: 'Modo de testes', campaign: 'Campanha real', web: 'Prévia no navegador' }
const rowLabels = {
  pending: 'Pendente', processing: 'Em processamento', created: 'Rascunho criado',
  existing: 'Rascunho já existente', invalid: 'Inválido', failed: 'Falha', unconfirmed: 'Sem confirmação',
  blocked: 'Bloqueado', authorized: 'Reprocessamento autorizado',
}
const eventLabels = {
  import: 'Planilha', validation: 'Validação', outlook: 'Conexão', batch: 'Processamento',
  stop: 'Interrupção', 'draft-error': 'Falha', processed: 'Rascunho', attempt: 'Tentativa', error: 'Falha',
  created: 'Rascunho criado', existing: 'Rascunho já existente', failed: 'Falha', unconfirmed: 'Sem confirmação',
  pending: 'Pendente',
  'reprocess-authorized': 'Reprocessamento autorizado',
  'pilot-approved': 'Piloto aprovado',
}
const dateFormat = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Sao_Paulo',
})
let state
let selected
let busy = false
let lastHistory
let errorMessage = ''
let operationVersion = 0
let previewController
let previewLine
let shownConfirmation
let dismissedConfirmation
let pendingSheet
let pendingReprocess
let campaignPanel

const sheetLocked = () => busy || state?.running || state?.importing || state?.preparing ||
  state?.connection?.status === 'checking'

const set = (id, value) => {
  const item = el(id)
  if (item.textContent !== String(value)) item.textContent = value
}

async function request(path, options, asText = false) {
  if (web) return web.request(path, options)
  const response = await fetch(path, {
    ...options,
    headers: { ...options?.headers, Authorization: 'Bearer ' + access },
  })
  if (asText && response.ok) return response.text()
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error)
  return payload
}

function showSelection(refresh = false) {
  const row = state?.rows.find((item) => item.line === selected)
  const frame = el('preview')
  frame.hidden = el('details').hidden = !row
  el('preview-empty').hidden = Boolean(row)
  el('allow-reprocess').hidden = Boolean(web || !row?.canReprocess)
  el('allow-reprocess').disabled = sheetLocked()
  for (const button of el('contacts').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.line) === selected))
  }
  if (!row) {
    previewController?.abort()
    previewLine = undefined
    frame.removeAttribute('srcdoc')
    return
  }
  set('email', row.email || '—')
  set('subject', state.subject)
  set('contact-name', row.name || 'Nome em branco')
  const issue = [...row.issues, row.failure].filter(Boolean).join(' ')
  set('issue', issue)
  el('issue').hidden = !issue
  if (web) {
    const html = web.renderPreview(row)
    if (frame.srcdoc !== html) frame.srcdoc = html
    return
  }
  if (!refresh && previewLine === row.line) return
  previewLine = row.line
  previewController?.abort()
  frame.removeAttribute('srcdoc')
  const controller = new AbortController()
  previewController = controller
  void request(`/api/preview?line=${row.line}&sheetVersion=${state.sheetVersion}`, { signal: controller.signal }, true).then((html) => {
    if (!controller.signal.aborted) frame.srcdoc = html
  }).catch((error) => {
    if (!controller.signal.aborted) {
      const fallback = document.createElement('p')
      fallback.textContent = error.message || 'Não foi possível carregar a prévia.'
      frame.srcdoc = fallback.outerHTML
    }
  })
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
      const line = document.createElement('span')
      const name = document.createElement('strong')
      const email = document.createElement('span')
      const badge = document.createElement('span')
      line.className = 'line'
      line.textContent = row.line
      email.className = 'address'
      name.textContent = row.name || `Linha ${row.line} sem nome`
      email.textContent = row.email || 'E-mail em branco'
      button.append(line, name, email, badge)
      button.addEventListener('click', () => { selected = row.line; showSelection() })
      item.append(button)
      list.append(item)
    }
  }
  state.rows.forEach((row, index) => {
    const badge = list.children[index].querySelector('span:last-child')
    const duplicated = row.status === 'invalid' && isDuplicate(row)
    const label = duplicated ? 'Duplicado' : rowLabels[row.status]
    if (badge.textContent !== label) badge.textContent = label
    badge.className = `badge ${row.status}`
    list.children[index].firstChild.dataset.status = row.status
  })
}

const isDuplicate = (row) => row.issues.some((issue) => /duplicad/i.test(issue))
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// Presentation only: derives each step's visual state from the server state.
function renderSteps() {
  const rows = state.rows
  const totals = state.contactTotals
  const invalid = rows.filter((row) => row.status === 'invalid')
  const duplicates = invalid.filter(isDuplicate).length
  const row = rows.find((item) => item.line === selected)
  const batch = state.lastBatch
  const canStart = !el('start').disabled
  const steps = {
    sheet: rows.length ? 'done' : 'current',
    contacts: !rows.length ? 'todo' : invalid.length ? 'alert' : 'done',
    preview: rows.length ? 'ready' : 'todo',
    batch: state.confirmation || state.running ? 'done' : canStart ? 'current' : batch ? 'done' : 'todo',
    drafts: state.running ? 'running'
      : state.confirmation && state.confirmation.id !== dismissedConfirmation ? 'current'
        : batch ? (batch.failed || batch.unconfirmed ? 'alert' : 'done') : 'todo',
  }
  const current = Object.keys(steps).find((key) => ['current', 'running'].includes(steps[key]))
  for (const [key, value] of Object.entries(steps)) {
    const step = document.querySelector(`[data-step="${key}"]`)
    step.dataset.state = value
    if (key === current) step.setAttribute('aria-current', 'step')
    else step.removeAttribute('aria-current')
  }
  set('sheet-summary', rows.length ? plural(rows.length, 'contato identificado', 'contatos identificados') : '')
  set('contacts-summary', !rows.length ? 'Aparecem aqui depois da importação.'
    : `Importados: ${totals.total} · Já processados: ${totals.alreadyProcessed} · Disponíveis: ${totals.available} · Bloqueados: ${totals.blocked}`)
  const blockedNotice = []
  if (rows.some((item) => item.previouslyProcessed && ['created', 'existing', 'blocked'].includes(item.status))) {
    blockedNotice.push('Há contatos já processados que foram bloqueados para evitar duplicidade.')
  }
  if (duplicates) blockedNotice.push(plural(duplicates, 'linha duplicada na planilha.', 'linhas duplicadas na planilha.'))
  if (totals.total && totals.blocked === totals.total) {
    blockedNotice.push(rows.every((item) => item.canReprocess)
      ? 'Todos os contatos estão bloqueados pelo histórico. Selecione um contato para autorizar um novo processamento.'
      : 'Nenhum contato disponível para um novo rascunho. Confira os motivos de bloqueio na lista.')
  }
  if (totals.reconcilable) blockedNotice.push('Use Preparar lote para consultar as operações sem confirmação no Outlook.')
  set('contacts-blocked-notice', blockedNotice.join(' '))
  el('contacts-blocked-notice').hidden = !blockedNotice.length
  set('preview-summary', row ? `Exibindo ${row.name || 'contato sem nome'} (${row.email || 'sem e-mail'}).`
    : 'Selecione um contato na lista para conferir o e-mail.')
  document.documentElement.dataset.runMode = state.mode || 'web'
  document.documentElement.toggleAttribute('data-running', Boolean(state.running))
}

function renderConfirmation() {
  const plan = state.confirmation
  const visible = plan && plan.id !== dismissedConfirmation
  el('confirmation').hidden = !visible
  if (!visible) return
  if (shownConfirmation !== plan.id) {
    shownConfirmation = plan.id
    el('confirm-fallback').checked = false
    el('retry-unconfirmed').checked = false
    const entries = [
      ['Modo', modeLabels[plan.mode]], ['Campanha', plan.campaignId], ['Assunto', plan.subject],
      ['Conta de envio', plan.account.email], ['Modelo', plan.template], ['Pasta', plan.folder],
      ['Piloto', plan.pilot ? 'Sim: só 1 rascunho, para revisão antes dos demais' : 'Já aprovado'], ['Contatos na planilha', plan.total],
      ['Válidos', plan.valid], ['Inválidos', plan.invalid], ['Duplicados', plan.duplicates], ['Neste lote', plan.batchSize],
    ]
    el('confirmation-details').replaceChildren(...entries.flatMap(([label, value]) => {
      const term = document.createElement('dt')
      const detail = document.createElement('dd')
      term.textContent = label
      detail.textContent = value
      return [term, detail]
    }))
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    requestAnimationFrame(() => el('confirmation').scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }))
  }
  el('fallback-option').hidden = !plan.requiresFallbackConfirmation
  el('recovery-option').hidden = !plan.manualRecovery
  el('campaign-blocked').hidden = !state.blockedReason
  set('campaign-blocked', state.blockedReason)
  el('confirm-start').disabled = busy || state.running || Boolean(state.blockedReason) ||
    (plan.requiresFallbackConfirmation && !el('confirm-fallback').checked)
}

// The model is always an explicit choice for the next import; it is never guessed from the e-mail domains.
function renderTemplates() {
  const select = el('template')
  const slots = state.templates ?? []
  const signature = JSON.stringify(slots.map(({ id, status, error }) => [id, status, error]))
  if (select.dataset.signature !== signature) {
    select.dataset.signature = signature
    const ready = slots.filter((slot) => slot.status === 'ready')
    const options = ready.length > 1 ? [new Option('Selecione o modelo', '')] : []
    for (const slot of slots) {
      const option = new Option(slot.label, slot.id)
      if (slot.status !== 'ready') {
        let reason = 'indisponível'
        if (slot.status === 'missing') reason = `arquivo ${slot.file} ausente`
        if (slot.id === 'gmail' && slot.error?.includes('BINATEK_SIGNATURE')) reason = 'configure BINATEK_SIGNATURE'
        option.textContent = `${slot.label} (${reason})`
        option.title = slot.error ?? ''
        option.disabled = true
      }
      options.push(option)
    }
    select.replaceChildren(...options)
    // O modelo corporativo vem pré-selecionado por ser o prioritário nos testes; a troca continua livre.
    select.value = state.activeTemplate?.id ?? (ready.length === 1 ? ready[0].id
      : ready.find((slot) => slot.id === 'corporativo')?.id ?? '')
  }
  select.disabled = sheetLocked() || !slots.length
  select.closest('label').hidden = !slots.length
  set('active-template', state.activeTemplate ? `Modelo ativo: ${state.activeTemplate.label}` : 'Nenhum modelo vinculado')
}

function renderDecisions(pilot) {
  const rejected = state.rejectedImport
  el('rejected-import').hidden = !rejected
  if (rejected) {
    set('rejected-import-text', `“${rejected.name}” foi rejeitada: ${rejected.reason} A lista “${state.filename}” ` +
      'está bloqueada. Carregue outra planilha ou decida manter a lista anterior.')
  }
  el('keep-sheet').disabled = sheetLocked()
  el('pilot-option').hidden = Boolean(web) || pilot.status !== 'approved'
  if (pilot.status !== 'approved') el('pilot-size-option').hidden = true
  set('batch-note', pilot.status === 'needed'
    ? 'O primeiro lote desta campanha grava 1 rascunho piloto. Os demais só são liberados depois da sua revisão.'
    : pilot.status === 'awaiting' ? 'Revise o rascunho piloto antes de liberar os demais contatos.'
      : 'Use o piloto para gravar só os primeiros contatos pendentes.')
  const review = el('pilot-review')
  review.hidden = pilot.status !== 'awaiting'
  if (pilot.status === 'awaiting') {
    set('pilot-review-text', `Rascunho piloto salvo para ${pilot.email} na conta ${pilot.account}.`)
    if (review.dataset.eventId !== String(pilot.eventId)) {
      review.dataset.eventId = pilot.eventId
      el('pilot-reviewed').checked = false
    }
  }
  el('approve-pilot').disabled = sheetLocked() || !el('pilot-reviewed').checked
}

function render(next) {
  if (state?.history[0]?.id > next.history[0]?.id) return
  const reset = next.sheetVersion !== state?.sheetVersion
  state = next
  if (reset || !state.rows.some((row) => row.line === selected)) selected = state.rows[0]?.line
  set('filename', state.filename || 'Nenhuma planilha carregada')
  set('upload', state.filename ? 'Trocar planilha' : 'Carregar planilha')
  set('execution-mode', modeLabels[state.mode] || modeLabels.web)
  el('execution-mode').classList.toggle('campaign', state.mode === 'campaign')
  for (const [id, count] of Object.entries(state.counts)) set(id, count)
  set('message', errorMessage || state.message || (state.mode === 'campaign'
    ? 'Selecione o arquivo Excel da campanha.'
    : 'Selecione um arquivo Excel ou carregue os seis contatos de teste.'))
  el('message').classList.toggle('issue', Boolean(errorMessage))
  const connection = state.connection
  const labels = {
    ready: 'Outlook clássico conectado',
    checking: 'Verificando Outlook…',
    error: 'Falha na conexão com o Outlook',
    unknown: 'Outlook ainda não verificado',
    web: 'Outlook disponível no painel local',
  }
  set('outlook-status', connection.account?.message || labels[connection.status])
  el('outlook-status').dataset.status = connection.status
  el('outlook-status').title = connection.message ?? ''
  for (const id of ['check', 'upload', 'sample', 'confirm-sheet-replacement']) el(id).disabled = sheetLocked()
  el('sample').hidden = state.mode === 'campaign'
  el('pilot').disabled = sheetLocked()
  el('pilot-size').disabled = el('pilot').disabled
  const pilot = state.pilot ?? { status: 'approved' }
  el('start').disabled = sheetLocked() || Boolean(state.rejectedImport) || pilot.status === 'awaiting' ||
    !(state.contactTotals.available || state.contactTotals.reconcilable)
  renderTemplates()
  renderDecisions(pilot)
  el('stop').hidden = !state.running
  el('stop').disabled = busy || state.stopRequested
  el('confirm-reprocess').disabled = sheetLocked() || pendingReprocess?.sheetVersion !== state.sheetVersion
  renderConfirmation()
  renderContacts(reset)
  showSelection(reset)
  renderSteps()
  campaignPanel?.render()
  if (lastHistory === state.history[0]?.id) return
  lastHistory = state.history[0]?.id
  el('history-empty').hidden = state.history.length > 0
  el('history').replaceChildren(...state.history.map((item) => {
    const li = document.createElement('li')
    const time = document.createElement('time')
    const label = document.createElement('strong')
    const message = document.createElement('span')
    li.dataset.type = item.type
    time.dateTime = item.time
    time.textContent = dateFormat.format(new Date(item.time))
    label.textContent = eventLabels[item.type]
    message.className = 'event'
    message.append(...[['email', item.email], ['account', item.account], ['text', item.message]]
      .filter(([, value]) => value)
      .map(([kind, value]) => {
        const part = document.createElement('span')
        part.className = kind
        part.textContent = value
        return part
      }))
    li.append(time, label, message)
    return li
  }))
}

async function operate(path, body, json = false, sheetVersion) {
  if (busy) return
  busy = true
  operationVersion += 1
  errorMessage = ''
  if (state) render(state)
  try {
    const headers = { 'X-Binatek-Local': '1' }
    if (json) headers['Content-Type'] = 'application/json'
    if (sheetVersion !== undefined) headers['X-Binatek-Sheet-Version'] = String(sheetVersion)
    const next = await request(path, { method: 'POST', headers, body: json ? JSON.stringify(body) : body })
    if (path === '/api/outlook') {
      errorMessage = next.connection.message ?? ''
    }
    render(next)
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
  const version = operationVersion
  try {
    const next = await request('/api/state')
    if (!busy && version === operationVersion) render(next)
  } catch (error) {
    if (!busy && version === operationVersion) set('message', error.message)
  }
}

function selectSheet(path, file, name) {
  if (sheetLocked()) return
  const version = state?.sheetVersion ?? 0
  if (!state?.filename) {
    void operate(path, file, false, version)
    return
  }
  pendingSheet = { path, file, version }
  set('sheet-replacement-summary',
    `Substituir “${state.filename}” por “${name}”${el('template').value
      ? ` com o modelo ${el('template').selectedOptions[0].textContent}` : ''}? O histórico de operações será preservado.`)
  el('sheet-replacement').showModal()
}

const templateQuery = (separator) => el('template').value
  ? `${separator}template=${encodeURIComponent(el('template').value)}` : ''
function requireTemplate() {
  if (!state?.templates?.length || el('template').value) return true
  errorMessage = 'Selecione o modelo HTML correspondente à planilha antes de carregá-la.'
  render(state)
  el('template').focus()
  return false
}
el('upload').addEventListener('click', () => { if (requireTemplate()) el('file').click() })
el('file').addEventListener('change', () => {
  const file = el('file').files[0]
  if (file) selectSheet(`/api/import?name=${encodeURIComponent(file.name)}${templateQuery('&')}`, file, file.name)
  el('file').value = ''
})
el('sample').addEventListener('click', () => {
  if (requireTemplate()) selectSheet(`/api/sample${templateQuery('?')}`, undefined, 'Amostra fictícia')
})
el('keep-sheet').addEventListener('click', () => {
  if (sheetLocked() || !state.rejectedImport) return
  void operate('/api/keep-sheet', { sheetVersion: state.sheetVersion, confirmed: true }, true)
})
el('pilot-reviewed').addEventListener('change', () => render(state))
el('approve-pilot').addEventListener('click', () => {
  if (sheetLocked() || state.pilot?.status !== 'awaiting' || !el('pilot-reviewed').checked) return
  void operate('/api/pilot-approve', { eventId: state.pilot.eventId, confirmed: true }, true)
})
el('sheet-replacement').addEventListener('close', (event) => {
  if (!event.currentTarget.open) pendingSheet = undefined
})
el('cancel-sheet-replacement').addEventListener('click', () => el('sheet-replacement').close())
el('confirm-sheet-replacement').addEventListener('click', () => {
  if (sheetLocked() || !pendingSheet) return
  const { path, file, version } = pendingSheet
  el('sheet-replacement').close()
  void operate(path, file, false, version)
})
el('allow-reprocess').addEventListener('click', async () => {
  const row = state.rows.find(({ line }) => line === selected)
  if (sheetLocked() || !row?.canReprocess) return
  const { line } = row
  const { sheetVersion } = state
  const dialog = el('reprocess-dialog')
  try {
    const detail = await request(`/api/reprocess?line=${line}&sheetVersion=${sheetVersion}`)
    if (sheetLocked() || state.sheetVersion !== sheetVersion || selected !== line || dialog.open) return
    pendingReprocess = { line, sheetVersion, previousEventId: detail.previousEventId }
    set('reprocess-email', detail.email)
    el('reprocess-history').replaceChildren(...detail.history.map((event) => {
      const item = document.createElement('li')
      item.textContent = [
        dateFormat.format(new Date(event.time)), eventLabels[event.type], event.campaign_id && `Campanha ${event.campaign_id}`,
        event.entry_id && `Rascunho ${event.entry_id}`,
      ].filter(Boolean).join(' · ')
      return item
    }))
    el('confirm-reprocess').disabled = false
    dialog.showModal()
  } catch (error) {
    errorMessage = error.message
    render(state)
  }
})
el('reprocess-dialog').addEventListener('close', (event) => {
  if (!event.currentTarget.open) pendingReprocess = undefined
})
el('cancel-reprocess').addEventListener('click', () => el('reprocess-dialog').close())
el('confirm-reprocess').addEventListener('click', () => {
  if (sheetLocked() || !pendingReprocess || pendingReprocess.sheetVersion !== state.sheetVersion) return
  const payload = { ...pendingReprocess, confirmed: true }
  el('reprocess-dialog').close()
  void operate('/api/reprocess', payload, true)
})
el('pilot').addEventListener('change', () => { el('pilot-size-option').hidden = !el('pilot').checked })
if (!web) el('start').addEventListener('click', () => {
  const limit = el('pilot').checked ? el('pilot-size').valueAsNumber : undefined
  if (el('pilot').checked && (!Number.isInteger(limit) || limit < 1 || limit > 10000)) {
    el('pilot-size').reportValidity()
    return
  }
  void operate('/api/prepare', { limit }, true)
})
el('confirm-fallback').addEventListener('change', renderConfirmation)
el('cancel-confirmation').addEventListener('click', () => {
  dismissedConfirmation = state.confirmation?.id
  renderConfirmation()
  renderSteps()
})
el('confirm-start').addEventListener('click', () => operate('/api/start', {
  id: state.confirmation?.id,
  confirmed: true,
  confirmFallback: el('confirm-fallback').checked,
  retryUnconfirmed: el('retry-unconfirmed').checked,
}, true))
el('stop').addEventListener('click', () => operate('/api/stop'))
if (!web) el('check').addEventListener('click', () => operate('/api/outlook'))
if (web) {
  set('intro-description', 'Importe os contatos, revise a prévia e acompanhe os rascunhos criados no Outlook do notebook conectado.')
  set('start', 'Conferir lote no notebook')
  el('pilot-option').hidden = true
  const { mountCampaignPanel } = await import('/campaign-panel.js')
  campaignPanel = mountCampaignPanel({ el, getSheet: () => state, isSheetBusy: sheetLocked, dateFormat })
}
await refresh()
if (!web) setInterval(refresh, 1200)
