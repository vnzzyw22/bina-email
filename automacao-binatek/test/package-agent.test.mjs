import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { agentFiles } from '../src/package-agent.mjs'

const root = new URL('../', import.meta.url)

test('o pacote do agente leva todo o código que o agente carrega e nada de dados ou segredos', () => {
  const files = new Set(agentFiles())
  // Percorre os imports relativos a partir da entrada do agente instalado.
  const pending = ['src/agent-cli.mjs']
  const seen = new Set()
  while (pending.length) {
    const file = pending.pop()
    if (seen.has(file)) continue
    seen.add(file)
    assert.ok(files.has(file), 'ausente no pacote: ' + file)
    const source = readFileSync(new URL(file, root), 'utf8')
    for (const [, spec] of source.matchAll(/from '(\.\.?\/[^']+)'/g)) pending.push(new URL(spec, new URL(file, root)).href.slice(root.href.length))
    for (const [, spec] of source.matchAll(/new URL\('(\.\.?\/[^']+\.(?:ps1|vbs))'/g)) {
      assert.ok(files.has(new URL(spec, new URL(file, root)).href.slice(root.href.length)), 'script ausente: ' + spec)
    }
  }
  for (const required of ['windows/Instalar-Binatek.cmd', 'windows/install.ps1', 'windows/run-agent.vbs',
    'templates/email.html', 'templates/email-gmail.html', 'templates/email-corporativo.html', 'package-lock.json', 'GUIA-JULIANA.md']) {
    assert.ok(files.has(required), required)
  }
  for (const file of files) assert.doesNotMatch(file, /\.env|\.sqlite|\.xlsx|node_modules|dados-locais|dist\//i)
})

test('todo script PowerShell do agente roda com Bypass no processo, para funcionar com a política Restricted do Windows', () => {
  const sources = ['src/outlook.mjs', 'src/agent-cli.mjs', 'windows/install.ps1', 'windows/Instalar-Binatek.cmd']
    .map((file) => [file, readFileSync(new URL(file, root), 'utf8')])
  for (const [file, source] of sources) {
    const calls = source.split('\n').filter((line) => /-File\b|'-File'/.test(line) && !/Get-ChildItem/.test(line))
    assert.ok(calls.length, file)
    for (const line of calls) assert.match(line, /ExecutionPolicy'?,? '?Bypass|-ExecutionPolicy Bypass/, file + ': ' + line.trim())
  }
})
