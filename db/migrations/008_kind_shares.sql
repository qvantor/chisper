-- The share of listeners who stayed of each kind of presets (the factory ones, those of the community) as
-- recompute-scores counted it last: the rank in Popular of a preset saved since (popularRank of presets.mts), the score
-- of a preset nobody has heard. Apply once, before the deploy of the code that reads it (its Popular lists fail
-- without it; the build before doesn't touch it): psql "$DATABASE_URL" -f db/migrations/008_kind_shares.sql

CREATE TABLE kind_shares (
  factory boolean PRIMARY KEY,
  share float8 NOT NULL
);
