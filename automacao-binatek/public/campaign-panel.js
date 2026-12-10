const final = new Set(['completed', 'completed_with_errors', 'cancelled', 'expired'])
const states = {
  reviewing: 'Conferindo contatos com o histórico do notebook', ready: 'Contatos conferidos. Pronto para criar o piloto',
  queued: 'Aguardando o notebook', running: 'Processando no Outlook', awaiting: 'Aguardando revisão do piloto',
  paused: 'Campanha pausada', completed: 'Processamento concluído', completed_with_errors: 'Concluída com falhas',
  cancelled: 'Campanha encerrada', expired: 'Dados da campanha expirados',
}
const results = {
  pending: 'Pendente', processing: 'Em processamento', created: 'Rascunho criado', existing: 'Rascunho localizado após reconciliação',
  previous: 'Já processado em outra campanha', blocked: 'Bloqueado pelo histórico local', failed: 'Falha no Outlook',
  unconfirmed: 'Sem confirmação. Confira Rascunhos antes de retomar.',
}
const reasons = {
  outlook: 'Confira o Outlook clássico e o acesso à pasta Rascunhos.',
  account: 'A conta comercial ou a pasta mudou no notebook.',
  template: 'O modelo no notebook e a prévia são diferentes.',
  uncertain: 'Confira o rascunho sem confirmação antes de retomar. O agente buscará a chave existente no Outlook.',
  batch: 'O Outlook interrompeu o lote. Confira as linhas e retome após corrigir a causa.',
  history: 'Confira o histórico local e mantenha o diretório de dados original para retomar.',
}
const number = new Intl.NumberFormat('pt-BR')

export function mountCampaignPanel({ el, getSheet, isSheetBusy, dateFormat }) {
  let data = { agents: [], list: [] }
  let agentId
  let jobId
  let revision = 0
  let loading = false
  let acting = false
  let available = false
  let actionError = ''
  let networkError = ''
  let codeExpires = 0
  let draft
  let submitted
  let reviewedId
  let resultsKey
  const set = (id, value) => { if (el(id).textContent !== String(value)) el(id).textContent = value }
  const agent = () => data.agents.find((item) => item.id === agentId) ?? data.agents[0]
  const job = () => data.job
  const ready = () => available && agent()?.connected && agent().connection.status === 'ready'

  async function call(body, query = '') {
    const response = await fetch('/api/campaign' + query, {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error || 'Não foi possível consultar a fila de campanhas.')
    return payload
  }

  function options(id, values, value) {
    const select = el(id)
    const key = JSON.stringify(values)
    if (key !== select.dataset.options) {
      select.replaceChildren(...values.map(([id, label]) => new Option(label, id)))
      select.dataset.options = key
    }
    select.value = value
  }

  function setError(value) {
    actionError = value
    render()
  }

  function render() {
    const device = agent()
    const current = job()
    const sheet = getSheet()
    const rows = sheet?.rows ?? []
    const duplicates = rows.filter((row) => row.duplicate).length
    const invalid = rows.filter((row) => !row.duplicate && row.issues.length).length
    const valid = rows.length - invalid - duplicates
    const model = sheet?.activeTemplate
    const templateMatch = device?.connection.templates?.[model?.id] === model?.fingerprint
    const matchingMode = device?.connection.mode === 'test'
      ? rows.every((row) => row.issues.length || row.email.endsWith('.invalid'))
      : rows.every((row) => row.issues.length || !row.email.endsWith('.invalid'))
    const occupied = data.list.some((item) => !final.has(item.state))
    options('agent-device', device ? data.agents.map((item) => [item.id, item.label]) : [['', 'Nenhum notebook pareado']], device?.id ?? '')
    options('campaign-select', data.list.length ? data.list.map((item) => [item.id,
      dateFormat.format(Number(item.created_at)) + ' · ' + states[item.state]]) : [['', 'Nenhuma campanha']],
    current?.id ?? data.list[0]?.id ?? '')
    const health = !available ? 'Fila indisponível' : !device ? 'Aguardando pareamento'
      : !device.connected ? 'Agente desconectado'
      : { checking: 'Verificando Outlook', account: 'Conta comercial ou pasta não confirmada',
          outlook: 'Outlook clássico ou pasta indisponível', ready: 'Outlook clássico conectado' }[device.connection.status]
    set('agent-connection', health)
    set('outlook-status', health)
    el('outlook-status').dataset.status = ready() ? 'ready' : 'unknown'
    set('agent-seen', device?.lastSeen ? dateFormat.format(device.lastSeen) : '—')
    set('agent-account', device?.connection.account ?? '—')
    set('agent-folder', device?.connection.folder ?? '—')
    set('execution-mode', device?.connection.mode === 'campaign' ? 'Campanha real' : device?.connection.mode === 'test'
      ? 'Agente em teste' : 'Painel web')
    el('execution-mode').classList.toggle('campaign', device?.connection.mode === 'campaign')
    el('agent-revoke').hidden = !device
    el('agent-revoke').disabled = acting || !available
    el('agent-pair').disabled = acting || !available
    el('check').disabled = acting || !available
    set('agent-error', networkError || actionError)
    el('agent-error').hidden = !(networkError || actionError)
    if (codeExpires && Date.now() >= codeExpires) {
      codeExpires = 0
      set('agent-code', '')
      el('agent-code-area').hidden = true
    }
    if (rows.length) set('contacts-summary', `Importados: ${rows.length} · Válidos: ${valid} · Inválidos: ${invalid} · Duplicados: ${duplicates}`)
    const canStart = ready() && templateMatch && matchingMode && !occupied && valid > 0 && valid <= 500 && !isSheetBusy()
    el('start').disabled = acting || !canStart
    set('batch-note', occupied ? 'Já existe uma campanha ativa neste painel.'
      : !ready() ? 'Conecte o notebook e verifique a conta e a pasta Rascunhos.'
      : valid > 500 ? 'Divida a lista em lotes de até 500 contatos válidos.'
      : model && !templateMatch ? 'A prévia e o modelo instalado no notebook precisam ter a mesma versão.'
      : rows.length && !matchingMode ? 'Os endereços da planilha precisam corresponder ao modo configurado no agente.'
      : 'Confira o lote no notebook para identificar contatos já processados.')
    set('campaign-status', current?.pausePending ? 'Pausa solicitada. A operação em curso pode terminar.'
      : current ? states[current.state] + (current.error ? '. ' + reasons[current.error] : '.') : 'Nenhuma campanha criada.')
    const tasks = current?.tasks ?? []
    const count = (status) => tasks.filter((task) => task.state === status).length
    const created = count('created')
    const existing = count('existing')
    const previous = count('previous')
    const errors = count('failed') + count('blocked') + count('unconfirmed')
    const pending = count('pending') + count('processing')
    const percent = tasks.length ? Math.round(100 * (tasks.length - pending) / tasks.length) : 0
    el('campaign-progress').value = percent
    set('campaign-percent', number.format(percent) + '%')
    set('campaign-totals', current ? `Criados: ${created} · Reconciliados: ${existing} · Já processados: ${previous} · Pendentes: ${pending} · Com erro: ${errors}` : '')
    if (current) {
      set('processed', created + existing + previous)
      set('pending', pending)
      set('errors', errors + current.stats.invalid + current.stats.duplicates)
    }
    if (reviewedId !== current?.id || current?.state !== 'awaiting') {
      el('campaign-reviewed').checked = false
      reviewedId = current?.id
    }
    el('campaign-pilot').hidden = current?.state !== 'awaiting'
    const notebook = data.agents.find((item) => item.id === current?.agent)
    const connected = available && notebook?.connected && notebook.connection.status === 'ready'
    el('campaign-launch').hidden = current?.state !== 'ready'
    el('campaign-launch').disabled = acting || !connected
    el('campaign-approve').disabled = acting || !connected || !el('campaign-reviewed').checked
    el('campaign-pause').hidden = !['reviewing', 'queued', 'running'].includes(current?.state)
    el('campaign-pause').disabled = acting || !available
    el('campaign-resume').hidden = current?.state !== 'paused'
    el('campaign-resume').disabled = acting || !connected || Boolean(current?.pausePending)
    el('campaign-cancel').hidden = !['paused', 'ready', 'awaiting'].includes(current?.state)
    el('campaign-cancel').disabled = acting || !available || Boolean(current?.pausePending)
    el('campaign-results').hidden = !tasks.length
    const signature = JSON.stringify(tasks)
    if (resultsKey !== signature) {
      resultsKey = signature
      el('campaign-rows').replaceChildren(...tasks.map((task) => {
        const tr = document.createElement('tr')
        for (const value of [task.line, results[task.state], task.attempts]) tr.insertCell().textContent = value
        return tr
      }))
    }
  }

  async function refresh() {
    if (loading || acting) return
    loading = true
    const version = revision
    try {
      const next = await call(undefined, jobId ? '?id=' + encodeURIComponent(jobId) : '')
      if (revision !== version) return
      available = true
      networkError = ''
      data = next
    } catch (error) {
      if (version === revision) {
        available = false
        networkError = error.message
      }
    } finally {
      loading = false
      render()
    }
  }

  async function action(payload, onSuccess) {
    if (acting) return
    acting = true
    revision += 1
    setError('')
    try {
      const result = await call(payload)
      onSuccess?.(result)
    } catch (error) { setError(error.message) }
    finally {
      acting = false
      render()
      void refresh()
    }
  }

  el('agent-panel').hidden = el('campaign-panel').hidden = false
  el('agent-device').addEventListener('change', () => { agentId = el('agent-device').value; render() })
  el('campaign-select').addEventListener('change', () => { jobId = el('campaign-select').value; revision += 1; void refresh() })
  el('check').addEventListener('click', () => agent() ? action({ action: 'refresh', id: agent().id }) : refresh())
  el('agent-pair').addEventListener('click', () => action({ action: 'pair' }, ({ code, expiresAt }) => {
    set('agent-code', code)
    codeExpires = expiresAt
    el('agent-code-area').hidden = false
    // O instalador leva o código embutido; se o download falhar, o código exibido continua valendo.
    import('/installer.js').then(({ downloadInstaller }) => downloadInstaller({ code, origin: location.origin }))
      .catch(() => setError('Não foi possível baixar o instalador. Tente de novo ou use o código exibido.'))
  }))
  el('agent-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(el('agent-code').textContent) } catch { setError('Selecione e copie o código exibido.') }
  })
  // Confirmação no visual do site, no lugar do window.confirm do navegador. Resolve true só no botão de ação.
  function ask({ title, text, ok, danger = false }) {
    const dialog = el('ask-dialog')
    set('ask-title', title)
    set('ask-text', text)
    set('ask-ok', ok)
    el('ask-ok').className = danger ? 'danger' : 'primary'
    return new Promise((resolve) => {
      const finish = (value) => {
        el('ask-ok').removeEventListener('click', yes)
        el('ask-cancel').removeEventListener('click', no)
        dialog.removeEventListener('close', no)
        if (dialog.open) dialog.close()
        resolve(value)
      }
      const yes = () => finish(true)
      const no = () => finish(false)
      el('ask-ok').addEventListener('click', yes)
      el('ask-cancel').addEventListener('click', no)
      dialog.addEventListener('close', no) // Esc fecha como "Voltar"
      dialog.showModal()
    })
  }

  el('agent-revoke').addEventListener('click', async () => {
    const device = agent()
    if (device && await ask({ title: 'Revogar notebook', danger: true, ok: 'Revogar notebook',
      text: `${device.label} perde o acesso ao site e a campanha ativa dele é encerrada. Os rascunhos já criados continuam no Outlook.` })) {
      action({ action: 'revoke', id: device.id })
    }
  })
  el('start').addEventListener('click', () => {
    if (el('start').disabled) return
    const sheet = getSheet()
    const device = agent()
    const contacts = sheet.rows.filter((row) => !row.issues.length).map(({ line, name, email }) => ({ line, name, email }))
    const duplicates = sheet.rows.filter((row) => row.duplicate).length
    const stats = { duplicates, invalid: sheet.rows.length - contacts.length - duplicates }
    const { account, folder, identity, mode } = device.connection
    const { id: template, fingerprint } = sheet.activeTemplate
    const key = [sheet.sheetVersion, device.id, identity, fingerprint].join(':')
    if (submitted?.key !== key) submitted = { key, id: crypto.randomUUID() }
    draft = { action: 'start', id: submitted.id, agent: device.id, template, fingerprint, mode, identity, contacts, stats, confirmed: true }
    set('campaign-confirm-summary', `${contacts.length} contatos válidos. Conta ${account}. Pasta ${folder}. O notebook vai conferir o histórico antes de criar qualquer rascunho.`)
    el('campaign-confirm').showModal()
  })
  el('campaign-back').addEventListener('click', () => el('campaign-confirm').close())
  el('campaign-create').addEventListener('click', () => {
    if (acting || !draft) return
    el('campaign-confirm').close()
    void action(draft, ({ id }) => { jobId = id; el('campaign-panel').scrollIntoView({ block: 'nearest' }) })
  })
  el('campaign-reviewed').addEventListener('change', render)
  for (const actionName of ['launch', 'approve', 'pause', 'resume', 'cancel']) {
    el('campaign-' + actionName).addEventListener('click', async () => {
      if (!job() || el('campaign-' + actionName).disabled) return
      if (actionName === 'cancel' && !(await ask({ title: 'Encerrar campanha', danger: true, ok: 'Encerrar campanha',
        text: 'Os contatos pendentes não serão processados. Os rascunhos já criados continuam na pasta Rascunhos do Outlook.' }))) return
      if (actionName === 'launch') {
        const { connection } = data.agents.find((item) => item.id === job().agent)
        if (!(await ask({ title: 'Criar rascunho piloto', ok: 'Criar piloto',
          text: `Um único rascunho será criado na conta ${connection.account}, pasta ${connection.folder}. Depois confira no Outlook antes de liberar os demais.` }))) return
      }
      void action({ action: actionName, id: job().id, confirmed: actionName === 'launch' || el('campaign-reviewed').checked })
    })
  }
  render()
  void refresh()
  setInterval(refresh, 2500)
  return { render }
}
