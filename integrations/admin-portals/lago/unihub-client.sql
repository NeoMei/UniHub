-- Public PKCE client and dedicated API audience for the Lago console.
-- The default is a rollback rehearsal; psql -v apply=1 persists the configuration.
BEGIN;
DO $setup$
DECLARE
  client constant text := 'unihub-lago-console';
  origin constant text := 'https://unihub.quukk.com';
  audience constant text := 'https://unihub.quukk.com/paylab/api';
  allowed_redirect jsonb := jsonb_build_object('redirectUris',jsonb_build_array(origin || '/paylab/auth/unihub/callback'));
  allowed_origin jsonb := jsonb_build_object('corsAllowedOrigins',jsonb_build_array(origin));
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(client));
  IF NOT EXISTS (SELECT FROM applications WHERE tenant_id='default' AND id=client) THEN
    INSERT INTO applications (tenant_id,id,name,type,secret,oidc_client_metadata,custom_client_metadata)
      VALUES ('default',client,'UniHub · Lago 账单后台','SPA',replace(gen_random_uuid()::text,'-',''),allowed_redirect,allowed_origin);
  END IF;
  IF NOT EXISTS (SELECT FROM applications WHERE tenant_id='default' AND id=client AND type='SPA'
    AND name='UniHub · Lago 账单后台' AND oidc_client_metadata=allowed_redirect AND custom_client_metadata=allowed_origin)
    THEN RAISE EXCEPTION 'Existing client differs from expected public client'; END IF;
  IF NOT EXISTS (SELECT FROM resources WHERE tenant_id='default' AND indicator=audience) THEN
    INSERT INTO resources (tenant_id,id,name,indicator,access_token_ttl)
      VALUES ('default','unihub-lago-api','UniHub · Lago 账单后台',audience,300);
  END IF;
  IF NOT EXISTS (SELECT FROM resources WHERE tenant_id='default' AND indicator=audience
    AND id='unihub-lago-api' AND access_token_ttl=300 AND NOT is_default)
    THEN RAISE EXCEPTION 'Existing Lago audience differs from expected resource'; END IF;
END
$setup$;
\if :{?apply}
  \if :apply
    COMMIT;
  \else
    ROLLBACK;
  \endif
\else
  ROLLBACK;
\endif
