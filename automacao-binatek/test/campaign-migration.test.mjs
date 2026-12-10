import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { checkRuntime, inspectQueue, installQueue, neonTarget, verifyTarget } from '../src/campaign-migration.mjs'

const branch = { id: 'br-fixture', name: 'fixture', project_id: neonTarget.project }
const project = { id: neonTarget.project, org_id: neonTarget.organization }
const context = { projectId: project.id, orgId: project.org_id, branch: branch.name }
const primary = { project_id: project.id, branch_id: branch.id, type: 'read_write', host: 'ep-fixture.c-2.example.aws.neon.tech' }
const env = {
  NEON_BRANCH_ID: branch.id, NEON_BRANCH: branch.name,
  DATABASE_URL_UNPOOLED: 'postgresql://fixture:synthetic@' + primary.host + '/neondb',
  DATABASE_URL: 'postgresql://fixture:synthetic@' + primary.host.replace('.', '-pooler.') + '/neondb',
}
const validTarget = { context, env, project, branch, endpoints: [primary], expectedBranch: branch.id, expectedDatabase: 'neondb' }

test('o destino exige projeto, organização, branch, banco e endpoint primário direto do Neon', () => {
  const validated = verifyTarget(validTarget)
  assert.equal(validated.branch, branch.id)
  assert.equal(validated.database, 'neondb')
  const mismatches = [
    { expectedBranch: 'br-other' },
    { expectedDatabase: 'other' },
    { project: { ...project, org_id: 'org-other' } },
    { context: { ...context, projectId: 'other' } },
    { env: { ...env, NEON_BRANCH_ID: 'br-other' } },
    { env: { ...env, DATABASE_URL_UNPOOLED: env.DATABASE_URL } },
    { env: { ...env, DATABASE_URL_UNPOOLED: env.DATABASE_URL_UNPOOLED + '?host=outro.example.invalid' } },
    { env: { ...env, DATABASE_URL: env.DATABASE_URL.replace('/neondb', '/outro') } },
    { endpoints: [{ ...primary, type: 'read_only' }] },
    { endpoints: [{ ...primary, branch_id: 'br-other' }] },
    { endpoints: [{ ...primary, disabled: true }] },
  ]
  for (const mismatch of mismatches) assert.throws(() => verifyTarget({ ...validTarget, ...mismatch }))
})

async function embeddedDatabase(t) {
  const db = new PGlite()
  t.after(() => db.close())
  const { rows: [{ name }] } = await db.query('SELECT current_database() AS name')
  return { db, name }
}

test('migração local é transacional, repetível e concede apenas acesso de execução com RLS', async (t) => {
  const { db, name } = await embeddedDatabase(t)
  const password = randomBytes(32).toString('base64url')
  assert.equal(await db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    return inspectQueue(tx, name)
  }), 'pending')
  assert.equal(await db.transaction((tx) => installQueue(tx, name, async () => password)), 'applied')
  assert.equal(await db.transaction((tx) => installQueue(tx, name, () => assert.fail('A reinstalação não deve gerar credencial.'))), 'installed')
  await db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    await tx.query('SET LOCAL ROLE binatek_app')
    await checkRuntime(tx, name)
  })
  await db.query(`INSERT INTO binatek_queue.binatek_agents(id,owner,credential,label,seen_at,connection)
    VALUES ('8474a175-0097-4834-af70-7e272bd314ba','owner','digest','notebook',0,'{}')`)
  await assert.rejects(() => db.query(`INSERT INTO binatek_queue.binatek_campaigns
    (id,agent,owner,input_digest,template,fingerprint,identity,mode,payload,stats,state,created_at,updated_at,expires_at)
    VALUES ('8474a175-0097-4834-af70-7e272bd314bb','8474a175-0097-4834-af70-7e272bd314ba',
      'outro','digest','padrao','fingerprint','identity','test','payload','{}','reviewing',1,1,2)`), { code: '23503' })
  await db.exec('CREATE ROLE fixture_observer; GRANT USAGE ON SCHEMA binatek_queue TO fixture_observer; GRANT SELECT ON binatek_queue.binatek_agents TO fixture_observer')
  await db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    await tx.query('SET LOCAL ROLE fixture_observer')
    assert.equal((await tx.query('SELECT count(*)::int AS n FROM binatek_queue.binatek_agents')).rows[0].n, 0)
  })
  await db.query('ALTER TABLE binatek_queue.binatek_agents DISABLE ROW LEVEL SECURITY')
  await assert.rejects(() => db.transaction((tx) => installQueue(tx, name, async () => password)), /proteção diferentes/)
})

test('objetos legados ou schema ocupado são preservados e impedem a instalação', async (t) => {
  const { db, name } = await embeddedDatabase(t)
  await db.exec("CREATE TABLE public.binatek_agents (status text); INSERT INTO public.binatek_agents VALUES ('preservado')")
  await assert.rejects(() => db.transaction((tx) => installQueue(tx, name,
    () => assert.fail('A preparação da credencial deve permanecer bloqueada.'))), /fora do schema dedicado/)
  assert.equal((await db.query('SELECT status FROM public.binatek_agents')).rows[0].status, 'preservado')
  const { rows: [found] } = await db.query("SELECT to_regnamespace('binatek_queue') IS NOT NULL AS exists")
  assert.equal(found.exists, false)
})
