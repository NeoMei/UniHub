ALTER TABLE enterprise_members
  ADD COLUMN access_tier text NOT NULL DEFAULT 'paid' CHECK (access_tier IN ('free', 'paid'));
ALTER TABLE enterprise_invites
  ADD COLUMN access_tier text NOT NULL DEFAULT 'paid' CHECK (access_tier IN ('free', 'paid'));
