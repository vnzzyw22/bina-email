import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { loadEnvFile } from 'node:process'
import { loadTemplates } from './template.mjs'
import { buildAgentZip } from './package-agent.mjs'
import { validEmail } from './contact-data.mjs'

const root = new URL('../', import.meta.url)
try { loadEnvFile(fileURLToPath(new URL('.env', root))) } catch {}
// Only the finalized email templates and their fingerprints are bundled.
const slots = loadTemplates(process.env.BINATEK_BANNER_URL, { signature: process.env.BINATEK_SIGNATURE })
  .map(({ id, label, file, status, error, template }) => ({ id, label, file, status, html: template?.html,
    error: id === 'gmail' && error?.includes('BINATEK_SIGNATURE')
      ? 'Defina BINATEK_SIGNATURE com o nome de quem assina ao compilar a prévia.' : undefined,
    fingerprint: template?.fingerprint }))
const dist = new URL('dist/', root)
await mkdir(dist, { recursive: true })
const index = await readFile(new URL('public/index.html', root), 'utf8')
const webIndex = index.replace('<html lang="pt-BR">', '<html lang="pt-BR" data-mode="web">')

// Bundles only the template files that exist; missing slots stay visible as unavailable.
const templatesModule = {
  name: 'binatek-templates',
  setup(builder) {
    builder.onResolve({ filter: /^binatek:templates$/ }, () => ({ path: 'templates', namespace: 'binatek' }))
    builder.onLoad({ filter: /.*/, namespace: 'binatek' }, () => {
      return { contents: 'export default ' + JSON.stringify(slots), loader: 'js' }
    })
  },
}

// Pacote base do agente, servido atrás do Basic. O navegador acrescenta o código de pareamento ao baixar.
const account = process.env.BINATEK_OUTLOOK_ACCOUNT?.trim().toLowerCase()
if (account && !validEmail(account)) throw new Error('BINATEK_OUTLOOK_ACCOUNT deve ser um endereço de e-mail válido.')
await mkdir(new URL('agente/', dist), { recursive: true })

await Promise.all([
  writeFile(new URL('agente/base.zip', dist), buildAgentZip(account ? { 'windows/padrao.json': JSON.stringify({ account }) } : {})),
  writeFile(new URL('index.html', dist), webIndex),
  ...['app.js', 'campaign-panel.js', 'style.css'].map((name) => copyFile(new URL(`public/${name}`, root), new URL(name, dist))),
  build({
    entryPoints: [fileURLToPath(new URL('browser-mode.mjs', import.meta.url))],
    outfile: fileURLToPath(new URL('browser-mode.js', dist)),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    plugins: [templatesModule],
    minify: true,
  }),
  build({
    entryPoints: [fileURLToPath(new URL('installer-web.mjs', import.meta.url))],
    outfile: fileURLToPath(new URL('installer.js', dist)),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    minify: true,
  }),
])
