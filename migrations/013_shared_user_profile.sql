ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_bytes bytea;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_content_type text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_version bigint NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name_customized boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_updated_at timestamptz NOT NULL DEFAULT statement_timestamp();
ALTER TABLE users ADD CONSTRAINT users_avatar_content_type CHECK (avatar_content_type IN ('image/png', 'image/jpeg'));
ALTER TABLE users ADD CONSTRAINT users_avatar_size CHECK (avatar_bytes IS NULL OR octet_length(avatar_bytes) BETWEEN 1 AND 524288);
ALTER TABLE users ADD CONSTRAINT users_avatar_complete CHECK ((avatar_bytes IS NULL) = (avatar_content_type IS NULL));
ALTER TABLE device_authorizations ADD COLUMN IF NOT EXISTS profile_sharing boolean;

CREATE TABLE device_profile_grants (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  authorized_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (user_id, app_id)
);
