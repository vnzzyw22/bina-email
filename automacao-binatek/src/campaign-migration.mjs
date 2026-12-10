import { createHash } from 'node:crypto'
import { queueGrants, queueNamespace, schema } from './campaign-schema.mjs'

export const neonTarget = Object.freeze({
  project: 'blue-surf-79671048',
  organization: 'org-wispy-wildflower-97515896',
})
export const runtimeRole = 'binatek_app'
const queueTables = Object.keys(queueGrants)
const version = 1
const manifestTable = 'binatek_queue.schema_version'
const expectedTables = [...queueTables, 'schema_version'].sort()
const requiredIndexes = [
  'binatek_agents_owner', 'binatek_pair_codes_expiry', 'binatek_campaigns_owner', 'binatek_campaigns_expire',
  'binatek_one_campaign_per_agent', 'binatek_one_campaign_per_owner', 'binatek_tasks_campaign_line_key',
]
const runtimePermissions = Object.entries(queueGrants).map(([table, grants]) => `
  REVOKE ALL ON binatek_queue.${table} FROM PUBLIC;
  ALTER TABLE binatek_queue.${table} ENABLE ROW LEVEL SECURITY;
  CREATE POLICY binatek_application ON binatek_queue.${table} TO ${runtimeRole} USING (true) WITH CHECK (true);
  GRANT ${grants} ON binatek_queue.${table} TO ${runtimeRole};
`).join('')
const checksum = createHash('sha256').update(schema).update(runtimePermissions).digest('hex')
const configError = (message) => Object.assign(new Error(message), { safeMessage: message })
const expect = (condition, message) => { if (!condition) throw configError(message) }


export function linkedBranch(context, env) {
  expect(context.projectId === neonTarget.project && context.orgId === neonTarget.organization,
    'O vínculo local não é do projeto Neon autorizado.')
  const branch = env.NEON_BRANCH_ID
  expect(typeof branch === 'string' && /^br-[a-z0-9-]{1,96}$/.test(branch),
    'O .env.local precisa conter o identificador da branch vindo do Neon.')
  expect(context.branch === branch || (typeof env.NEON_BRANCH === 'string' && context.branch === env.NEON_BRANCH),
    'A branch registrada no Neon e a branch do .env.local divergem.')
  return branch
}

export function verifyTarget({ context, env, project, branch, endpoints, expectedBranch, expectedDatabase }) {
  const branchId = linkedBranch(context, env)
  expect(project?.id === neonTarget.project && project.org_id === neonTarget.organization &&
    branch?.id === branchId && branch.project_id === project.id &&
    (context.branch === branchId || context.branch === branch.name),
  'Projeto, organização ou branch divergiram da consulta oficial ao Neon.')
  expect(!expectedBranch || expectedBranch === branchId, 'A branch informada diverge do vínculo Neon.')
  const parse = (value) => {
    let url
    try { url = new URL(value) } catch {}
    expect(url?.protocol === 'postgresql:' && url.username && url.password && !url.hash &&
      (!url.port || url.port === '5432') && /^\/[A-Za-z0-9_-]+$/.test(url.pathname) &&
      [...url.searchParams.keys()].every((key) => ['sslmode', 'channel_binding'].includes(key)),
    'A URL da conexão oficial não está no formato PostgreSQL do Neon.')
    return url
  }
  const direct = parse(env.DATABASE_URL_UNPOOLED)
  const pooled = parse(env.DATABASE_URL)
  const primary = endpoints?.find((endpoint) => endpoint.project_id === project.id && endpoint.branch_id === branchId &&
    endpoint.type === 'read_write' && !endpoint.disabled && endpoint.host === direct.hostname)
  expect(primary && /^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(direct.hostname) && !direct.hostname.split('.')[0].endsWith('-pooler'),
    'A URL direta não corresponde ao endpoint primário da branch autorizada.')
  const pooledHost = direct.hostname.replace('.', '-pooler.')
  const database = direct.pathname.slice(1)
  expect(pooled.hostname === pooledHost && pooled.pathname === direct.pathname && pooled.username === direct.username &&
    (!expectedDatabase || expectedDatabase === database), 'As conexões Neon apontam para bancos, perfis ou endpoints diferentes.')
  return { branch: branchId, database, direct: direct.href, pooledHost }
}

export async function inspectQueue(tx, database) {
  const { rows: [access] } = await tx.query(`SELECT current_database() AS database,
    current_user <> $1 AS admin,
    has_database_privilege(current_user,current_database(),'CREATE') AS create_schema,
    EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND (rolcreaterole OR rolsuper)) AS create_role,
    EXISTS (SELECT FROM pg_roles WHERE rolname=$1) AS runtime_exists,
    EXISTS (SELECT FROM pg_namespace WHERE nspname=$2) AS schema_exists,
    EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname<>$2 AND c.relname::text=ANY($3::text[]) AND c.relkind IN ('r','p','v','f','m')) AS legacy_exists`,
  [runtimeRole, queueNamespace, queueTables])
  expect(access?.database === database && access.admin, 'Banco ou perfil administrativo diferente do destino validado.')
  expect(!access.legacy_exists, 'Há objetos da fila fora do schema dedicado. A instalação exige revisão antes de prosseguir.')
  if (!access.schema_exists) {
    expect(!access.runtime_exists, 'A role binatek_app já existe fora desta instalação. Revise-a antes de aplicar a migração.')
    expect(access.create_schema && access.create_role, 'A conexão direta precisa poder criar o schema e a role de aplicação.')
    return 'pending'
  }
  const objects = await tx.query(`SELECT c.relname::text AS name, c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','f','m','S') ORDER BY c.relname`, [queueNamespace])
  expect(JSON.stringify(objects.rows.map(({ name }) => name).sort()) === JSON.stringify(expectedTables) &&
    objects.rows.every(({ rls }) => rls), 'O schema dedicado já existe com objetos ou proteção diferentes da versão esperada.')
  const manifest = await tx.query(`SELECT version,checksum FROM ${manifestTable}`)
  expect(manifest.rows.length === 1 && manifest.rows[0].version === version && manifest.rows[0].checksum === checksum,
    'O schema existente tem outra versão. Prepare uma migração de evolução antes de escrever.')
  const indexes = await tx.query(`SELECT idx.relname::text AS name FROM pg_index i JOIN pg_class idx ON idx.oid=i.indexrelid
    JOIN pg_namespace n ON n.oid=idx.relnamespace WHERE n.nspname=$1 AND i.indisvalid
    AND (idx.relname NOT IN ('binatek_one_campaign_per_agent','binatek_one_campaign_per_owner') OR (i.indisunique AND i.indpred IS NOT NULL))`,
  [queueNamespace])
  expect(requiredIndexes.every((index) => indexes.rows.some(({ name }) => name === index)), 'Há índices obrigatórios ausentes ou inválidos.')
  const { rows: [role] } = await tx.query(`SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid) AS restricted
    FROM pg_roles r WHERE rolname=$1`, [runtimeRole])
  expect(role?.restricted, 'A role da fila está ausente ou tem privilégios administrativos.')
  const policies = await tx.query(`SELECT tablename::text AS name FROM pg_policies
    WHERE schemaname=$1 AND policyname='binatek_application' AND roles=ARRAY[$2::name] AND cmd='ALL'`,
  [queueNamespace, runtimeRole])
  expect(policies.rows.length === queueTables.length && queueTables.every((table) => policies.rows.some(({ name }) => name === table)),
    'As políticas RLS da aplicação divergem da versão esperada.')
  await checkRuntimeGrants(tx)
  return 'installed'
}

export async function installQueue(tx, database, getPassword) {
  await tx.query("SET LOCAL lock_timeout='5s'")
  await tx.query("SET LOCAL statement_timeout='10s'")
  await tx.query('SELECT pg_advisory_xact_lock(1802574102, 1)')
  if (await inspectQueue(tx, database) === 'installed') return 'installed'
  const password = await getPassword()
  expect(typeof password === 'string' && /^[A-Za-z0-9_-]{43}$/.test(password), 'A credencial do serviço está inválida.')
  // O Neon recusa verificadores SCRAM pré-calculados ("only supports being given plaintext passwords") e armazena o hash ele mesmo.
  // A senha já foi validada como [A-Za-z0-9_-]{43}: não contém aspas nem barras e pode ir como literal.
  await tx.query(`CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`)
  await tx.exec(schema)
  await tx.exec(`GRANT USAGE ON SCHEMA ${queueNamespace} TO ${runtimeRole};
    REVOKE ALL ON ${manifestTable} FROM PUBLIC;
    ALTER TABLE ${manifestTable} ENABLE ROW LEVEL SECURITY;
    ${runtimePermissions}`)
  await tx.query(`INSERT INTO ${manifestTable} (version,checksum) VALUES ($1,$2)`, [version, checksum])
  await inspectQueue(tx, database)
  return 'applied'
}

export async function checkRuntime(tx, database) {
  const { rows: [access] } = await tx.query(`SELECT current_database()=$1 AS target, current_user=$2 AS role,
    current_setting('transaction_read_only')='on' AS read_only`, [database, runtimeRole])
  expect(access?.target && access.role && access.read_only, 'A conexão da fila não tem o acesso restrito esperado.')
  await checkRuntimeGrants(tx)
  for (const table of queueTables) await tx.query(`SELECT 1 FROM ${queueNamespace}.${table} LIMIT 0`)
}

async function checkRuntimeGrants(tx) {
  const { rows: [schemaAccess] } = await tx.query(`SELECT has_schema_privilege($1,$2,'USAGE')
    AND NOT has_schema_privilege($1,$2,'CREATE') AS limited`, [runtimeRole, queueNamespace])
  expect(schemaAccess?.limited, 'A role de execução precisa ter acesso ao schema sem permissão para DDL.')
  const privileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
  for (const [table, allowed] of [...Object.entries(queueGrants), ['schema_version', '']]) {
    const { rows } = await tx.query(`SELECT p.privilege,has_table_privilege($1,$2,p.privilege) AS granted
      FROM unnest($3::text[]) p(privilege)`, [runtimeRole, queueNamespace + '.' + table, privileges])
    expect(rows.every(({ privilege, granted }) => granted === allowed.split(', ').includes(privilege)),
      'Os privilégios da conexão da fila são diferentes do mínimo esperado.')
  }
}
