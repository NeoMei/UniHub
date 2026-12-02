CREATE TABLE native_device_authorizations (
  id uuid PRIMARY KEY,
  authorization_hash bytea NOT NULL UNIQUE CHECK (octet_length(authorization_hash) = 32),
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  session_id uuid REFERENCES portal_sessions(id) ON DELETE CASCADE,
  encrypted_flow bytea,
  factors text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK ((session_id IS NULL) <> (encrypted_flow IS NULL))
);

CREATE INDEX native_device_authorizations_expiry ON native_device_authorizations (expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE native_device_registrations (
  registration_id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  metadata_hmac bytea NOT NULL CHECK (octet_length(metadata_hmac) = 32),
  request_hmac bytea NOT NULL CHECK (octet_length(request_hmac) = 32),
  http_status integer,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  completed_at timestamptz,
  UNIQUE (app_id, idempotency_key),
  CHECK ((http_status IS NULL) = (response IS NULL)),
  CHECK ((response IS NULL) = (completed_at IS NULL))
);

CREATE TABLE native_device_requests (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  source_hash bytea NOT NULL CHECK (octet_length(source_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE INDEX native_device_requests_source_recent ON native_device_requests (app_id, source_hash, created_at);
