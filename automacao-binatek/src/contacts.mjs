import { createHash } from 'node:crypto'
import { readSheet } from 'read-excel-file/universal-single-thread'
import { parseContacts, readContactSheet } from './contact-data.mjs'
import { validateWorkbook } from './workbook.mjs'

export async function importContacts(input, mode) {
  const inspection = validateWorkbook(input)
  return parseContacts(await readContactSheet(readSheet, input), mode, inspection)
}

export function draftKey(mode, campaignId, email) {
  return createHash('sha256').update(['binatek-v2', mode, campaignId, email].join('\0')).digest('hex')
}

export function legacyDraftKey(email) {
  return createHash('sha256').update('binatek-bina-teste-v1\0' + email).digest('hex')
}

export function reprocessDraftKey(key, authorizationId) {
  return createHash('sha256').update(['binatek-reprocess-v1', key, authorizationId].join('\0')).digest('hex')
}
