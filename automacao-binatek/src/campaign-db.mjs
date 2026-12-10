import pg from 'pg'

export function openCampaignDatabase(connectionString) {
  const url = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
    throw new Error('Configure a conexão PostgreSQL do painel.')
  }
  const pool = new pg.Pool({
    host: url.hostname, port: url.port ? Number(url.port) : 5432,
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl: { rejectUnauthorized: true }, enableChannelBinding: true, max: 2,
    connectionTimeoutMillis: 12_000, idleTimeoutMillis: 10_000, query_timeout: 12_000,
  })
  pool.on('error', () => console.error('Binatek: conexão ociosa com a fila interrompida.'))
  return {
    query: (...args) => pool.query(...args),
    async transaction(operation, { readOnly = false } = {}) {
      const client = await pool.connect()
      try {
        await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN')
        const result = await operation({
          query: (...args) => client.query(...args),
          exec: (sql) => client.query(sql),
        })
        await client.query('COMMIT')
        return result
      } catch (error) {
        try { await client.query('ROLLBACK') } catch {}
        throw error
      } finally {
        client.release()
      }
    },
    close: () => pool.end(),
  }
}
