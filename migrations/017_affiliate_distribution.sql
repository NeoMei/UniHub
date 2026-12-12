-- Stage 17: Affiliate distribution system (10% personal cash recharge commission,
-- 7-day settlement freeze, refund clawback & arrears offset, >= 50 CNY withdrawal).

CREATE TABLE affiliate_partners (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  referral_code text NOT NULL UNIQUE CHECK (referral_code ~ '^[A-Z0-9]{6,16}$'),
  commission_rate_bps integer NOT NULL DEFAULT 1000 CHECK (commission_rate_bps BETWEEN 0 AND 10000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  default_payout_channel text CHECK (default_payout_channel IN ('wechat', 'alipay')),
  region text NOT NULL CHECK (region IN ('cn', 'us')),
  currency text NOT NULL CHECK ((region, currency) IN (('cn', 'CNY'), ('us', 'USD'))),
  pending_minor bigint NOT NULL DEFAULT 0 CHECK (pending_minor >= 0),
  available_minor bigint NOT NULL DEFAULT 0 CHECK (available_minor >= 0),
  withdrawing_minor bigint NOT NULL DEFAULT 0 CHECK (withdrawing_minor >= 0),
  arrears_minor bigint NOT NULL DEFAULT 0 CHECK (arrears_minor >= 0),
  settled_earned_minor bigint NOT NULL DEFAULT 0 CHECK (settled_earned_minor >= 0),
  clawed_back_minor bigint NOT NULL DEFAULT 0 CHECK (clawed_back_minor >= 0),
  total_withdrawn_minor bigint NOT NULL DEFAULT 0 CHECK (total_withdrawn_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE affiliate_payout_methods (
  partner_id uuid NOT NULL REFERENCES affiliate_partners(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('wechat', 'alipay')),
  recipient_name text NOT NULL CHECK (char_length(recipient_name) BETWEEN 1 AND 80),
  account_identifier text NOT NULL CHECK (char_length(account_identifier) BETWEEN 1 AND 160),
  qr_image_bytes bytea,
  qr_content_type text CHECK (qr_content_type IN ('image/png', 'image/jpeg')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (partner_id, channel),
  CHECK ((qr_image_bytes IS NULL) = (qr_content_type IS NULL)),
  CHECK (channel <> 'wechat' OR qr_image_bytes IS NOT NULL)
);

CREATE TABLE affiliate_referrals (
  referred_user_id uuid PRIMARY KEY REFERENCES users(id),
  partner_id uuid NOT NULL REFERENCES affiliate_partners(id),
  partner_user_id uuid NOT NULL REFERENCES users(id),
  referral_code_used text NOT NULL,
  attribution_source text NOT NULL CHECK (attribution_source IN ('link_cookie', 'web_register', 'device_register')),
  bound_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referred_user_id <> partner_user_id)
);

CREATE INDEX affiliate_referrals_partner_idx
  ON affiliate_referrals (partner_id, bound_at DESC);

CREATE TABLE affiliate_commissions (
  id uuid PRIMARY KEY,
  payment_order_id uuid NOT NULL UNIQUE REFERENCES payment_orders(id),
  partner_id uuid NOT NULL REFERENCES affiliate_partners(id),
  referred_user_id uuid NOT NULL REFERENCES users(id),
  payer_account_id uuid NOT NULL REFERENCES accounts(id),
  region text NOT NULL CHECK (region IN ('cn', 'us')),
  currency text NOT NULL CHECK ((region, currency) IN (('cn', 'CNY'), ('us', 'USD'))),
  rate_bps integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  paid_base_minor bigint NOT NULL CHECK (paid_base_minor > 0),
  refunded_base_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_base_minor >= 0 AND refunded_base_minor <= paid_base_minor),
  initial_commission_minor bigint NOT NULL CHECK (initial_commission_minor > 0),
  effective_commission_minor bigint NOT NULL CHECK (effective_commission_minor >= 0),
  reversed_commission_minor bigint NOT NULL DEFAULT 0 CHECK (reversed_commission_minor >= 0),
  status text NOT NULL CHECK (status IN ('pending', 'settled', 'partially_reversed', 'reversed')),
  settle_after timestamptz NOT NULL,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (initial_commission_minor = effective_commission_minor + reversed_commission_minor)
);

CREATE INDEX affiliate_commissions_due_idx
  ON affiliate_commissions (settle_after ASC, id ASC)
  WHERE status = 'pending';

CREATE INDEX affiliate_commissions_partner_idx
  ON affiliate_commissions (partner_id, created_at DESC, id DESC);

CREATE TABLE affiliate_withdrawals (
  id uuid PRIMARY KEY,
  withdrawal_no text NOT NULL UNIQUE,
  partner_id uuid NOT NULL REFERENCES affiliate_partners(id),
  region text NOT NULL CHECK (region IN ('cn', 'us')),
  currency text NOT NULL CHECK ((region, currency) IN (('cn', 'CNY'), ('us', 'USD'))),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 5000),
  payout_channel text NOT NULL CHECK (payout_channel IN ('wechat', 'alipay')),
  snapshot_recipient_name text NOT NULL,
  snapshot_account_identifier text NOT NULL,
  snapshot_qr_image_bytes bytea,
  snapshot_qr_content_type text CHECK (snapshot_qr_content_type IN ('image/png', 'image/jpeg')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'rejected')),
  payout_reference text,
  admin_note text,
  processed_by uuid REFERENCES users(id),
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((snapshot_qr_image_bytes IS NULL) = (snapshot_qr_content_type IS NULL)),
  CHECK (payout_channel <> 'wechat' OR snapshot_qr_image_bytes IS NOT NULL)
);

CREATE UNIQUE INDEX affiliate_withdrawals_one_pending_idx
  ON affiliate_withdrawals (partner_id)
  WHERE status = 'pending';

CREATE INDEX affiliate_withdrawals_status_idx
  ON affiliate_withdrawals (status, created_at DESC, id DESC);

CREATE TABLE affiliate_ledger_entries (
  id uuid PRIMARY KEY,
  partner_id uuid NOT NULL REFERENCES affiliate_partners(id),
  region text NOT NULL CHECK (region IN ('cn', 'us')),
  currency text NOT NULL CHECK ((region, currency) IN (('cn', 'CNY'), ('us', 'USD'))),
  entry_type text NOT NULL CHECK (entry_type IN (
    'commission_settle',
    'commission_clawback',
    'withdrawal_lock',
    'withdrawal_paid',
    'withdrawal_reject'
  )),
  delta_minor bigint NOT NULL,
  available_after_minor bigint NOT NULL CHECK (available_after_minor >= 0),
  withdrawing_after_minor bigint NOT NULL CHECK (withdrawing_after_minor >= 0),
  arrears_after_minor bigint NOT NULL CHECK (arrears_after_minor >= 0),
  ref_type text NOT NULL,
  ref_id uuid NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX affiliate_ledger_partner_idx
  ON affiliate_ledger_entries (partner_id, created_at DESC, id DESC);

CREATE TRIGGER trg_affiliate_ledger_immutable
  BEFORE UPDATE OR DELETE ON affiliate_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_billing_ledger_mutation();
