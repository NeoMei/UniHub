-- Wallet total includes manual funds. Each grant and its uses are append-only.
ALTER TABLE cash_ledger_entries DROP CONSTRAINT cash_ledger_entries_entry_type_check;
ALTER TABLE cash_ledger_entries ADD CONSTRAINT cash_ledger_entries_entry_type_check CHECK (entry_type IN (
  'recharge','purchase','upgrade_return','upgrade_return_adjust','original_refund','chargeback_debit','arrears_repay',
  'manual_offline','manual_gift','manual_compensation','manual_reversal'
));
ALTER TABLE commerce_orders ADD COLUMN promotional_minor bigint NOT NULL DEFAULT 0
  CHECK (promotional_minor BETWEEN 0 AND paid_minor);

CREATE TABLE manual_wallet_entries (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES wallet_accounts(account_id),
  operator_id uuid NOT NULL REFERENCES users(id),
  region text NOT NULL,
  currency text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('offline','gift','compensation')),
  delta_minor bigint NOT NULL,
  before_minor bigint NOT NULL CHECK (before_minor >= 0),
  after_minor bigint NOT NULL CHECK (after_minor >= 0 AND after_minor = before_minor + delta_minor),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 300),
  reference text NOT NULL CHECK (char_length(reference) <= 100),
  request_key uuid UNIQUE NOT NULL,
  reversal_of uuid UNIQUE REFERENCES manual_wallet_entries(id),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((region,currency) IN (('cn','CNY'),('us','USD'))),
  CHECK ((reversal_of IS NULL AND delta_minor > 0) OR (reversal_of IS NOT NULL AND delta_minor < 0)),
  CHECK (kind <> 'offline' OR btrim(reference) <> '')
);
CREATE UNIQUE INDEX manual_offline_receipt ON manual_wallet_entries (region,currency,lower(reference))
  WHERE kind='offline' AND reversal_of IS NULL;
CREATE INDEX manual_wallet_history ON manual_wallet_entries (account_id, created_at DESC, id DESC);
CREATE TRIGGER manual_wallet_immutable BEFORE UPDATE OR DELETE ON manual_wallet_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_billing_ledger_mutation();

-- Positive amounts spend a grant. Upgrade returns restore that same grant.
CREATE TABLE manual_wallet_allocations (
  entry_id uuid NOT NULL REFERENCES manual_wallet_entries(id),
  order_id uuid NOT NULL REFERENCES commerce_orders(id),
  event text NOT NULL CHECK (event IN ('purchase','upgrade_return','upgrade_return_adjust')),
  amount_minor bigint NOT NULL CHECK (
    (event='purchase' AND amount_minor>0) OR (event<>'purchase' AND amount_minor<0)
  ),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (entry_id, order_id, event)
);
CREATE INDEX manual_allocations_by_order ON manual_wallet_allocations (order_id);
CREATE TRIGGER manual_allocations_immutable BEFORE UPDATE OR DELETE ON manual_wallet_allocations
  FOR EACH ROW EXECUTE FUNCTION forbid_billing_ledger_mutation();

CREATE VIEW manual_wallet_balances AS
  SELECT e.id, e.account_id, e.kind, e.created_at, e.delta_minor, r.id AS reversal_id,
         (e.delta_minor + coalesce(r.delta_minor,0) -
           coalesce((SELECT sum(a.amount_minor) FROM manual_wallet_allocations a WHERE a.entry_id=e.id),0)
         )::bigint AS remaining_minor
  FROM manual_wallet_entries e LEFT JOIN manual_wallet_entries r ON r.reversal_of=e.id
  WHERE e.reversal_of IS NULL;
