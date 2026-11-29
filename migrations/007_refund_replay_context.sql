ALTER TABLE refund_requests
  ADD COLUMN refunded_before_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_before_minor >= 0);
