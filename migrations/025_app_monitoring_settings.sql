-- One opt-in policy per application. No event or installation writes in this database.
CREATE TABLE app_monitoring_settings (
  app_id uuid PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  revision integer NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
