ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS portal_checkout_key uuid;
CREATE UNIQUE INDEX IF NOT EXISTS commerce_orders_portal_retry
  ON commerce_orders (account_id, buyer_user_id, app_id, portal_checkout_key)
  WHERE portal_checkout_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS commerce_orders_recent_credit_pack_idx
  ON commerce_orders (account_id, buyer_user_id, app_id, card_tier_id, created_at DESC)
  WHERE order_type = 'credit_pack';
