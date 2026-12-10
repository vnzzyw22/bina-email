import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { applyFixedFields, createMessageTemplate } from './message.mjs'
import { parseBannerUrl } from './config.mjs'

const bannerBlock = /<!-- campaign-banner -->[\s\S]*?<!-- \/campaign-banner -->/

/**
 * Fixed template slots. Each spreadsheet is imported with one explicitly chosen slot.
 * A slot whose file is absent stays unavailable: the application never substitutes one model for another.
 */
export const templateSlots = [
  // Only the current model has the replaceable banner area; the other two keep their own artwork.
  { id: 'padrao', label: 'Modelo atual', file: 'email.html', banner: true },
  { id: 'gmail', label: 'Gmail', file: 'email-gmail.html' },
  { id: 'corporativo', label: 'Corporativo e outros provedores', file: 'email-corporativo.html' },
]

const templateUrl = (file) => new URL('../templates/' + file, import.meta.url)

export function createMailTemplate(bannerUrl, file = 'email.html', { signature, banner = file === 'email.html' } = {}) {
  const source = readFileSync(templateUrl(file))
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(source)
  const html = applyFixedFields(decoded, { signature })
  const url = banner ? parseBannerUrl(bannerUrl) : undefined
  let body = html
  if (url) {
    if (!bannerBlock.test(html)) throw new Error('O modelo não contém a área do banner estático.')
    const src = url.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    body = html.replace(bannerBlock, () => '<img src="' + src + '" width="600" height="200" ' +
      'alt="Novidade de fim de ano: vem aí a Bina, a IA da Binatek, a partir de 15/12" ' +
      'style="display:block; width:100%; max-width:600px; height:auto; border:0;">')
  }
  return {
    ...createMessageTemplate(body),
    html: body,
    // A different banner or signature is different content, so it gets its own fingerprint.
    fingerprint: createHash('sha256').update(body !== decoded ? body : source).digest('hex'),
    bannerOrigin: url?.origin,
  }
}

/** Loads every slot, reporting missing or invalid files instead of failing the whole application. */
export function loadTemplates(bannerUrl, { signature } = {}) {
  return templateSlots.map((slot) => {
    if (!existsSync(templateUrl(slot.file))) return { ...slot, status: 'missing', error: 'Arquivo templates/' + slot.file + ' ausente.' }
    try {
      return { ...slot, status: 'ready', template: createMailTemplate(bannerUrl, slot.file, { signature, banner: !!slot.banner }) }
    } catch (error) {
      return { ...slot, status: 'invalid', error: error.message }
    }
  })
}

export const template = createMailTemplate()
