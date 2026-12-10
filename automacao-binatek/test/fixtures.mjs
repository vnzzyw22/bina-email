import { zipSync, strToU8 } from 'fflate'
import { openHistory } from '../src/history.mjs'
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const account = {
  email: 'comercial@binatek.com.br', profile: 'Teste', storeId: 'store-test', folderId: 'folder-test',
  message: 'Conta selecionada', isFallback: false,
}
export const ready = { status: 'ready', account, folder: 'Rascunhos' }
// The mandatory single-contact pilot has dedicated tests; other tests opt out explicitly.
export const config = { mode: 'test', campaignId: 'campanha-teste', port: 0, pilotRequired: false }

export function temporaryDirectory(t, beforeCleanup) {
  const directory = mkdtempSync(join(tmpdir(), 'binatek-test-'))
  t.after(async () => {
    await beforeCleanup?.()
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name))
    rmdirSync(directory)
  })
  return directory
}

export function temporaryHistory(t) {
  const history = openHistory(temporaryDirectory(t, () => history.close()))
  return history
}

export async function finish(flow) {
  while (flow.state().running) await delay(5)
  return flow.state()
}

const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const xmlns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export function workbook(grid, { hiddenRows = [], hiddenColumns = [], formulas = [], hiddenSheet = false } = {}) {
  const rows = grid.map((row, index) => {
    const number = index + 1
    if (!row.length) return ''
    const cells = row.map((value, col) => {
      const ref = String.fromCharCode(65 + col) + number
      // A formula cell carries a cached value that must never be trusted as typed input.
      return formulas.includes(ref)
        ? '<c r="' + ref + '" t="str"><f>LOWER("' + escape(value) + '")</f><v>' + escape(value) + '</v></c>'
        : '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + escape(value) + '</t></is></c>'
    }).join('')
    return '<row r="' + number + '"' + (hiddenRows.includes(number) ? ' hidden="1"' : '') + '>' + cells + '</row>'
  }).join('')
  const cols = hiddenColumns.length
    ? '<cols>' + hiddenColumns.map((col) => '<col min="' + col + '" max="' + col + '" hidden="1"/>').join('') + '</cols>' : ''
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<workbook xmlns="' + xmlns + '" xmlns:r="' + rel + '"><sheets><sheet name="Contatos" sheetId="1"' + (hiddenSheet ? ' state="hidden"' : '') + ' r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="' + rel + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="' + xmlns + '">' + cols + '<sheetData>' + rows + '</sheetData></worksheet>'),
  }))
}
