const fields = new Map([
  ['nome', ['name', 'Nome']],
  ['email', ['email', 'Email']],
])
const aliases = new Map([['e-mail', 'email']])
const clean = (value) => String(value ?? '').trim().normalize('NFC')
const heading = (value) => clean(value).toLowerCase().replace(/\s+/g, ' ')

export function validName(name) {
  return typeof name === 'string' && /\p{L}/u.test(name) && !/[@\[\]\p{Cc}\p{Cf}]/u.test(name)
}

export function validEmail(email) {
  const parts = email.split('@')
  if (parts.length !== 2 || email.length > 254) return false
  const [local, domain] = parts
  return local.length <= 64 &&
    /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+)*$/i.test(local) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?)$/i.test(domain)
}

export const sampleContacts = [
  ['Nome', 'Email'],
  ...Array.from({ length: 6 }, (_, index) => {
    const number = index + 1
    return ['Pessoa de teste ' + number, 'contato-' + number + '@exemplo.invalid']
  }),
]

export async function readContactSheet(readSheet, input) {
  try {
    return await readSheet(input, 1, { trim: false })
  } catch {
    throw new Error('Não foi possível ler o arquivo. Escolha uma planilha .xlsx válida.')
  }
}

export function parseContacts(grid, mode = 'test', inspection) {
  if (inspection?.firstSheetHidden) throw new Error('A primeira aba da planilha está oculta. Reexiba-a ou mova os contatos para uma aba visível.')
  const headerIndex = grid.findIndex((cells) => cells.some((cell) => clean(cell)))
  if (headerIndex === -1) throw new Error('A primeira aba está vazia.')
  const columns = new Map()
  grid[headerIndex].forEach((label, index) => {
    const name = heading(label)
    const field = aliases.get(name) ?? name
    if (!fields.has(field)) return
    if (columns.has(field)) throw new Error('Coluna repetida no cabeçalho: ' + fields.get(field)[1] + '.')
    columns.set(field, index)
  })
  const missing = [...fields].filter(([name]) => !columns.has(name)).map(([, [, label]]) => label)
  if (missing.length) throw new Error('Colunas obrigatórias ausentes: ' + missing.join(', ') + '.')
  // Grid index i corresponds to spreadsheet row i + 1; columns are 1-based in the XML.
  const hiddenColumns = [...columns].filter(([, index]) => inspection?.hiddenColumns.has(index + 1))
  if (hiddenColumns.length) {
    throw new Error('Reexiba a(s) coluna(s) ' + hiddenColumns.map(([key]) => fields.get(key)[1]).join(', ') + ' antes de importar.')
  }

  const rows = []
  const byEmail = new Map()
  grid.slice(headerIndex + 1).forEach((cells, index) => {
    if (!cells.some((cell) => clean(cell))) return
    const row = { line: headerIndex + index + 2, issues: [], duplicate: false }
    if (inspection?.hiddenRows.has(row.line)) row.issues.push('Linha oculta na planilha. Reexiba ou remova a linha antes de importar.')
    for (const [key, [field, label]] of fields) {
      row[field] = clean(cells[columns.get(key)])
      if (!row[field]) row.issues.push(label + ' em branco.')
      if (inspection?.formulaCells.has(row.line + ':' + (columns.get(key) + 1))) {
        row.issues.push('A coluna ' + label + ' usa fórmula. Substitua pelo valor digitado para que ele possa ser validado.')
      }
    }

    row.name = row.name.replace(/\s+/gu, ' ')
    if (row.name && (typeof cells[columns.get('nome')] !== 'string' || !validName(row.name))) {
      row.issues.push('Nome inválido.')
    }
    row.email = row.email.toLowerCase()
    if (row.email) {
      if (!validEmail(row.email)) row.issues.push('Endereço de e-mail inválido.')
      else {
        const testAddress = row.email.endsWith('.invalid')
        if (mode === 'test' && !testAddress) row.issues.push('O modo de testes exige endereço com domínio .invalid.')
        if (mode === 'campaign' && testAddress) row.issues.push('O modo de campanha exige um domínio de e-mail válido para produção.')
        const group = byEmail.get(row.email) ?? []
        group.push(row)
        byEmail.set(row.email, group)
      }
    }
    rows.push(row)
  })
  if (!rows.length) throw new Error('A planilha não contém destinatários abaixo do cabeçalho.')

  for (const group of byEmail.values()) {
    if (group.length < 2) continue
    const shown = group.slice(0, 8).map((row) => row.line).join(', ')
    const lines = group.length > 8 ? shown + ' e mais ' + (group.length - 8) : shown
    for (const row of group) {
      row.duplicate = true
      row.issues.push('E-mail duplicado nas linhas ' + lines + '.')
    }
  }
  return rows
}

/** Validates the fixed campaign signature: plain text, one line, no markup or placeholder brackets. */
export function normalizeSignature(value) {
  const signature = value?.replace(/\s+/g, ' ').trim()
  if (!signature) return undefined
  if (signature.length > 80 || /[\x00-\x1f\x7f<>\[\]]/.test(signature) || !/\p{L}/u.test(signature)) {
    throw new Error('BINATEK_SIGNATURE deve conter de 1 a 80 caracteres de texto simples, sem colchetes nem marcação HTML.')
  }
  return signature
}
