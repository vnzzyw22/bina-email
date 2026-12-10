// Gera o ZIP de instalação do agente Windows a partir de uma lista fechada de arquivos.
// Nada fora da lista entra no pacote: sem .env, bancos SQLite, planilhas, dist ou node_modules.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { templateSlots } from './template.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const folderFiles = (folder, pattern) => readdirSync(join(root, folder))
  .filter((name) => pattern.test(name) && statSync(join(root, folder, name)).isFile())
  .map((name) => folder + '/' + name)

export function agentFiles() {
  const files = [
    'package.json', 'package-lock.json', 'AGENTE.md', 'GUIA-JULIANA.md',
    ...folderFiles('src', /\.(mjs|ps1)$/),
    ...folderFiles('windows', /\.(cmd|ps1|vbs)$/),
    ...templateSlots.map(({ file }) => 'templates/' + file),
  ]
  for (const file of files) {
    if (/(^|\/)\.env|\.sqlite|\.xlsx?$|\.zip$|node_modules|dados-locais/i.test(file)) throw new Error('Arquivo proibido no pacote: ' + file)
  }
  return files
}

// extra: arquivos gerados (ex.: windows/padrao.json com a conta comercial padrão). Nunca recebe segredos.
export function buildAgentZip(extra = {}) {
  const entries = {}
  // Data fixa nas entradas: o mesmo código gera o mesmo conteúdo.
  const mtime = new Date('2026-01-01T00:00:00Z')
  for (const file of agentFiles()) entries[file] = [readFileSync(join(root, file)), { mtime }]
  for (const [file, text] of Object.entries(extra)) entries[file] = [Buffer.from(text), { mtime }]
  return zipSync(entries, { level: 9 })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const target = join(root, 'entrega-local', 'Binatek-Agente-Windows-' + stamp.slice(0, 8) + '-' + stamp.slice(8) + '.zip')
  mkdirSync(join(root, 'entrega-local'), { recursive: true })
  writeFileSync(target, buildAgentZip())
  console.log('Pacote gerado com ' + agentFiles().length + ' arquivos: entrega-local/' + target.split(/[\\/]/).pop())
}
