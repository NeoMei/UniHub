CREATE TABLE enterprise_groups (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  parent_id uuid,
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  PRIMARY KEY (account_id, id),
  FOREIGN KEY (account_id, parent_id) REFERENCES enterprise_groups(account_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX enterprise_group_root_name ON enterprise_groups (account_id, lower(name)) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX enterprise_group_child_name ON enterprise_groups (account_id, parent_id, lower(name)) WHERE parent_id IS NOT NULL;

CREATE TABLE enterprise_group_members (
  account_id uuid NOT NULL,
  group_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (account_id, group_id, user_id),
  FOREIGN KEY (account_id, group_id) REFERENCES enterprise_groups(account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, user_id) REFERENCES enterprise_members(account_id, user_id) ON DELETE CASCADE
);

CREATE INDEX enterprise_group_members_by_user ON enterprise_group_members (account_id, user_id);
