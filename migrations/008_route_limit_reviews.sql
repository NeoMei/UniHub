CREATE TABLE route_limit_reviews (
  difference_id uuid PRIMARY KEY REFERENCES platform_cost_differences(id),
  route_id text NOT NULL CHECK (length(trim(route_id)) > 0),
  marked_by uuid NOT NULL REFERENCES users(id),
  marked_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
