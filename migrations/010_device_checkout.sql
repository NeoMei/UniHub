ALTER TABLE commerce_orders ADD COLUMN device_checkout_key uuid;
CREATE UNIQUE INDEX commerce_orders_device_retry
  ON commerce_orders (account_id, buyer_user_id, app_id, device_checkout_key)
  WHERE device_checkout_key IS NOT NULL;

ALTER TABLE payment_orders
  ADD COLUMN device_app_id uuid REFERENCES apps(id),
  ADD COLUMN device_topup_key uuid,
  ADD COLUMN device_qr_session jsonb,
  ADD CHECK ((device_app_id IS NULL) = (device_topup_key IS NULL));
CREATE UNIQUE INDEX payment_orders_device_retry
  ON payment_orders (account_id, initiator_user_id, device_app_id, device_topup_key)
  WHERE device_topup_key IS NOT NULL;
