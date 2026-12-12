-- Stage 21: Add 'aistudio_daily_quota' collector type for Baidu AI Studio daily auto-reset PaddleOCR quota + Token liveness check.

DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    WHERE t.relname = 'supplier_accounts'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%collector_type%'
  LOOP
    EXECUTE format('ALTER TABLE supplier_accounts DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE supplier_accounts
  ADD CONSTRAINT supplier_accounts_collector_type_check
  CHECK (collector_type IN (
    'aliyun_bss',
    'volcengine_billing',
    'baidu_bce_billing',
    'aistudio_daily_quota',
    'tencent_billing',
    'deepseek_official',
    'moonshot_official',
    'zhipu_official',
    'openrouter_official',
    'llmrouter_pat',
    'apirouter_admin',
    'custom_http_probe',
    'ledger_deduction',
    'subscription_watch'
  ));
