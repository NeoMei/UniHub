-- Install in the AgentWiki database. Grant only EXECUTE to the local UniHub login service.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
CREATE SCHEMA IF NOT EXISTS unihub_login;
REVOKE ALL ON SCHEMA unihub_login FROM PUBLIC;
CREATE TABLE IF NOT EXISTS unihub_login.migration_start (
  singleton boolean PRIMARY KEY CHECK (singleton),
  started_at timestamptz NOT NULL
);
INSERT INTO unihub_login.migration_start VALUES (true, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION unihub_login.verify_human(login_email text, login_password text)
RETURNS TABLE ("localId" text, name text, version integer)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT u.id, u.name, u."authVersion"
  FROM public."User" u
  WHERE u.email = login_email AND u.type = 'human' AND u."deletedAt" IS NULL
    AND u."createdAt" <= (SELECT started_at AT TIME ZONE 'UTC' FROM unihub_login.migration_start)
    AND u."lockedAt" IS NULL AND NOT u."mustChangePassword"
    AND CASE WHEN left(u.password, 4) IN ('$2a$', '$2b$') THEN
      public.crypt(login_password, '$2a$' || substr(u.password, 5)) = '$2a$' || substr(u.password, 5)
    ELSE false END;
$$;
REVOKE ALL ON FUNCTION unihub_login.verify_human(text,text) FROM PUBLIC;
GRANT USAGE ON SCHEMA unihub_login TO :"login_role";
GRANT EXECUTE ON FUNCTION unihub_login.verify_human(text,text) TO :"login_role";
CREATE OR REPLACE FUNCTION unihub_login.is_current(local_id text, login_email text, expected_version integer)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT FROM public."User" u WHERE u.id = local_id AND u.email = login_email
    AND u."authVersion" = expected_version AND u.type = 'human' AND u."deletedAt" IS NULL
    AND u."lockedAt" IS NULL AND NOT u."mustChangePassword");
$$;
REVOKE ALL ON FUNCTION unihub_login.is_current(text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION unihub_login.is_current(text,text,integer) TO :"login_role";
COMMIT;
