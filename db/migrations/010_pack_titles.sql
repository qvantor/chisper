-- The title of the page of a pack on the site in each language (its h1 and its <title>: the words it is searched by;
-- the name stays English, as the synth shows it), written by scripts/packs/pack.mjs from `title` of its file. NULL: a
-- pack written before them, its pages have its name. Apply once, before the deploy of the code that writes and reads
-- them: psql "$DATABASE_URL" -f db/migrations/010_pack_titles.sql

ALTER TABLE packs
  ADD COLUMN title text CHECK (length(title) BETWEEN 1 AND 80),
  ADD COLUMN title_es text CHECK (length(title_es) BETWEEN 1 AND 80),
  ADD COLUMN title_de text CHECK (length(title_de) BETWEEN 1 AND 80);
