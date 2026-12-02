CREATE TABLE agentwiki_login_bindings (
  app_id uuid NOT NULL REFERENCES apps(id),
  issuer text NOT NULL,
  local_id text NOT NULL,
  display_name text NOT NULL,
  subject text NOT NULL,
  PRIMARY KEY (app_id, issuer, local_id),
  UNIQUE (app_id, issuer, subject)
);
