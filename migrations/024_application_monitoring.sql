-- Keep current state separately from the low-frequency analytics delivery queue.
CREATE TABLE app_monitor_instances (
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  instance_hash text NOT NULL,
  source text NOT NULL,
  platform text NOT NULL,
  version text NOT NULL,
  fault text,
  first_seen timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_seen timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (app_id, instance_hash)
);
CREATE INDEX app_monitor_instances_seen ON app_monitor_instances(last_seen);

CREATE TABLE app_monitor_outbox (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX app_monitor_outbox_age ON app_monitor_outbox(created_at);
