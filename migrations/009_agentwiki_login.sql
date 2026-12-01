CREATE TABLE agentwiki_login_bindings (
  app_id uuid NOT NULL REFERENCES apps(id),
  issuer text NOT NULL,
  local_id text NOT NULL,
  login_email text NOT NULL,
  logto_username text NOT NULL UNIQUE,
  provision_nonce text NOT NULL,
  subject text,
  PRIMARY KEY (app_id, issuer, local_id),
  UNIQUE (issuer, login_email),
  UNIQUE (issuer, subject)
);
