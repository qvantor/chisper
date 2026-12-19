-- Private presets and clips of an account, the Favorites of an account. Apply once, before the deploy of the code that
-- reads them: psql "$DATABASE_URL" -1 -f db/migrations/012_private.sql
-- then 013_private_unique.sql once that code is live. The unique keys of before stay until then: the code of before
-- saves by ON CONFLICT (hash), which only a unique index of the whole table answers (without it every save of a preset
-- or a clip failed while the deploy built, and after a rollback); the code of now finds them too (ON CONFLICT (hash)
-- WHERE NOT private: a unique index of the whole table holds that part of it).
--
-- A private preset or clip opens for its owner alone: to anyone else it is as a deleted one (no list, no search, no
-- link, no pack, no Favorites nor Recent of another). Only a row of an account is private (a guest's is public), or a
-- hidden preset of the site an account left private (its deletion keeps it: utils/auth.ts; shown again, a public one).

ALTER TABLE presets ADD COLUMN private boolean NOT NULL DEFAULT false;
ALTER TABLE presets ADD CONSTRAINT presets_private_owner_check CHECK (NOT private OR owner_id IS NOT NULL OR hidden);
ALTER TABLE clips ADD COLUMN private boolean NOT NULL DEFAULT false;
ALTER TABLE clips ADD CONSTRAINT clips_private_owner_check CHECK (NOT private OR owner_id IS NOT NULL);

-- a public name is unique among the public presets (a hidden one keeps its own: shown again, it has it), any name among
-- the presets of its owner (a private one only has to differ from the other presets of its account); case-insensitive,
-- as 003_unique_names.sql made it (its presets_name_key goes in 013_private_unique.sql)
CREATE UNIQUE INDEX presets_public_name_key ON presets (lower(name)) WHERE NOT private;
CREATE UNIQUE INDEX presets_owner_name_key ON presets (owner_id, lower(name)) WHERE owner_id IS NOT NULL;

-- the same sound or notes (their hash) are one row among the public ones (a hidden preset too) and one among the rows
-- of each account: a private row of an account keeps no one else from saving them (the unique hashes of
-- 001_presets.sql and 006_clips.sql give way: in 013_private_unique.sql)
CREATE UNIQUE INDEX presets_public_hash_key ON presets (hash) WHERE NOT private;
CREATE UNIQUE INDEX presets_owner_hash_key ON presets (owner_id, hash) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX clips_public_hash_key ON clips (hash) WHERE NOT private;
CREATE UNIQUE INDEX clips_owner_hash_key ON clips (owner_id, hash) WHERE owner_id IS NOT NULL;

-- the Favorites of an account (a guest's stay in the browser); gone with the account or the preset
CREATE TABLE favorites (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  preset_id uuid NOT NULL REFERENCES presets (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, preset_id)
);
CREATE INDEX favorites_preset_id_idx ON favorites (preset_id);
