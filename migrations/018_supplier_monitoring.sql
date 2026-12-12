-- Stage 18: Upstream supplier quota monitoring, recharge ledger, and email alerting.
-- Explicitly separates LLM model suppliers ('llm' / 'llm_model') from third-party
-- data API and hosted MCP tool suppliers ('api_mcp' / 'data_api' | 'mcp_server').

CREATE TABLE supplier_accounts (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  category text NOT NULL CHECK (category IN ('llm', 'api_mcp')),
  subtype text NOT NULL CHECK (subtype IN ('llm_model', 'data_api', 'mcp_server')),
  gateway_scope text NOT NULL DEFAULT 'llmrouter' CHECK (gateway_scope IN ('llmrouter', 'independent', 'apirouter', 'mcp_gateway')),
  risk_level text NOT NULL DEFAULT 'p1' CHECK (risk_level IN ('p0', 'p1', 'p2')),
  quota_kind text NOT NULL DEFAULT 'cash_balance' CHECK (quota_kind IN ('cash_balance', 'unit_pack', 'subscription_plan')),
  unit text NOT NULL DEFAULT 'CNY' CHECK (char_length(unit) BETWEEN 1 AND 24),
  collector_type text NOT NULL CHECK (collector_type IN (
    'aliyun_bss',
    'volcengine_billing',
    'baidu_bce_billing',
    'tencent_billing',
    'deepseek_official',
    'moonshot_official',
    'openrouter_official',
    'llmrouter_pat',
    'apirouter_admin',
    'custom_http_probe',
    'ledger_deduction',
    'subscription_watch'
  )),
  collector_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  encrypted_credentials text,
  credentials_hint text,
  subject_note text NOT NULL DEFAULT '',
  recharge_url text NOT NULL DEFAULT '',
  warn_threshold numeric(20, 4) NOT NULL DEFAULT 0 CHECK (warn_threshold >= 0),
  critical_threshold numeric(20, 4) NOT NULL DEFAULT 0 CHECK (critical_threshold >= 0),
  warn_runway_days integer NOT NULL DEFAULT 5 CHECK (warn_runway_days >= 0),
  critical_runway_days integer NOT NULL DEFAULT 2 CHECK (critical_runway_days >= 0),
  warn_expiry_days integer NOT NULL DEFAULT 7 CHECK (warn_expiry_days >= 0),
  anchor_balance numeric(20, 4) NOT NULL DEFAULT 0,
  anchor_at timestamptz NOT NULL DEFAULT now(),
  latest_balance numeric(20, 4),
  extra_quota_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  burn_24h numeric(20, 4) NOT NULL DEFAULT 0 CHECK (burn_24h >= 0),
  burn_7d_avg numeric(20, 4) NOT NULL DEFAULT 0 CHECK (burn_7d_avg >= 0),
  cost_24h_currency numeric(20, 4) NOT NULL DEFAULT 0 CHECK (cost_24h_currency >= 0),
  estimated_runway_days numeric(12, 2),
  expires_at timestamptz,
  channels_snapshot_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  health_status text NOT NULL DEFAULT 'unconfigured' CHECK (health_status IN (
    'healthy',
    'warning',
    'critical',
    'sync_error',
    'unconfigured',
    'disabled'
  )),
  consecutive_sync_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_sync_failures >= 0),
  last_synced_at timestamptz,
  last_sync_error text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (category = 'llm' AND subtype = 'llm_model')
    OR (category = 'api_mcp' AND subtype IN ('data_api', 'mcp_server'))
  )
);

CREATE INDEX supplier_accounts_category_risk_idx
  ON supplier_accounts (category, risk_level, health_status, slug);

CREATE TABLE supplier_topup_records (
  id uuid PRIMARY KEY,
  supplier_id uuid NOT NULL REFERENCES supplier_accounts(id) ON DELETE CASCADE,
  action_type text NOT NULL CHECK (action_type IN ('topup', 'pack_purchase', 'calibrate')),
  paid_amount_minor bigint NOT NULL DEFAULT 0 CHECK (paid_amount_minor >= 0),
  paid_currency text NOT NULL DEFAULT 'CNY' CHECK (char_length(paid_currency) BETWEEN 2 AND 10),
  added_quota numeric(20, 4) NOT NULL,
  balance_after numeric(20, 4) NOT NULL,
  new_expires_at timestamptz,
  payment_method text NOT NULL DEFAULT '',
  external_ref text NOT NULL DEFAULT '',
  invoice_status text NOT NULL DEFAULT 'pending' CHECK (invoice_status IN ('pending', 'received', 'na')),
  note text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX supplier_topup_records_supplier_idx
  ON supplier_topup_records (supplier_id, created_at DESC, id DESC);

CREATE INDEX supplier_topup_records_created_idx
  ON supplier_topup_records (created_at DESC, id DESC);

CREATE TABLE supplier_balance_snapshots (
  id bigserial PRIMARY KEY,
  supplier_id uuid NOT NULL REFERENCES supplier_accounts(id) ON DELETE CASCADE,
  balance numeric(20, 4) NOT NULL,
  burn_24h numeric(20, 4) NOT NULL DEFAULT 0,
  health_status text NOT NULL,
  sampled_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX supplier_balance_snapshots_supplier_time_idx
  ON supplier_balance_snapshots (supplier_id, sampled_at DESC, id DESC);

CREATE TABLE supplier_alert_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  recipients text NOT NULL DEFAULT 'ffdeml@gmail.com',
  driver text NOT NULL DEFAULT 'smtp' CHECK (driver IN ('smtp', 'aliyun_directmail', 'resend_api')),
  sender_address text NOT NULL DEFAULT '',
  sender_name text NOT NULL DEFAULT 'UniHub 供货商额度监控',
  driver_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  encrypted_driver_secret text,
  secret_hint text,
  critical_repeat_minutes integer NOT NULL DEFAULT 120 CHECK (critical_repeat_minutes BETWEEN 15 AND 1440),
  warning_repeat_minutes integer NOT NULL DEFAULT 1440 CHECK (warning_repeat_minutes BETWEEN 60 AND 10080),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO supplier_alert_settings (singleton, enabled, recipients)
VALUES (true, true, 'ffdeml@gmail.com')
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE supplier_alert_events (
  id uuid PRIMARY KEY,
  supplier_id uuid NOT NULL REFERENCES supplier_accounts(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('llm', 'api_mcp')),
  subtype text NOT NULL CHECK (subtype IN ('llm_model', 'data_api', 'mcp_server')),
  level text NOT NULL CHECK (level IN ('critical', 'warning', 'sync_error', 'recovered')),
  subject text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'acked', 'resolved')),
  acked_at timestamptz,
  acked_by uuid REFERENCES users(id),
  notification_count integer NOT NULL DEFAULT 0 CHECK (notification_count >= 0),
  last_notified_at timestamptz,
  delivery_status text NOT NULL DEFAULT 'pending',
  delivery_detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE INDEX supplier_alert_events_active_idx
  ON supplier_alert_events (supplier_id, status, created_at DESC);

CREATE INDEX supplier_alert_events_created_idx
  ON supplier_alert_events (created_at DESC, id DESC);
