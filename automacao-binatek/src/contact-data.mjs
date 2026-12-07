const required = ['empresa', 'telefone', 'plano', 'email']
const aliases = new Map([
  ['e-mail de teste', 'email'], ['email de teste', 'email'],
  ['e-mail ficticio', 'email'], ['email ficticio', 'email'],
  ['e-mail', 'email'], ['nome', 'nome'], ['quem usa', 'quem usa'],
  ['responsavel', 'responsavel'], ['uso', 'uso'],
])
const values = {
  'QUEM USA': 'sua equipe',
  RESPONSÁVEL: 'Equipe Comercial Binatek',
  USO: 'utilização do sistema na empresa',
}
const clean = (value) => String(value ?? '').trim().normalize('NFC')
const normalize = (value) => clean(value).toLowerCase().normalize('NFD')
  .replace(/\p{M}/gu, '').replace(/\s+/g, ' ')

export function validEmail(email) {
  const parts = email.split('@')
  if (parts.length !== 2 || email.length > 254) return false
  const [local, domain] = parts
  return local.length <= 64 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i.test(local) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)
}

export async function readContactSheet(readSheet, input) {
  let grid
  try {
    grid = await readSheet(input, 1)
  } catch {
    throw new Error('Não foi possível ler o arquivo. Escolha uma planilha .xlsx válida.')
  }
  return grid
}

export function parseContacts(grid) {
  const headerIndex = grid.findIndex((cells) => cells.some((cell) => normalize(cell) === 'empresa'))
  if (headerIndex === -1) throw new Error('A primeira aba precisa conter o cabeçalho Empresa.')
  const columns = new Map()
  grid[headerIndex].forEach((label, index) => {
    const heading = normalize(label)
    const field = aliases.get(heading) ?? heading
    if (![...required, 'nome', 'quem usa', 'responsavel', 'uso'].includes(field)) return
    if (columns.has(field)) throw new Error(`Coluna repetida no cabeçalho: ${label}.`)
    columns.set(field, index)
  })
  const missing = required.filter((name) => !columns.has(name))
  if (missing.length) throw new Error(`Colunas obrigatórias ausentes: ${missing.join(', ')}.`)

  const rows = []
  const byEmail = new Map()
  grid.slice(headerIndex + 1).forEach((line, index) => {
    const read = (key) => clean(line[columns.get(key)])
    if (![...columns.keys()].some(read)) return
    const row = {
      line: headerIndex + index + 2,
      company: read('empresa'),
      phone: read('telefone'),
      plan: read('plano'),
      email: read('email'),
      variables: {
        NOME: read('nome') || read('empresa'),
        'QUEM USA': read('quem usa') || values['QUEM USA'],
        RESPONSÁVEL: read('responsavel') || values.RESPONSÁVEL,
        USO: read('uso') || values.USO,
      },
      issues: [],
    }
    for (const [field, name] of [['company', 'Empresa'], ['phone', 'Telefone'], ['plan', 'Plano'], ['email', 'E-mail']]) {
      if (!row[field]) row.issues.push(`${name} em branco.`)
    }
    const email = row.email.toLowerCase()
    const valid = validEmail(email)
    if (email && !valid) row.issues.push('Endereço de e-mail inválido.')
    if (valid && !email.endsWith('.invalid')) {
      row.issues.push('Nesta versão, use um endereço de teste com domínio .invalid.')
    }
    if (valid) {
      const group = byEmail.get(email) ?? []
      group.push(row)
      byEmail.set(email, group)
    }
    rows.push(row)
  })
  if (!rows.length) throw new Error('A planilha não contém destinatários abaixo do cabeçalho.')
  for (const group of byEmail.values()) {
    if (group.length < 2) continue
    const lines = group.map((row) => row.line).join(', ')
    for (const row of group) row.issues.push(`E-mail duplicado nas linhas ${lines}.`)
  }
  return rows
}
