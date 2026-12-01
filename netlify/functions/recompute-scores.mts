import type { Config } from '@netlify/functions';
import { db } from '../utils/db';
import { envNumber } from '../utils/env';

// the score is the share of listeners who stayed: a listener is an IP (an IPv6 /64, see ipKey) that played the preset
// for USAGE_LISTEN_SECONDS, a stay is playing it for USAGE_STAY_SECONDS, both without switching to another one (see
// usage). A share, not a count: presets of the top get most listeners (they open on start and with ◀ ▶), more
// listeners only make their share surer, a preset found in the list gets there with listeners who stay. Not counted:
// the preset opened on start (the client doesn't send it, its listeners didn't choose it) and the author's own
// presets (usage doesn't store them). Over the last 60 days (cleanup deletes the listens before), the listens and stays
// weighted with a half-life of HALF_LIFE_DAYS since their last day: the presets change little, a short one only left
// fewer listeners to a score
// score: (stays + prior × the share of its kind) / (listens + prior), the kinds the factory presets and those of the
// community: a preset never heard has the share of its kind, one with few listeners stays near it; prior is
// SCORE_PRIOR_LISTENERS. Every visible preset has a score: the sort `popular` ranks them all by it (the featured first)
// the share of a kind, of the site: the share of its presets, each weighs as at most `prior` listeners. The top gets
// most listeners, with all of them the average would be the top's own one: its lower part would fall below it and out
// of the top, the average would rise to the rest, and so on until a single preset is left
// kind_shares: the share of each kind as counted last, the rank in popular of a preset saved since (presets.mts)
// unique_users: the listeners who stayed. Until MIN_UNIQUE_USERS of them (quarantine) the listens of a preset can only
// lower its score under the share of its kind, never raise it over (one listener doesn't put a preset up); with them
// it qualifies (qualified_at: cleanup keeps it)
// popular: at least POPULAR_MIN_USERS listeners who stayed and a share not below the site's share (the top)
const HALF_LIFE_DAYS = 30;

export default async () => {
  const minUniqueUsers = envNumber('MIN_UNIQUE_USERS', 2);
  const popularMinUsers = envNumber('POPULAR_MIN_USERS', 10);
  const prior = envNumber('SCORE_PRIOR_LISTENERS', 30);
  await db().begin(async (sql) => {
    await sql`DELETE FROM preset_scores`;
    await sql`DELETE FROM kind_shares`;
    // the shares are rounded quotients (numeric), the share of a preset is compared with the site's with a
    // tolerance: exactly the average counts. A kind without listens takes the share of the site; no listens at all,
    // no scores (and no shares of the kinds). The share of each kind is kept (kind_shares): the score of a preset
    // nobody has heard (its posterior: prior × the share / prior, exact in numeric), the rank of one saved since
    await sql`
      WITH weighted AS (
        SELECT preset_id,
          power(0.5, (current_date - heard) / ${HALF_LIFE_DAYS}::numeric) AS listen,
          CASE WHEN stayed > current_date - 60
            THEN power(0.5, (current_date - stayed) / ${HALF_LIFE_DAYS}::numeric) END AS stay
        FROM listens
        WHERE heard > current_date - 60
      ), totals AS (
        SELECT preset_id, count(stay) AS votes, COALESCE(SUM(stay), 0) AS stayed, SUM(listen) AS heard
        FROM weighted
        GROUP BY preset_id
      ), capped AS (
        SELECT p.factory, t.stayed, t.heard, LEAST(t.heard, ${prior}::numeric) AS weight
        FROM totals t JOIN presets p ON p.id = t.preset_id
        WHERE NOT p.hidden
      ), site AS (
        SELECT SUM(weight * stayed / heard) / SUM(weight) AS share FROM capped
      ), kinds AS (
        SELECT factory, SUM(weight * stayed / heard) / SUM(weight) AS share FROM capped GROUP BY factory
      ), each_kind AS (
        SELECT v.factory, COALESCE(k.share, site.share) AS share
        FROM (VALUES (false), (true)) v(factory) CROSS JOIN site LEFT JOIN kinds k ON k.factory = v.factory
        WHERE site.share IS NOT NULL
      ), kept AS (
        INSERT INTO kind_shares (factory, share) SELECT factory, share FROM each_kind
      ), shares AS (
        SELECT p.id, COALESCE(t.votes, 0) AS votes, t.stayed, t.heard, site.share AS site_share, e.share AS kind_share
        FROM presets p CROSS JOIN site
          JOIN each_kind e ON e.factory = p.factory
          LEFT JOIN totals t ON t.preset_id = p.id
        WHERE NOT p.hidden
      ), posteriors AS (
        SELECT *, (COALESCE(stayed, 0) + ${prior}::numeric * kind_share) / (COALESCE(heard, 0) + ${prior}::numeric)
          AS posterior
        FROM shares
      )
      INSERT INTO preset_scores (preset_id, score, unique_users, popular)
      SELECT id,
        CASE WHEN votes >= ${minUniqueUsers} THEN posterior ELSE LEAST(posterior, kind_share) END,
        votes,
        votes >= ${popularMinUsers} AND stayed / heard >= site_share - 1e-12
      FROM posteriors`;
    await sql`
      UPDATE presets SET qualified_at = now()
      WHERE qualified_at IS NULL
        AND id IN (SELECT preset_id FROM preset_scores WHERE unique_users >= ${minUniqueUsers})`;
  });
};

// the weights change once a day, the interval only delays new listens (and leaving quarantine);
// changing it requires a deploy
export const config: Config = {
  schedule: '*/30 * * * *',
};
