-- Packs: sets of presets with their clips (the loops of a genre, a set of sound effects), curated: written by
-- scripts/packs/pack.mjs alone, no API writes them. A row of a pack is a preset and the clip it plays (a preset of
-- several sounds is a row each); a preset is of one pack at most (presets.pack_id), its data and its hash stay (no
-- rehash). Apply once, before the deploy of the code that reads it (the presets and their lists join it):
-- psql "$DATABASE_URL" -f db/migrations/009_packs.sql

CREATE TABLE packs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),  -- its link, ?pack=
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('loops', 'sfx')),
  -- slugs of the closed lists of libs/preset-schema (packs.ts), checked there: a list grows without a migration
  genre text NOT NULL,
  subgenre text NOT NULL,
  description text NOT NULL,
  -- its translations for the pages of the site
  description_es text,
  description_de text,
  -- the cover: of loops a picture or drawn from a color and a text in two lines, of sfx a picture (its key in the
  -- bucket of the covers)
  cover_color text,
  cover_lines text[],
  cover_image text,
  featured boolean NOT NULL DEFAULT false,  -- first in Popular
  hidden boolean NOT NULL DEFAULT false,    -- not listed, not answered
  -- the share of the listeners of its presets who stayed, with the prior of its kind (recompute-scores); NULL: not
  -- counted yet, it ranks with the share of its kind
  score float8,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT packs_cover_check CHECK (
    (kind = 'loops' AND (cover_image IS NOT NULL OR (cover_color IS NOT NULL AND array_length(cover_lines, 1) = 2)))
    OR (kind = 'sfx' AND cover_image IS NOT NULL)
  )
);

-- the pack a preset is of (its card leads there, the score of the pack counts its listeners)
ALTER TABLE presets ADD COLUMN pack_id uuid REFERENCES packs (id) ON DELETE SET NULL;
CREATE INDEX ON presets (pack_id) WHERE pack_id IS NOT NULL;

-- the rows of a pack: a preset and the clip it plays (the cleanup keeps a clip a row names), the script writes them by
-- this key (a sound keeps its preview when its pack is written again)
CREATE TABLE pack_items (
  pack_id uuid NOT NULL REFERENCES packs (id) ON DELETE CASCADE,
  preset_id uuid NOT NULL REFERENCES presets (id) ON DELETE CASCADE,
  clip_id uuid NOT NULL REFERENCES clips (id),
  position int NOT NULL,                     -- its place in the pack, from 0
  title text,                                -- the name of its sound (NULL: the name of the preset)
  role text,                                 -- of loops: Bass, Lead, Pad… (PACK_ROLES; not the category of the preset)
  section text,                              -- of sfx: its group ("Coins and pickups")
  loop boolean NOT NULL DEFAULT false,       -- a sound effect that loops seamlessly
  duration real,                             -- the seconds of a sound effect (of a loop: one round)
  -- the mp3 of the sound played, all optional: its key in the bucket, its seconds, the peaks of its wave
  preview_key text,
  preview_duration real,
  preview_peaks real[],
  PRIMARY KEY (pack_id, preset_id, clip_id)
);

-- the rows of a pack in their order; those that play a clip (a clip updated purges their packs)
CREATE INDEX ON pack_items (pack_id, position);
CREATE INDEX ON pack_items (clip_id);
