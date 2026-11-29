ALTER TABLE refund_requests
  ADD COLUMN next_poll_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN poll_attempts integer NOT NULL DEFAULT 0 CHECK (poll_attempts >= 0);

ALTER TABLE refund_requests DROP CONSTRAINT refund_requests_status_check;
ALTER TABLE refund_requests
  ADD CONSTRAINT refund_requests_status_check
  CHECK (status IN ('processing', 'abnormal', 'succeeded', 'failed'));

CREATE INDEX refund_requests_due
  ON refund_requests (next_poll_at, created_at, id)
  WHERE status IN ('processing', 'abnormal');
