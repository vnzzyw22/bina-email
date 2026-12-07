const tokens = /\[(NOME|QUEM USA|RESPONSÁVEL|USO)\]/g
const expected = ['NOME', 'QUEM USA', 'RESPONSÁVEL', 'USO']
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function createMessageTemplate(template) {
  const subject = template.match(/<title>([^<]+)<\/title>/)?.[1]?.trim()
  const present = new Set([...template.matchAll(tokens)].map((match) => match[1]))
  if (!subject || expected.some((key) => !present.has(key))) {
    throw new Error('O HTML precisa conter o título e as quatro variáveis de personalização.')
  }
  return {
    subject,
    renderMail(row) {
      return template.replace(tokens, (_, key) => row.variables[key].replace(/[&<>"']/g, (char) => entities[char]))
    },
  }
}
