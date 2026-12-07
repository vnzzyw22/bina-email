import { createHash } from 'node:crypto'
import { readSheet } from 'read-excel-file/node'
import { parseContacts as parseRows, readContactSheet, validEmail } from './contact-data.mjs'

export { validEmail }

export async function importContacts(input) {
  return parseContacts(await readContactSheet(readSheet, input))
}

export function parseContacts(grid) {
  const rows = parseRows(grid)
  for (const row of rows) {
    const email = row.email.toLowerCase()
    if (validEmail(email)) {
      row.key = createHash('sha256').update(`binatek-bina-teste-v1\0${email}`).digest('hex')
    }
  }
  return rows
}
