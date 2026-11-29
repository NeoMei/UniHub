ALTER TABLE wallet_accounts
  ADD COLUMN refund_pending_minor bigint NOT NULL DEFAULT 0 CHECK (refund_pending_minor >= 0);

CREATE TABLE refund_requests (
  id uuid PRIMARY KEY,
  payment_order_id uuid NOT NULL REFERENCES payment_orders(id),
  account_id uuid NOT NULL REFERENCES wallet_accounts(account_id),
  provider text NOT NULL CHECK (provider IN ('wechat', 'alipay', 'stripe')),
  provider_trade_no text NOT NULL,
  request_no text NOT NULL,
  idempotency_key text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL CHECK (status IN ('processing', 'succeeded', 'failed')),
  provider_refund_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_order_id, idempotency_key),
  UNIQUE (provider, request_no)
);

CREATE INDEX refund_requests_processing
  ON refund_requests (created_at, id) WHERE status = 'processing';
