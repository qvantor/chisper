-- Accounts (Better Auth, netlify/utils/auth.ts): its four tables under our names (`user` is a reserved word), their
-- columns as its schema has them for these options (the generate command of its CLI, 1.7.30), and what we add to it:
-- a session keeps the sha256 of its token (auth-adapter.ts) and neither an IP nor a user agent, an account no token
-- of Google, a preset and a clip saved under a sign-in are their user's (deleted with the account). The limits of a
-- sign-in are counted in auth_attempts. Apply once, before the deploy of the code that reads them:
-- psql "$DATABASE_URL" -1 -f db/migrations/011_auth.sql
--
-- Everyone out at once (a leaked secret, a leaked dump): a new BETTER_AUTH_SECRET in the Production context of
-- Netlify (`openssl rand -base64 48`: the cookies of every session stop verifying, the codes being sent stop
-- matching), a deploy (a function reads it as it starts), then
--   psql "$DATABASE_URL" -c 'DELETE FROM sessions; DELETE FROM verifications;'
-- Every user signs in again, their accounts, presets and clips stay.

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the name of a Google account, empty for a sign-in by email
  name text NOT NULL DEFAULT '',
  -- in lower case, as Better Auth writes it
  email text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  -- the picture of a Google account is not kept (a hook writes NULL)
  image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- the sha256 (hex) of the token of the cookie: a dump signs no one in
  token text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- of Better Auth's schema, never written: IPs are only salted hashes here
  ip_address text,
  user_agent text,
  -- how it signed in: the account window shows it
  method text CHECK (method IN ('email', 'google')),
  CHECK (ip_address IS NULL AND user_agent IS NULL)
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- a sign-in with Google (an account by email has none): no token of it is kept
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id),
  CHECK (access_token IS NULL AND refresh_token IS NULL AND id_token IS NULL AND password IS NULL)
);
CREATE INDEX accounts_user_id_idx ON accounts (user_id);

-- the codes sent by email and the states of the sign-ins with Google: an identifier and a code as HMACs by the secret
CREATE TABLE verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verifications_identifier_idx ON verifications (identifier);
CREATE INDEX verifications_expires_at_idx ON verifications (expires_at);

-- an attempt of a sign-in by a key (auth-limits.ts): an address or an IP, as a salted hash; a day of them is kept
CREATE TABLE auth_attempts (
  kind text NOT NULL CHECK (kind IN ('email', 'send', 'check', 'google')),
  key_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_attempts_key_idx ON auth_attempts (kind, key_hash, created_at);
CREATE INDEX auth_attempts_created_at_idx ON auth_attempts (created_at);

-- the user a preset or a clip was saved by (none: saved without a sign-in, or before accounts); the account takes them
-- with it (but a clip a pack or a preset of another plays: the deletion leaves it of no one first, auth.ts)
ALTER TABLE presets ADD COLUMN owner_id uuid REFERENCES users (id) ON DELETE CASCADE;
CREATE INDEX presets_owner_id_idx ON presets (owner_id) WHERE owner_id IS NOT NULL;
ALTER TABLE clips ADD COLUMN owner_id uuid REFERENCES users (id) ON DELETE CASCADE;
CREATE INDEX clips_owner_id_idx ON clips (owner_id) WHERE owner_id IS NOT NULL;
