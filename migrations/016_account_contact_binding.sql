ALTER TABLE portal_sessions ADD COLUMN IF NOT EXISTS encrypted_oidc_tokens bytea;

CREATE TABLE account_contact_verifications (
  id uuid PRIMARY KEY,
  flow_hash bytea NOT NULL UNIQUE CHECK (octet_length(flow_hash) = 32),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES portal_sessions(id) ON DELETE CASCADE,
  encrypted_flow bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE INDEX account_contact_verifications_expiry ON account_contact_verifications (expires_at)
  WHERE consumed_at IS NULL;
