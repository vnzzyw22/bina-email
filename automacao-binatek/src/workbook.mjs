import { unzipSync } from 'fflate'
import { Parser } from 'saxen'

export const maxUpload = 4 * 1024 * 1024
const maxExpanded = 32 * 1024 * 1024
const maxRows = 10_000
const maxColumns = 128
const localName = (qualifiedName) => qualifiedName.split(':').at(-1)
const columnNumber = (letters) => letters.split('').reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0)

function parseXml(data, onOpen, onClose) {
  const parser = new Parser()
  parser.on('openTag', (name, attributes) => onOpen(localName(name), attributes))
  if (onClose) parser.on('closeTag', (name) => onClose(localName(name)))
  parser.on('error', () => { throw new Error('A planilha possui XML inválido.') })
  parser.parse(new TextDecoder().decode(data))
}

// Locates the first sheet in workbook order, the same one read-excel-file imports.
function firstSheet(files) {
  let sheet
  if (files['xl/workbook.xml']) {
    parseXml(files['xl/workbook.xml'], (tag, attributes) => {
      if (tag !== 'sheet' || sheet) return
      const values = attributes()
      const id = Object.entries(values).find(([name]) => localName(name) === 'id')?.[1]
      sheet = { id, hidden: values.state === 'hidden' || values.state === 'veryHidden' }
    })
  }
  if (!sheet?.id || !files['xl/_rels/workbook.xml.rels']) return { path: undefined, hidden: Boolean(sheet?.hidden) }
  let target
  parseXml(files['xl/_rels/workbook.xml.rels'], (tag, attributes) => {
    const values = attributes()
    if (tag === 'Relationship' && values.Id === sheet.id) target = values.Target
  })
  const path = target && (target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''))
  return { path, hidden: sheet.hidden }
}

/**
 * Validates limits and reports what read-excel-file does not expose: hidden rows, hidden columns,
 * a hidden first sheet and formula cells (whose stored value is only a cache of the last calculation).
 */
export function validateWorkbook(input) {
  if (!input.byteLength || input.byteLength > maxUpload) throw new Error('Selecione uma planilha .xlsx de até 4 MB.')
  let entries = 0
  let expanded = 0
  let files
  try {
    files = unzipSync(input, {
      filter({ name, size, originalSize, compression }) {
        expanded += Math.max(size, originalSize)
        if (++entries > 512 || expanded > maxExpanded) throw new Error('A planilha excede o limite de descompactação.')
        if (!compression && size !== originalSize) throw new Error('A planilha possui um arquivo interno inválido.')
        return name.endsWith('.xml') || name.endsWith('.rels')
      },
    })
  } catch (error) {
    if (typeof error.code === 'number') throw new Error('Não foi possível abrir o arquivo. Selecione uma planilha .xlsx válida.')
    throw error
  }
  const { path: sheetPath, hidden: firstSheetHidden } = firstSheet(files)
  const inspection = { firstSheetHidden, hiddenRows: new Set(), hiddenColumns: new Set(), formulaCells: new Set() }
  for (const [name, data] of Object.entries(files)) {
    if (!name.endsWith('.xml')) continue
    const inspect = name === sheetPath
    let inSheet = false
    let rows = 0
    let cells = 0
    let cell
    const reject = () => { throw new Error('A planilha excede o limite de 10.000 linhas ou 128 colunas por aba.') }
    parseXml(data, (tag, attributes) => {
      if (inspect && tag === 'col' && ['1', 'true'].includes(attributes().hidden)) {
        const { min, max } = attributes()
        for (let column = Number(min); column <= Math.min(Number(max), maxColumns); column++) inspection.hiddenColumns.add(column)
      }
      if (tag === 'sheetData') inSheet = true
      if (!inSheet) return
      if (tag === 'row') {
        cells = 0
        const values = attributes()
        const index = values.r
        if (++rows > maxRows || (index !== undefined && (!/^\d{1,5}$/.test(index) || Number(index) > maxRows))) reject()
        if (inspect && ['1', 'true'].includes(values.hidden)) inspection.hiddenRows.add(Number(index ?? rows))
      }
      if (tag === 'c') {
        const address = attributes().r
        const match = address && /^([A-Z]{1,3})([1-9]\d{0,4})$/.exec(address)
        const column = match && columnNumber(match[1])
        if (++cells > maxColumns || (address && (!match || column > maxColumns || Number(match[2]) > maxRows))) reject()
        cell = match ? Number(match[2]) + ':' + column : undefined
      }
      if (inspect && tag === 'f') {
        // Without a cell address the formula cannot be tied to a column: reject instead of trusting the cache.
        if (!cell) throw new Error('A planilha contém fórmulas sem endereço de célula. Salve-a novamente no Excel.')
        inspection.formulaCells.add(cell)
      }
    }, (tag) => {
      if (tag === 'sheetData') inSheet = false
      if (tag === 'c') cell = undefined
    })
  }
  return inspection
}
