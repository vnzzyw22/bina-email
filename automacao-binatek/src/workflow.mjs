import { randomUUID } from 'node:crypto'
import { draftKey, importContacts, legacyDraftKey, reprocessDraftKey } from './contacts.mjs'
import { parseContacts, sampleContacts, validName } from './contact-data.mjs'
import { campaignContacts } from './campaign-protocol.mjs'
import { hasUnresolvedPlaceholders } from './message.mjs'

const eligible = new Set(['pending', 'failed', 'authorized'])
const completed = new Set(['created', 'existing', 'processed'])
const uncertain = new Set(['attempt', 'unconfirmed', 'draft-error'])
const accountFields = ['email', 'profile', 'storeId', 'folderId']
const validAccount = (account) => accountFields.every((field) => typeof account?.[field] === 'string' && account[field])
const sameAccount = (a, b) => validAccount(a) && validAccount(b) && accountFields.every((field) => a[field] === b[field])
const canRetryUnconfirmed = (row) => !row.previouslyProcessed && !row.reprocessBlocked && !row.reprocessAttempt
const tell = (message, status = 400) => Object.assign(new Error(message), { status })

// Accepts one template (legacy callers and tests) or the slot list produced by loadTemplates().
function normalizeSlots(templates) {
  if (templates?.renderMail) return [{ id: 'padrao', label: 'Modelo atual', file: 'email.html', status: 'ready', template: templates }]
  return templates
}

export function createWorkflow(history, outlook, config, templates) {
  const { mode } = config
  const baseCampaignId = config.campaignId
  // Production always requires the single-contact pilot. Only internal tests unrelated to it may disable it.
  const pilotRequired = config.pilotRequired !== false
  const slots = normalizeSlots(templates)
  const readySlots = slots.filter((slot) => slot.status === 'ready')
  // Each slot is its own campaign so recipients and models never mix; the default slot keeps the original ID.
  const campaignFor = (slot) => slot.id === 'padrao' ? baseCampaignId : baseCampaignId + '--' + slot.id
  let active
  let campaignId = baseCampaignId
  let subject
  let renderMail
  let expectations
  let campaignReady = false
  let fingerprint
  function activate(slot) {
    active = slot
    campaignId = slot ? campaignFor(slot) : baseCampaignId
    ;({ subject, renderMail, expectations, fingerprint } = slot?.template ?? {})
    campaignReady = Boolean(slot?.template?.campaignReady)
  }
  if (readySlots.length === 1) activate(readySlots[0])
  const includeLegacy = () => mode === 'test' && campaignId === 'binatek-teste'
  const blockedReason = () => !active
    ? 'Selecione o modelo HTML e importe a planilha correspondente.'
    : !campaignReady ? 'Instale um modelo HTML válido com [NOME] como único marcador antes de criar rascunhos.' : ''
  const record = (type, message, details) => history.add(type, message, { mode, campaignId, ...details })
  let rejected
  let rows = []
  let filename = ''
  let sheetVersion = 0
  let importing = false
  let running = false
  let stopRequested = false
  let message = ''
  let connection = { status: 'unknown' }
  let preparing = false
  let checkingOutlook = false
  let prepared
  let lastBatch

  function assertIdle() {
    if (running || importing || preparing || checkingOutlook) throw tell('Aguarde a operação em andamento.', 409)
  }

  async function checkOutlook() {
    checkingOutlook = true
    connection = { status: 'checking' }
    try {
      const result = await outlook('probe')
      if (result.status !== 'ready' || !validAccount(result.account) ||
          typeof result.account.isFallback !== 'boolean' || typeof result.account.message !== 'string') {
        throw new Error('O Outlook não confirmou a conta e o acesso à pasta Rascunhos.')
      }
      connection = result
      record('outlook', result.account.message, { account: result.account })
      return result
    } catch (error) {
      connection = { status: 'error', message: error.message }
      record('error', error.message)
      throw tell(error.message, 503)
    } finally {
      checkingOutlook = false
    }
  }

  async function probe() {
    assertIdle()
    prepared = undefined
    await checkOutlook()
  }

  function confirmSheetVersion(expectedVersion) {
    if (expectedVersion !== String(sheetVersion)) {
      throw tell('Confira a planilha atualmente carregada e confirme a troca novamente.', 409)
    }
  }

  function chooseSlot(slotId) {
    if (slotId === undefined || slotId === null || slotId === '') {
      if (readySlots.length === 1) return readySlots[0]
      throw tell('Selecione explicitamente o modelo HTML correspondente a esta planilha.')
    }
    const slot = slots.find((item) => item.id === slotId)
    if (!slot) throw tell('Modelo HTML desconhecido.')
    if (slot.status !== 'ready') throw tell('O modelo ' + slot.label + ' não está disponível. ' + (slot.error ?? ''), 409)
    return slot
  }

  async function loadRows(read, name, expectedVersion = '0', slotId) {
    assertIdle()
    confirmSheetVersion(expectedVersion)
    const slot = chooseSlot(slotId)
    const previous = active
    importing = true
    prepared = undefined
    try {
      const imported = await read()
      activate(slot)
      history.transaction(() => {
        for (const row of imported) initializeRow(row)
        record('import', name + ': ' + imported.length + ' contato(s) carregado(s) com o modelo ' + slot.label + '.')
      })
      rows = imported
      filename = name
      sheetVersion += 1
      lastBatch = undefined
      rejected = undefined
      message = 'Planilha carregada com o modelo ' + slot.label + '.'
    } catch (error) {
      activate(previous)
      // A rejected file must not leave the previous list silently ready for a batch.
      if (filename) rejected = { name, reason: error.message }
      const detail = filename
        ? error.message + ' A lista anterior continua visível, mas bloqueada até você decidir mantê-la ou carregar outra planilha.'
        : error.message
      throw tell(detail, error.status)
    } finally {
      importing = false
    }
  }

  function keepSheet({ sheetVersion: version, confirmed } = {}) {
    assertIdle()
    confirmSheetVersion(String(version))
    if (!rejected) throw tell('Não há importação rejeitada aguardando decisão.', 409)
    if (confirmed !== true) throw tell('Confirme explicitamente o retorno à lista anterior.', 409)
    record('import', 'Lista anterior mantida após a rejeição de ' + rejected.name + ': ' + filename + '.')
    rejected = undefined
    message = 'Lista anterior mantida: ' + filename + '. Revise-a antes de preparar um lote.'
  }

  function pilotState() {
    if (!pilotRequired) return { required: false, status: 'approved' }
    if (!active) return { required: true, status: 'needed' }
    const approved = history.campaignLatest(mode, campaignId, ['pilot-approved'])
    if (approved) return { required: true, status: 'approved', email: approved.email }
    const draft = history.campaignLatest(mode, campaignId, ['created', 'existing'])
    if (draft) {
      return { required: true, status: 'awaiting', eventId: draft.id, email: draft.email, entryId: draft.entry_id, account: draft.account }
    }
    return { required: true, status: 'needed' }
  }

  function approvePilot({ eventId, confirmed } = {}) {
    assertIdle()
    if (confirmed !== true) throw tell('Confirme que revisou o rascunho piloto no Outlook.', 409)
    const pilot = pilotState()
    if (pilot.status !== 'awaiting' || pilot.eventId !== eventId) {
      throw tell('O piloto mudou desde a última atualização. Revise-o novamente antes de aprovar.', 409)
    }
    record('pilot-approved', 'Rascunho piloto revisado e aprovado. Os demais contatos foram liberados.',
      { row: { email: pilot.email }, account: { email: pilot.account }, entryId: pilot.entryId })
    prepared = undefined
    message = 'Piloto aprovado. Prepare o lote para os demais contatos.'
  }

  function contactHistory(row) {
    const key = draftKey(mode, campaignId, row.email)
    const legacyKey = mode === 'test' ? legacyDraftKey(row.email) : undefined
    const events = history.contactEvents(row.email, mode, key, legacyKey)
    const latest = new Map()
    const authorizationKeys = new Set()
    for (const event of events) {
      if (!latest.has(event.draft_key)) latest.set(event.draft_key, event)
      if (event.type === 'reprocess-authorized') authorizationKeys.add(event.draft_key)
    }
    const operations = [...latest.values()]
    const belongsHere = (event) => event.draft_key === key ||
      (event.mode === mode && event.campaign_id === campaignId) ||
      (includeLegacy() && event.mode === null && event.draft_key === legacyKey)
    const pendingRecovery = operations.filter((event) => uncertain.has(event.type))
    const pendingApproval = operations.find((event) => authorizationKeys.has(event.draft_key) &&
      ['reprocess-authorized', 'failed'].includes(event.type))
    return {
      key, legacyKey, events, operations, belongsHere, pendingRecovery, pendingApproval,
      previous: events.find((event) => completed.has(event.type)),
    }
  }

  function initializeRow(row) {
    row.status = row.issues.length ? 'invalid' : 'pending'
    if (row.issues.length) {
      record('validation', 'Linha ' + row.line + '. ' + row.issues.join(' '), { row })
      return
    }
    const { key, legacyKey, events, operations, belongsHere, pendingRecovery, pendingApproval, previous } = contactHistory(row)
    row.key = key
    if (includeLegacy()) row.legacyKey = legacyKey
    row.previouslyProcessed = Boolean(previous)
    const recovery = pendingRecovery.find(belongsHere)
    let prior
    if (recovery) {
      prior = recovery
      row.key = prior.draft_key
      if (row.key !== key && row.key !== legacyKey) row.legacyKey = undefined
      row.reprocessAttempt = events.some((event) => event.type === 'reprocess-authorized' && event.draft_key === row.key)
      row.status = 'unconfirmed'
      row.failure = 'A operação anterior ficou sem confirmação. O Outlook será consultado antes de uma nova gravação.'
      row.reprocessBlocked = pendingRecovery.some((event) => event.id !== prior.id)
      if (prior.account) row.recoveryAccount = {
        email: prior.account, profile: prior.profile, storeId: prior.store_id, folderId: prior.folder_id,
      }
    } else if (pendingRecovery.length || (pendingApproval && !belongsHere(pendingApproval))) {
      row.status = 'blocked'
      row.failure = pendingRecovery.length
        ? 'Existe uma operação sem confirmação em outra campanha. Retome a campanha original para reconciliá-la.'
        : 'Existe uma autorização ainda pendente em outra campanha. Retome a campanha original para utilizá-la.'
    } else if (pendingApproval) {
      row.status = 'authorized'
      row.key = pendingApproval.draft_key
      row.reprocessAttempt = true
      row.legacyKey = undefined
      prior = pendingApproval
      if (prior.type === 'failed') row.failure = prior.message
    } else if (previous) {
      prior = previous
      row.status = previous.type === 'created' ? 'created' : 'existing'
      if (!belongsHere(previous)) row.fromAnotherCampaign = true
      if (previous.campaign_id && row.fromAnotherCampaign) {
        row.failure = 'Contato já processado em outra campanha e bloqueado para evitar duplicidade.'
      }
    } else {
      prior = operations.find(belongsHere)
      if (prior?.type === 'failed') {
        row.status = 'failed'
        row.failure = prior.message
      } else if (!history.latest(key)) {
        record('pending', 'Contato pendente.', { row })
      }
    }
    row.entryId = prior?.entry_id ?? undefined
    row.account = prior?.account ?? undefined
  }

  function checkReprocess(line, version) {
    assertIdle()
    confirmSheetVersion(String(version))
    const row = rows.find((item) => item.line === line)
    if (!row) throw tell('Contato não encontrado na planilha atual.', 404)
    if (row.issues.length) throw tell('Corrija os dados do contato antes de autorizar.', 409)
    const { previous, pendingRecovery, pendingApproval, events, key } = contactHistory(row)
    if (pendingRecovery.length) throw tell('Reconcilie a operação anterior antes de autorizar um novo processamento.', 409)
    if (pendingApproval) throw tell('Já existe uma autorização disponível para este contato.', 409)
    if (!previous) throw tell('Este contato não tem um processamento anterior confirmado.', 409)
    return { row, previous, events, key }
  }

  function reprocessDetails(line, version) {
    const { row, previous, events } = checkReprocess(line, version)
    return {
      email: row.email, previousEventId: previous.id,
      history: events.slice(0, 20).map(({ id, time, type, message, campaign_id, entry_id }) =>
        ({ id, time, type, message, campaign_id, entry_id })),
    }
  }

  function authorizeReprocess({ line, sheetVersion: version, previousEventId, confirmed } = {}) {
    if (confirmed !== true) throw tell('Confirme explicitamente o novo processamento.', 409)
    const { row, key } = history.transaction(() => {
      const context = checkReprocess(line, version)
      if (context.previous.id !== previousEventId) throw tell('O histórico mudou. Consulte-o e confirme novamente.', 409)
      const key = reprocessDraftKey(context.key, randomUUID())
      record('reprocess-authorized', 'Novo processamento autorizado individualmente.',
        { row: { ...context.row, key }, reprocessOf: context.previous.id })
      return { ...context, key }
    })
    row.key = key
    row.legacyKey = undefined
    row.entryId = undefined
    row.account = undefined
    row.failure = undefined
    row.status = 'authorized'
    row.reprocessAttempt = true
    prepared = undefined
    message = 'Contato autorizado para um novo lote. A criação ainda depende da confirmação do lote.'
  }

  const load = (input, name, expectedVersion, slotId) => loadRows(async () =>
    importContacts(typeof input === 'function' ? await input() : input, mode), name, expectedVersion, slotId)
  const loadSample = (expectedVersion, slotId) => {
    if (mode !== 'test') throw tell('A amostra está disponível no modo de testes.')
    return loadRows(() => parseContacts(sampleContacts, mode), 'Amostra fictícia', expectedVersion, slotId)
  }

  function totals() {
    const duplicates = rows.filter((row) => row.duplicate).length
    const invalid = rows.filter((row) => row.status === 'invalid' && !row.duplicate).length
    return {
      total: rows.length, valid: rows.length - invalid - duplicates, invalid, duplicates,
      alreadyProcessed: rows.filter((row) => row.previouslyProcessed).length,
      available: rows.filter((row) => eligible.has(row.status)).length,
      blocked: rows.filter((row) => !eligible.has(row.status) && row.status !== 'processing').length,
      reconcilable: rows.filter((row) => row.status === 'unconfirmed').length,
    }
  }

  async function prepare({ limit } = {}) {
    assertIdle()
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 10000)) {
      throw tell('Informe um limite de piloto inteiro entre 1 e 10.000.')
    }
    if (rejected) {
      throw tell('A última planilha (' + rejected.name + ') foi rejeitada. Carregue outra planilha ou confirme que deseja manter a lista anterior.', 409)
    }
    if (blockedReason()) throw tell(blockedReason(), 409)
    const pilot = pilotState()
    if (pilot.status === 'awaiting') {
      throw tell('Revise no Outlook o rascunho piloto de ' + pilot.email + ' e aprove-o antes de liberar os demais contatos.', 409)
    }
    const pilotRun = pilot.status === 'needed'
    const queue = rows.filter((row) => eligible.has(row.status) || row.status === 'unconfirmed').slice(0, pilotRun ? 1 : limit)
    if (!queue.length) throw tell(rows.length
      ? 'Nenhum contato disponível. Confira os bloqueios no painel de contatos.'
      : 'Carregue uma planilha com contatos válidos prontos para processar ou reconciliar.')
    preparing = true
    prepared = undefined
    try {
      const { account, folder } = await checkOutlook()
      const confirmation = {
        id: randomUUID(), mode, campaignId, subject, account, folder, ...totals(),
        template: active.label, pilot: pilotRun,
        batchSize: queue.length, unconfirmed: queue.filter((row) => row.status === 'unconfirmed').length,
        manualRecovery: queue.some((row) => row.status === 'unconfirmed' && canRetryUnconfirmed(row)),
        requiresFallbackConfirmation: mode === 'campaign' && account.isFallback,
        expires: Date.now() + 5 * 60_000,
      }
      prepared = { queue, confirmation }
      return confirmation
    } finally {
      preparing = false
    }
  }

  async function processBatch(queue, account, retryUnconfirmed, beforeDraft) {
    const summary = { account: account.email, created: 0, existing: 0, failed: 0, unconfirmed: 0 }
    let consecutiveFailures = 0
    let reason = ''
    let current
    try {
      for (const row of queue) {
        if (stopRequested) break
        if (beforeDraft && !(await beforeDraft(row.line))) {
          reason = 'A autorização do agente para continuar o lote expirou ou foi interrompida.'
          break
        }
        if (stopRequested) break
        const recovering = row.status === 'unconfirmed'
        if (recovering && row.recoveryAccount && !sameAccount(row.recoveryAccount, account)) {
          reason = 'A operação sem confirmação está vinculada a outra conta, perfil ou pasta. Retome com o contexto original.'
          break
        }
        let html
        let expected
        try {
          html = renderMail(row)
          expected = expectations(row)
          if (!html?.trim() || hasUnresolvedPlaceholders(html)) {
            throw new Error('A mensagem ficou com marcadores sem substituição.')
          }
        } catch (error) {
          reason = 'Falha na personalização da linha ' + row.line + '. ' + error.message
          record('validation', reason, { row })
          break
        }
        record('attempt', 'Processamento iniciado.', { row, account })
        current = row
        row.status = 'processing'
        row.failure = undefined
        row.account = account.email
        let result
        try {
          result = await outlook('draft', {
            key: row.key, legacyKey: row.legacyKey, email: row.email, subject, html, account, expected,
            reconcileOnly: recovering && !(retryUnconfirmed && canRetryUnconfirmed(row)),
          })
          if (result.status === 'not-found') {
            const detail = !canRetryUnconfirmed(row)
              ? 'O rascunho da operação sem confirmação não foi localizado. A criação permanece bloqueada até a reconciliação.'
              : 'O rascunho não foi localizado nas pastas examinadas. Revise manualmente antes de autorizar outra gravação.'
            throw Object.assign(new Error(detail), { uncertain: true })
          }
          if (!['created', 'existing'].includes(result.status) ||
              typeof result.entryId !== 'string' || !result.entryId || !sameAccount(result.account, account)) {
            throw Object.assign(new Error('O Outlook não confirmou o rascunho com a conta fixada no lote.'),
              { uncertain: true, entryId: typeof result.entryId === 'string' ? result.entryId : undefined })
          }
        } catch (error) {
          const status = recovering || error.uncertain ? 'unconfirmed' : 'failed'
          record(status, error.message, { row, account, entryId: error.entryId })
          row.status = status
          row.failure = error.message
          row.entryId = error.entryId
          if (status === 'unconfirmed') row.recoveryAccount = account
          summary[status] += 1
          current = undefined
          consecutiveFailures += 1
          if (status === 'unconfirmed' || error.stopBatch) {
            reason = error.message
            break
          }
          if (consecutiveFailures >= 3) {
            reason = 'Limite de três falhas consecutivas atingido. Corrija a causa antes de retomar.'
            break
          }
          continue
        }
        const description = result.status === 'created' ? 'Rascunho criado.' : 'Rascunho existente confirmado.'
        record(result.status, description, { row, account, entryId: result.entryId })
        row.status = result.status
        row.previouslyProcessed = true
        row.entryId = result.entryId
        summary[result.status] += 1
        consecutiveFailures = 0
        current = undefined
      }
    } catch {
      if (current) {
        current.status = 'unconfirmed'
        current.failure = 'A operação ficou sem confirmação no histórico.'
        current.recoveryAccount = account
        summary.unconfirmed += 1
      }
      reason = 'Não foi possível continuar ou registrar o resultado. Confira o histórico e os rascunhos antes de retomar.'
    } finally {
      const interrupted = Boolean(stopRequested || reason)
      stopRequested = interrupted
      lastBatch = summary
      const label = interrupted ? 'Processamento interrompido.' : 'Processamento concluído.'
      message = label + ' Conta: ' + summary.account + '. Criados: ' + summary.created + '. Existentes: ' + summary.existing +
        '. Falhas: ' + summary.failed + '. Sem confirmação: ' + summary.unconfirmed + '.' + (reason ? ' ' + reason : '')
      try {
        record(interrupted ? 'stop' : 'batch', message, { account })
      } catch {
        message += ' O resultado final não pôde ser gravado no histórico.'
      }
      running = false
    }
  }

  function start({ id, confirmed, confirmFallback, retryUnconfirmed } = {}, { beforeDraft } = {}) {
    assertIdle()
    if (blockedReason()) throw tell(blockedReason(), 409)
    if (rejected) throw tell('A última planilha foi rejeitada. Decida sobre a lista anterior antes de iniciar.', 409)
    if (!prepared || id !== prepared.confirmation.id || Date.now() >= prepared.confirmation.expires || confirmed !== true) {
      throw tell('Prepare o lote e confirme os dados exibidos antes de iniciar.', 409)
    }
    const { queue, confirmation } = prepared
    const pilot = pilotState()
    if (pilot.status === 'awaiting' || (pilot.status === 'needed' && (!confirmation.pilot || queue.length > 1))) {
      throw tell('O piloto desta campanha mudou. Prepare o lote novamente.', 409)
    }
    if (confirmation.requiresFallbackConfirmation && confirmFallback !== true) {
      throw tell('Confirme explicitamente a utilização da conta alternativa.', 409)
    }
    if (!history.bindCampaign(mode, campaignId, fingerprint)) {
      throw tell('Este identificador já foi utilizado com outro HTML. Configure um novo identificador para a nova campanha.', 409)
    }
    const { account } = confirmation
    record('batch', 'Lote confirmado para ' + queue.length + ' contato(s).', { account })
    prepared = undefined
    lastBatch = undefined
    running = true
    stopRequested = false
    message = account.message
    return processBatch(queue, account, retryUnconfirmed === true, beforeDraft)
  }

  function stop() {
    if (!running || stopRequested) return
    stopRequested = true
    message = 'Interrupção solicitada. A operação em curso pode terminar.'
    record('stop', message, { account: connection.account })
  }

  function state() {
    const counts = { processed: 0, pending: 0, errors: 0 }
    for (const row of rows) {
      if (['created', 'existing'].includes(row.status)) counts.processed += 1
      else if (['invalid', 'failed', 'unconfirmed', 'blocked'].includes(row.status)) counts.errors += 1
      else counts.pending += 1
    }
    const publicAccount = (account) => account && ({ email: account.email, message: account.message, isFallback: account.isFallback })
    const confirmation = prepared?.confirmation
    return {
      rows: rows.map(({ key, legacyKey, recoveryAccount, reprocessBlocked, reprocessAttempt, ...row }) =>
        ({ ...row, canReprocess: completed.has(row.status) && !reprocessBlocked })),
      filename, sheetVersion, mode, campaignId, blockedReason: blockedReason(), contactTotals: totals(),
      templates: slots.map(({ id, label, file, status, error }) => ({ id, label, file, status, error })),
      activeTemplate: active && { id: active.id, label: active.label, file: active.file },
      rejectedImport: rejected, pilot: pilotState(),
      running, stopRequested, preparing, importing, message, counts, subject, lastBatch,
      connection: { ...connection, account: publicAccount(connection.account) },
      confirmation: confirmation && { ...confirmation, account: publicAccount(confirmation.account) },
      history: history.recent(mode, campaignId, includeLegacy()),
    }
  }

  function preview(line, expectedVersion) {
    if (expectedVersion !== null && expectedVersion !== undefined) confirmSheetVersion(expectedVersion)
    const row = rows.find((item) => item.line === line)
    if (!row) throw tell('Destinatário não encontrado.', 404)
    if (!validName(row.name)) throw tell('Informe um nome válido para visualizar a mensagem.', 422)
    if (!renderMail) throw tell('Nenhum modelo HTML está vinculado à planilha.', 409)
    return renderMail(row)
  }

  return {
    load, loadSample, prepare, start, stop, state, preview, probe, reprocessDetails, authorizeReprocess, keepSheet, approvePilot,
    loadCampaign: (contacts, slotId) => loadRows(
      () => campaignContacts(contacts, mode).map((row) => ({ ...row, issues: [], duplicate: false })),
      'Campanha do painel web', String(sheetVersion), slotId),
  }
}
