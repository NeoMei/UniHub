-- Run on the shared Logto database with psql -X -v ON_ERROR_STOP=1.
-- The default is a rehearsal. Pass -v apply=1 to persist the configuration.
BEGIN;
DO $setup$
DECLARE
  app_id constant text := 'unihub-logto-console';
  connector_key constant text := 'unihub-operator';
  issuer constant text := 'https://auth.quukk.com/oidc';
  callback constant text := 'https://unihub.quukk.com/auth/callback/unihub-operator';
  client_metadata jsonb := jsonb_build_object('redirectUris', jsonb_build_array(callback));
  connector_metadata jsonb := jsonb_build_object('target',connector_key,'name',
    jsonb_build_object('en','UniHub','zh-CN','UniHub'));
  client_key text;
  connector_config jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('unihub-logto-console'));
  PERFORM 1 FROM sign_in_experiences WHERE tenant_id='admin' AND sign_in_mode='SignIn' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected an existing sign-in-only management tenant'; END IF;

  IF NOT EXISTS (SELECT FROM applications WHERE tenant_id='default' AND id=app_id) THEN
    client_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO applications (tenant_id,id,name,type,secret,oidc_client_metadata)
      VALUES ('default',app_id,'UniHub · Logto 管理控制台','Traditional',client_key,client_metadata);
    INSERT INTO application_secrets (tenant_id,application_id,name,value)
      VALUES ('default',app_id,'UniHub console federation',client_key);
  END IF;

  SELECT s.value INTO STRICT client_key FROM application_secrets s JOIN applications a
    ON a.tenant_id=s.tenant_id AND a.id=s.application_id
    WHERE a.tenant_id='default' AND a.id=app_id AND a.type='Traditional'
      AND a.name='UniHub · Logto 管理控制台' AND a.oidc_client_metadata=client_metadata
      AND s.name='UniHub console federation' AND (s.expires_at IS NULL OR s.expires_at>now());

  connector_config := jsonb_build_object(
    'authorizationEndpoint',issuer || '/auth','tokenEndpoint',issuer || '/token',
    'clientId',app_id,'clientSecret',client_key,'scope','openid',
    'tokenEndpointAuthMethod','client_secret_basic',
    'idTokenVerificationConfig',jsonb_build_object('issuer',issuer,'jwksUri',issuer || '/jwks',
      'algorithms',jsonb_build_array('ES384')));
  IF NOT EXISTS (SELECT FROM connectors WHERE tenant_id='admin' AND id=connector_key) THEN
    IF EXISTS (SELECT FROM connectors WHERE tenant_id='admin' AND metadata->>'target'=connector_key)
      THEN RAISE EXCEPTION 'Connector target already in use'; END IF;
    INSERT INTO connectors (tenant_id,id,connector_id,config,metadata)
      VALUES ('admin',connector_key,'oidc',connector_config,connector_metadata);
  END IF;
  IF NOT EXISTS (SELECT FROM connectors WHERE tenant_id='admin' AND id=connector_key
    AND connector_id='oidc' AND metadata=connector_metadata AND config=connector_config
    AND NOT sync_profile AND NOT enable_token_storage) THEN
    RAISE EXCEPTION 'Existing management connector differs from expected configuration';
  END IF;
  UPDATE sign_in_experiences SET social_sign_in_connector_targets =
    social_sign_in_connector_targets || jsonb_build_array(connector_key)
    WHERE tenant_id='admin' AND NOT social_sign_in_connector_targets ? connector_key;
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
