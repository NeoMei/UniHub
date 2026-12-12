-- Stage 18: Allow purging commerce_versions and route_pricing_versions only inside
-- an explicit transaction deleting a disabled app that has zero orders, subscriptions,
-- credit batches, holds, ledger entries, or cost differences.

CREATE OR REPLACE FUNCTION forbid_version_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('unihub.purging_disabled_app_id', true) = OLD.app_id::text
     AND EXISTS (SELECT 1 FROM apps WHERE id = OLD.app_id AND enabled = false)
     AND NOT EXISTS (SELECT 1 FROM commerce_orders WHERE app_id = OLD.app_id)
     AND NOT EXISTS (SELECT 1 FROM app_subscriptions WHERE app_id = OLD.app_id)
     AND NOT EXISTS (SELECT 1 FROM credit_batches WHERE app_id = OLD.app_id)
     AND NOT EXISTS (SELECT 1 FROM credit_holds WHERE app_id = OLD.app_id)
     AND NOT EXISTS (SELECT 1 FROM credit_ledger_entries WHERE app_id = OLD.app_id)
     AND NOT EXISTS (SELECT 1 FROM platform_cost_differences WHERE app_id = OLD.app_id)
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'published version snapshot is immutable';
END;
$$ LANGUAGE plpgsql;
