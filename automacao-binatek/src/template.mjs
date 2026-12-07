import { readFileSync } from 'node:fs'
import { createMessageTemplate } from './message.mjs'

const source = readFileSync(new URL('../templates/email.html', import.meta.url))
const template = new TextDecoder('utf-8', { fatal: true }).decode(source)
export const { subject, renderMail } = createMessageTemplate(template)
