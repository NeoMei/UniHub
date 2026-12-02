CREATE TABLE device_authorizations (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id),
  intent text NOT NULL CHECK (intent IN ('login', 'register')),
  device_code_hash bytea NOT NULL UNIQUE CHECK (octet_length(device_code_hash) = 32),
  user_code_hash bytea NOT NULL CHECK (octet_length(user_code_hash) = 32),
  source_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  next_poll_at timestamptz,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'issued', 'denied')),
  session_id uuid REFERENCES portal_sessions(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id),
  account_id uuid REFERENCES accounts(id),
  access_token_hash bytea UNIQUE CHECK (octet_length(access_token_hash) = 32),
  CHECK (state NOT IN ('approved', 'issued') OR
    (session_id IS NOT NULL AND user_id IS NOT NULL AND account_id IS NOT NULL)),
  CHECK ((state = 'issued') = (access_token_hash IS NOT NULL))
);

CREATE INDEX device_authorizations_expiry ON device_authorizations (expires_at);
CREATE INDEX device_authorizations_unresolved ON device_authorizations (expires_at)
  WHERE state IN ('pending', 'approved');
CREATE INDEX device_authorizations_source ON device_authorizations (source_hash, created_at);
CREATE INDEX device_authorizations_user_app ON device_authorizations (user_id, app_id)
  WHERE state IN ('approved', 'issued');

-- Revocation in the portal also invalidates previously issued devices after a later reauthorization.
CREATE FUNCTION revoke_authorized_devices() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE device_authorizations SET state = 'denied', access_token_hash = NULL
    WHERE user_id = NEW.user_id AND app_id = NEW.app_id AND state IN ('approved', 'issued');
  RETURN NEW;
END;
$$;

CREATE TRIGGER device_user_app_revocation AFTER UPDATE OF revoked_at ON user_app_authorizations
  FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL)
  EXECUTE FUNCTION revoke_authorized_devices();
