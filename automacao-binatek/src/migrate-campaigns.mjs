import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs, parseEnv, promisify } from 'node:util'
import { openCampaignDatabase } from './campaign-db.mjs'
import { checkRuntime, inspectQueue, installQueue, linkedBranch, neonTarget, runtimeRole, verifyTarget } from './campaign-migration.mjs'

const run = promisify(execFile)
const repo = new URL('../../', import.meta.url)
const runtimeFile = new URL('.env.binatek-runtime.local', repo)
const projectPath = '/projects/' + neonTarget.project
const safeError = (safeMessage) => Object.assign(new Error(safeMessage), { safeMessage })

async function neonGet(path) {
  const args = ['api', path, '--method', 'GET', '--output', 'json', '--no-color', '--no-analytics']
  const options = { cwd: fileURLToPath(repo), encoding: 'utf8', windowsHide: true, timeout: 18_000 }
  try {
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
      if (/^(?:DATABASE_URL(?:_UNPOOLED)?|BINATEK_.*|CRON_SECRET)$/i.test(key)) delete env[key]
    }
    const { stdout } = process.platform === 'win32'
      ? await run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', ['neon.cmd', ...args].join(' ')], { ...options, env, windowsVerbatimArguments: true })
      : await run('neon', args, { ...options, env })
    return JSON.parse(stdout)
  } catch {
    throw safeError('Não foi possível validar o projeto com o CLI oficial do Neon.')
  }
}

async function getRuntimeUrl(target, allowCreate = false) {
  let config
  try {
    config = parseEnv(await readFile(runtimeFile, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    if (!allowCreate) throw safeError('A credencial local da role de execução está ausente.')
    const url = new URL(target.direct)
    url.hostname = target.pooledHost
    url.username = runtimeRole
    url.password = randomBytes(32).toString('base64url')
    await writeFile(runtimeFile, 'BINATEK_DATABASE_URL=' + url.href + '\n', { flag: 'wx', mode: 0o600 })
    return url
  }
  let url
  try { url = new URL(config.BINATEK_DATABASE_URL) } catch {}
  if (url?.protocol !== 'postgresql:' || url.hostname !== target.pooledHost || url.username !== runtimeRole ||
    url.pathname !== '/' + target.database || (url.port && url.port !== '5432') || url.hash ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.password) ||
    [...url.searchParams.keys()].some((key) => !['sslmode', 'channel_binding'].includes(key))) {
    throw safeError('A credencial local da fila pertence a outro destino ou está inválida.')
  }
  return url
}

async function main() {
  const { values } = parseArgs({ options: {
    check: { type: 'boolean' }, apply: { type: 'boolean' }, 'runtime-check': { type: 'boolean' },
    branch: { type: 'string' }, database: { type: 'string' },
  } })
  if ([values.check, values.apply, values['runtime-check']].filter(Boolean).length > 1 ||
    (values.apply && (!values.branch || !values.database))) {
    throw safeError('Use --check, --runtime-check ou --apply --branch ID --database NOME.')
  }
  const context = JSON.parse(await readFile(new URL('.neon', repo), 'utf8'))
  const env = parseEnv(await readFile(new URL('.env.local', repo), 'utf8'))
  const branchId = linkedBranch(context, env)
  const [projectResult, branchResult, endpointResult] = await Promise.all([
    neonGet(projectPath), neonGet(projectPath + '/branches/' + branchId), neonGet(projectPath + '/endpoints'),
  ])
  const target = verifyTarget({ context, env, project: projectResult.project, branch: branchResult.branch,
    endpoints: endpointResult.endpoints, expectedBranch: values.branch, expectedDatabase: values.database })
  // O relatório nunca inclui host, credencial, URL nem saída bruta do CLI.
  console.log('Destino validado no Neon. Branch ' + target.branch + ', banco ' + target.database + '.')
  if (values['runtime-check']) return verifyRuntime(target)
  const db = openCampaignDatabase(target.direct)
  try {
    const state = await db.transaction((tx) => inspectQueue(tx, target.database), { readOnly: true })
    if (!values.apply) {
      console.log(state === 'pending' ? 'Pré-validação somente leitura concluída. Estrutura da fila pendente.'
        : 'Pré-validação somente leitura concluída. Estrutura da fila já instalada.')
      return
    }
    const result = await db.transaction((tx) => installQueue(tx, target.database,
      async () => (await getRuntimeUrl(target, true)).password))
    console.log(result === 'applied' ? 'Estrutura e role da fila instaladas.' : 'Estrutura já instalada. Nenhuma alteração aplicada.')
    await verifyRuntime(target)
  } finally {
    await db.close()
  }
}

async function verifyRuntime(target) {
  const runtime = openCampaignDatabase((await getRuntimeUrl(target)).href)
  try {
    await runtime.transaction((tx) => checkRuntime(tx, target.database), { readOnly: true })
    console.log('Acesso da role de execução confirmado. A credencial fica apenas no arquivo local ignorado.')
  } finally {
    await runtime.close()
  }
}

try {
  await main()
} catch (error) {
  console.error(error.safeMessage ?? 'Não foi possível concluir a verificação ou a instalação da fila.')
  process.exitCode = 1
}
