import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = new URL('../', import.meta.url)
const dist = new URL('dist/', root)
await mkdir(dist, { recursive: true })
const index = await readFile(new URL('public/index.html', root), 'utf8')
const webIndex = index.replace('<html lang="pt-BR">', '<html lang="pt-BR" data-mode="web">')

await Promise.all([
  writeFile(new URL('index.html', dist), webIndex),
  ...['app.js', 'style.css'].map((name) => copyFile(new URL(`public/${name}`, root), new URL(name, dist))),
  build({
    entryPoints: [fileURLToPath(new URL('browser-mode.mjs', import.meta.url))],
    outfile: fileURLToPath(new URL('browser-mode.js', dist)),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    loader: { '.html': 'text' },
    minify: true,
  }),
])
