// Monta, no navegador, o instalador do agente com o código de pareamento embutido.
// O pacote base (sem segredo) é publicado pelo build atrás da autenticação do painel.
import { strToU8, unzipSync, zipSync } from 'fflate'

export async function downloadInstaller({ code, origin }) {
  const response = await fetch('/agente/base.zip', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new Error('Não foi possível baixar o pacote do agente.')
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
  files['windows/pareamento.json'] = strToU8(JSON.stringify({ base: origin, code }))
  const blob = new Blob([zipSync(files, { level: 6 })], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'Binatek-Agente.zip'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
