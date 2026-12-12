-- Stage 19: Optional embedded center avatar / logo for partner referral QR codes.

ALTER TABLE affiliate_partners
  ADD COLUMN IF NOT EXISTS qr_avatar_bytes bytea,
  ADD COLUMN IF NOT EXISTS qr_avatar_content_type text CHECK (qr_avatar_content_type IN ('image/png', 'image/jpeg'));

ALTER TABLE affiliate_partners
  DROP CONSTRAINT IF EXISTS affiliate_partners_qr_avatar_pair_chk;

ALTER TABLE affiliate_partners
  ADD CONSTRAINT affiliate_partners_qr_avatar_pair_chk
  CHECK ((qr_avatar_bytes IS NULL) = (qr_avatar_content_type IS NULL));
