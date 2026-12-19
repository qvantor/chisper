-- The unique keys of before 012_private.sql: a name and a sound unique among all the presets, notes among all the clips.
-- The partial indexes of 012 hold them now (among the public rows, among those of each account). Apply once, after the
-- deploy of the code of 012 (the code of before saves by them):
-- psql "$DATABASE_URL" -1 -f db/migrations/013_private_unique.sql
--
-- Until then a private preset whose name or sound a public one has, or a private clip whose notes a public one has, is
-- refused: a row of the whole table holds them still.

DROP INDEX presets_name_key;
ALTER TABLE presets DROP CONSTRAINT presets_hash_key;
ALTER TABLE clips DROP CONSTRAINT clips_hash_key;
