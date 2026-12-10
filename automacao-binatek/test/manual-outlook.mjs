import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { loadConfig } from '../src/config.mjs'
import { parseContacts, sampleContacts } from '../src/contact-data.mjs'
import { draftKey } from '../src/contacts.mjs'
import { createOutlook } from '../src/outlook.mjs'
import { createMailTemplate } from '../src/template.mjs'

const config = loadConfig()
const template = createMailTemplate(config.bannerUrl)
const outlook = createOutlook({ ...config, mode: 'test' })
const probe = await outlook('probe')
console.log('Outlook clássico ' + probe.version + ' conectado. Tipo de seleção: ' + (probe.account.isFallback ? 'padrão' : 'preferencial') + '.')
const rows = parseContacts(sampleContacts)
for (const row of rows) {
  const result = await outlook('verify', {
    key: draftKey('test', 'verificacao-com', row.email), email: row.email,
    subject: template.subject, html: template.renderMail(row), account: probe.account,
    expectedGreeting: row.name,
  })
  assert.equal(result.status, 'verified')
  for (const field of ['email', 'folderId', 'storeId', 'profile']) {
    assert.ok(result.account[field] === probe.account[field], 'O Outlook retornou uma identidade diferente da selecionada.')
  }
}
console.log(rows.length + ' mensagens fictícias verificadas em memória. Nenhum rascunho foi gravado.')
const reconciled = await outlook('draft', {
  key: randomBytes(32).toString('hex'), email: rows[0].email, subject: template.subject,
  html: template.renderMail(rows[0]), account: probe.account, reconcileOnly: true,
})
assert.equal(reconciled.status, 'not-found')
console.log('Busca de reconciliação executada com chave fictícia e sem gravação.')
