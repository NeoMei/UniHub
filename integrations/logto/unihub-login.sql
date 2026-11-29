-- Apply with psql to the customer-facing Logto tenant on the CN deployment.
\set ON_ERROR_STOP on
BEGIN;
-- An absent or ambiguous target must abort before we touch localized phrases.
SELECT id AS experience_id FROM sign_in_experiences
WHERE tenant_id = 'default' AND id = 'default' FOR UPDATE \gset

UPDATE sign_in_experiences
SET branding = branding || jsonb_build_object(
      'logoUrl', 'https://unihub.quukk.com/assets/unihub-logo-v1.png',
      'darkLogoUrl', 'https://unihub.quukk.com/assets/unihub-logo-v1.png',
      'favicon', 'https://unihub.quukk.com/assets/unihub-icon-v1.png',
      'darkFavicon', 'https://unihub.quukk.com/assets/unihub-icon-v1.png'
    ),
    color = color || '{"primaryColor":"#087F8C"}'::jsonb,
    unknown_session_redirect_url = 'https://unihub.quukk.com/'
WHERE tenant_id = 'default' AND id = :'experience_id';

INSERT INTO custom_phrases (tenant_id, id, language_tag, translation)
VALUES ('default', 'unihub-login-zh-cn', 'zh-CN',
        '{"description":{"sign_in_to_your_account":"登录 UniHub","create_your_account":"注册 UniHub 账号"}}'::jsonb)
ON CONFLICT (tenant_id, language_tag) DO UPDATE
SET translation = jsonb_set(custom_phrases.translation, '{description}',
    coalesce(custom_phrases.translation->'description', '{}'::jsonb) || (excluded.translation->'description'));
COMMIT;
