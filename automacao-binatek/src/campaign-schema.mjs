export const queueNamespace = 'binatek_queue'
export const queueGrants = {
  binatek_agents: 'SELECT, INSERT, UPDATE',
  binatek_pair_codes: 'SELECT, INSERT, DELETE',
  binatek_rate_limits: 'SELECT, INSERT, UPDATE',
  binatek_campaigns: 'SELECT, INSERT, UPDATE',
  binatek_tasks: 'SELECT, INSERT, UPDATE',
}

export const schema = `
CREATE SCHEMA binatek_queue;
REVOKE ALL ON SCHEMA binatek_queue FROM PUBLIC;
CREATE TABLE binatek_queue.binatek_agents (
  id uuid PRIMARY KEY, owner text NOT NULL, credential text UNIQUE NOT NULL, label text NOT NULL,
  seen_at bigint NOT NULL CHECK (seen_at >= 0), connection jsonb NOT NULL CHECK (jsonb_typeof(connection)='object'),
  probe integer NOT NULL DEFAULT 0 CHECK (probe >= 0), revoked_at bigint, UNIQUE(id,owner)
);
CREATE INDEX binatek_agents_owner ON binatek_queue.binatek_agents(owner);
CREATE TABLE binatek_queue.binatek_pair_codes (
  digest text PRIMARY KEY, owner text NOT NULL, expires_at bigint NOT NULL
);
CREATE INDEX binatek_pair_codes_expiry ON binatek_queue.binatek_pair_codes(expires_at);
CREATE TABLE binatek_queue.binatek_rate_limits (
  bucket text PRIMARY KEY, minute_start bigint NOT NULL, attempts integer NOT NULL CHECK (attempts > 0)
);
CREATE TABLE binatek_queue.binatek_campaigns (
  id uuid PRIMARY KEY, agent uuid NOT NULL, owner text NOT NULL,
  input_digest text NOT NULL, template text NOT NULL, fingerprint text NOT NULL, identity text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('test','campaign')), payload text,
  stats jsonb NOT NULL CHECK (jsonb_typeof(stats)='object'),
  state text NOT NULL CHECK (state IN ('reviewing','ready','queued','running','awaiting','paused','completed','completed_with_errors','cancelled','expired')),
  launched boolean NOT NULL DEFAULT false,
  approved boolean NOT NULL DEFAULT false,
  lease uuid, lease_until bigint, error text, created_at bigint NOT NULL, updated_at bigint NOT NULL, expires_at bigint NOT NULL,
  FOREIGN KEY(agent,owner) REFERENCES binatek_queue.binatek_agents(id,owner),
  CHECK (expires_at > created_at),
  CHECK (NOT approved OR launched),
  CHECK ((lease IS NULL) = (lease_until IS NULL)),
  CHECK ((payload IS NULL) = (state IN ('completed','completed_with_errors','cancelled','expired'))),
  CHECK (payload IS NOT NULL OR lease IS NULL)
);
CREATE UNIQUE INDEX binatek_one_campaign_per_agent ON binatek_queue.binatek_campaigns(agent)
  WHERE state NOT IN ('completed','completed_with_errors','cancelled','expired');
CREATE UNIQUE INDEX binatek_one_campaign_per_owner ON binatek_queue.binatek_campaigns(owner)
  WHERE state NOT IN ('completed','completed_with_errors','cancelled','expired');
CREATE INDEX binatek_campaigns_owner ON binatek_queue.binatek_campaigns(owner, created_at DESC);
CREATE INDEX binatek_campaigns_expire ON binatek_queue.binatek_campaigns(expires_at) WHERE payload IS NOT NULL;
CREATE TABLE binatek_queue.binatek_tasks (
  id uuid PRIMARY KEY, campaign uuid NOT NULL REFERENCES binatek_queue.binatek_campaigns(id),
  line integer NOT NULL CHECK (line BETWEEN 2 AND 10000),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','processing','created','existing','previous','blocked','failed','unconfirmed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_lease uuid,
  created_at bigint NOT NULL, updated_at bigint NOT NULL, UNIQUE(campaign, line)
);
CREATE TABLE binatek_queue.schema_version (
  version integer PRIMARY KEY CHECK (version > 0), checksum text NOT NULL
);
`
