import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function lockInstance(directory) {
  mkdirSync(directory, { recursive: true })
  const lock = new DatabaseSync(join(directory, 'instancia.sqlite'))
  try {
    lock.exec('BEGIN IMMEDIATE')
  } catch (error) {
    lock.close()
    if (error.errcode !== 5) throw error
    throw new Error('Já existe uma instância do painel utilizando este diretório de histórico.')
  }
  return () => lock.close()
}

export function openHistory(directory) {
  mkdirSync(directory, { recursive: true })
  const db = new DatabaseSync(join(directory, 'historico.sqlite'))
  db.exec('PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE')
  try {
    db.exec([
      'CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, time TEXT NOT NULL, type TEXT NOT NULL, message TEXT NOT NULL, draft_key TEXT)',
      'CREATE INDEX IF NOT EXISTS events_draft_key ON events(draft_key, id)',
      'CREATE TABLE IF NOT EXISTS campaigns (mode TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY (mode, id))',
    ].join(';'))
    const present = new Set(db.prepare('PRAGMA table_info(events)').all().map(({ name }) => name))
    for (const column of ['mode', 'campaign_id', 'contact_name', 'email', 'account', 'entry_id', 'profile', 'store_id', 'folder_id']) {
      if (!present.has(column)) db.exec('ALTER TABLE events ADD COLUMN ' + column + ' TEXT')
    }
    if (!present.has('reprocess_of')) db.exec('ALTER TABLE events ADD COLUMN reprocess_of INTEGER REFERENCES events(id)')
    db.exec('CREATE INDEX IF NOT EXISTS events_campaign ON events(mode, campaign_id, id); CREATE INDEX IF NOT EXISTS events_contact_email ON events(lower(email), mode, id); COMMIT')
  } catch (error) {
    db.close()
    throw error
  }

  const insert = db.prepare('INSERT INTO events(time,type,message,draft_key,mode,campaign_id,contact_name,email,account,entry_id,profile,store_id,folder_id,reprocess_of) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  const latest = db.prepare('SELECT * FROM events WHERE draft_key = ? ORDER BY id DESC LIMIT 1')
  const recent = db.prepare('SELECT id, time, type, message, campaign_id, contact_name, email, account, entry_id, reprocess_of FROM events WHERE (mode = ? AND campaign_id = ?) OR (? AND campaign_id IS NULL) ORDER BY id DESC LIMIT 200')
  const contactEvents = db.prepare(`
    SELECT * FROM events
    WHERE type IN ('attempt', 'created', 'existing', 'processed', 'unconfirmed', 'draft-error', 'failed', 'reprocess-authorized')
      AND ((lower(email) = ? AND (mode = ? OR mode IS NULL)) OR draft_key IN (?, ?))
    ORDER BY id DESC
  `)
  const campaignLatest = db.prepare(`
    SELECT * FROM events WHERE mode = ? AND campaign_id = ? AND type IN (SELECT value FROM json_each(?))
    ORDER BY id DESC LIMIT 1
  `)
  const register = db.prepare('INSERT OR IGNORE INTO campaigns(mode,id,fingerprint) VALUES (?,?,?)')
  const fingerprintFor = db.prepare('SELECT fingerprint FROM campaigns WHERE mode = ? AND id = ?')
  return {
    transaction(change) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = change()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    add(type, message, { row, mode, campaignId, account, entryId, reprocessOf } = {}) {
      // contact_name stays empty: the name is not needed for deduplication or reconciliation.
      insert.run(new Date().toISOString(), type, message, row?.key ?? null, mode ?? null, campaignId ?? null,
        null, row?.email ?? null, account?.email ?? null, entryId ?? null,
        account?.profile ?? null, account?.storeId ?? null, account?.folderId ?? null, reprocessOf ?? null)
    },
    latest: (key) => latest.get(key),
    campaignLatest: (mode, campaignId, types) => campaignLatest.get(mode, campaignId, JSON.stringify(types)),
    contactEvents: (email, mode, key, legacyKey) => contactEvents.all(email, mode, key, legacyKey ?? null),
    recent: (mode, campaignId, includeLegacy) => recent.all(mode, campaignId, Number(includeLegacy)),
    bindCampaign(mode, campaignId, fingerprint) {
      register.run(mode, campaignId, fingerprint)
      return fingerprintFor.get(mode, campaignId).fingerprint === fingerprint
    },
    close: () => db.close(),
  }
}
