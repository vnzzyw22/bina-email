import { Parser } from 'saxen'
import { normalizeSignature, validName } from './contact-data.mjs'

const placeholders = /\[\p{Lu}[\p{Lu}\p{M}0-9_ -]*\]/gu
const marker = '[NOME]'
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '[': '&#91;', ']': '&#93;' }
const voidElements = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const tags = /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi

function validateStructure(html, markerCount) {
  const parser = new Parser()
  const stack = []
  let rootCount = 0
  const sections = []
  let bodyMarkers = 0
  const malformed = () => { throw new Error('O modelo HTML está incompleto ou malformado.') }
  parser.on('error', malformed)
  parser.on('openTag', (name) => {
    if (!stack.length && (name !== 'html' || ++rootCount !== 1)) malformed()
    if (name === 'head' || name === 'body') {
      if (stack.length !== 1 || stack[0] !== 'html') malformed()
      sections.push(name)
    }
    if (name === 'title' && stack.at(-1) !== 'head') malformed()
    stack.push(name)
  })
  parser.on('closeTag', () => stack.pop())
  parser.on('text', (value) => {
    if (stack.includes('body') && !stack.some((name) => ['script', 'style', 'textarea', 'template'].includes(name))) {
      bodyMarkers += value.split(marker).length - 1
    }
  })

  // The parser validates nesting on a copy. Email HTML uses void tags without XML's closing slash.
  const normalized = html.replace(tags, (tag, closing, name) => {
    if (!name) return tag
    const lower = name.toLowerCase()
    const normalizedTag = '<' + closing + lower + tag.slice(1 + closing.length + name.length)
    return !closing && voidElements.has(lower) && !/\/\s*>$/.test(tag)
      ? normalizedTag.slice(0, -1) + '/>'
      : normalizedTag
  })
  parser.parse(normalized)
  if (rootCount !== 1 || stack.length || sections.join(',') !== 'head,body') malformed()
  if (bodyMarkers !== markerCount) throw new Error('Use [NOME] somente no texto visível do corpo do HTML.')
}

export const hasUnresolvedPlaceholders = (html) => [...html.matchAll(placeholders)].length > 0

const signatureMarker = '[ASSINATURA]'

/**
 * Fills the campaign-wide [ASSINATURA] marker before validation. It is the same for every
 * recipient, so it never reaches the per-contact rendering. Without a configured signature the
 * model stays unavailable instead of being sent with an unfilled or invented name.
 */
export function applyFixedFields(html, { signature } = {}) {
  if (!html.includes(signatureMarker)) return html
  const value = normalizeSignature(signature)
  if (!value) throw new Error('Este modelo usa [ASSINATURA]. Defina BINATEK_SIGNATURE no .env com o nome de quem assina e reinicie o painel.')
  return html.split(signatureMarker).join(value.replace(/[&<>"']/g, (char) => entities[char]))
}

export function createMessageTemplate(html) {
  const titles = [...html.matchAll(/<title>([^<]+)<\/title>/gi)]
  const subject = titles[0]?.[1].trim()
  if (titles.length !== 1 || !subject || /[\x00-\x1f\x7f]/.test(subject)) {
    throw new Error('O HTML precisa de um título válido para o assunto.')
  }
  const markers = [...html.matchAll(placeholders)]
  if (!markers.length || markers.some(([value]) => value !== marker)) {
    throw new Error('O modelo HTML deve utilizar exclusivamente o placeholder [NOME].')
  }
  validateStructure(html, markers.length)
  const parts = html.split(marker)
  // The visible text around the first [NOME] becomes the greeting checked in the saved draft.
  const at = html.indexOf(marker)
  const greeting = decodeText(html.slice(html.lastIndexOf('>', at) + 1, html.indexOf('<', at)))
  const links = [...new Set([...html.matchAll(/\b(?:href|src)="(https:\/\/[^"]+)"/gi)].map(([, url]) => url.replace(/&amp;/g, '&')))]
  const renderMail = ({ name }) => {
    if (!validName(name)) throw new Error('Informe um nome válido para personalizar a mensagem.')
    return parts.join(name.replace(/[&<>"'\[\]]/g, (char) => entities[char]))
  }
  return {
    subject,
    campaignReady: true,
    renderMail,
    /** Content the reopened Outlook draft must still contain for the save to be confirmed. */
    expectations({ name }) {
      return { greeting: greeting.split(marker).join(name).replace(/\s+/g, ' ').trim(), links }
    },
  }
}

const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decodeText(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] === '#') return String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)))
    return named[code.toLowerCase()] ?? entity
  })
}
