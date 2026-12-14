import recomputeScores, { config } from '../functions/recompute-scores.mjs';
import { createFakeSql } from './fake-sql';

const mockSql = createFakeSql();
jest.mock('../utils/db', () => ({ db: () => mockSql.sql }));

beforeEach(() => {
  mockSql.reset();
});

afterEach(() => {
  delete process.env.MIN_UNIQUE_USERS;
  delete process.env.POPULAR_MIN_USERS;
  delete process.env.SCORE_PRIOR_LISTENERS;
});

it('runs every 30 minutes', () => {
  expect(config.schedule).toBe('*/30 * * * *');
});

// a run: its score query, the query that qualifies the presets and the one of the scores of the packs
const run = async () => {
  await recomputeScores();
  const [, , insert, qualify, packs] = mockSql.queries;
  return { insert, qualify, packs };
};
// the values of the score query: the half-life (twice), the prior (three times), the minimum of listeners who stayed,
// the popular minimum (the query that qualifies has the minimum of listeners who stayed)
const values = ({ prior = 30, popularMin = 10, min = 2 } = {}) => [
  30,
  30,
  prior,
  prior,
  prior,
  min,
  popularMin,
];

it('rebuilds the scores and the shares of the kinds, qualifies the presets, scores the packs in one transaction', async () => {
  await recomputeScores();
  const [clear, clearKinds, insert, qualify, packs] = mockSql.queries;
  expect(mockSql.queries).toHaveLength(5);
  expect(mockSql.queries.every(({ transaction }) => transaction)).toBe(true);

  expect(clear.text).toBe('DELETE FROM preset_scores');
  expect(clearKinds.text).toBe('DELETE FROM kind_shares');

  expect(insert.text).toMatch(/^WITH weighted AS \(/);
  expect(insert.text).toContain(
    'INSERT INTO preset_scores (preset_id, score, unique_users, popular) SELECT id,'
  );
  expect(insert.values).toEqual(values());

  expect(qualify.text).toContain('UPDATE presets SET qualified_at = now()');
  expect(qualify.values).toEqual([2]);

  expect(packs.text).toMatch(/^WITH weighted AS \(.* UPDATE packs pk SET score = /);
  // the half-life (twice), the prior (twice), the minimum of listeners who stayed
  expect(packs.values).toEqual([30, 30, 30, 30, 2]);
});

it('weights the listens and stays of the last 60 days with a 30 days half-life since their day', async () => {
  // usage stores one row per IP and preset with the days of the last listen and stay, without the author's own
  expect((await run()).insert.text).toContain(
    'WITH weighted AS ( SELECT preset_id, power(0.5, (current_date - heard) / $1::numeric) AS listen, ' +
      'CASE WHEN stayed > current_date - 60 THEN power(0.5, (current_date - stayed) / $2::numeric) END AS stay ' +
      'FROM listens WHERE heard > current_date - 60 )'
  );
});

it('counts the listeners who stayed as votes and sums the weights per preset', async () => {
  expect((await run()).insert.text).toContain(
    'totals AS ( SELECT preset_id, count(stay) AS votes, COALESCE(SUM(stay), 0) AS stayed, SUM(listen) AS heard ' +
      'FROM weighted GROUP BY preset_id )'
  );
});

it('takes the shares of the site and of each kind of the visible presets, each weighing as at most the prior', async () => {
  // the top's traffic doesn't make the average: the top doesn't compare itself with itself
  const { text } = (await run()).insert;
  expect(text).toContain(
    'capped AS ( SELECT p.factory, t.stayed, t.heard, LEAST(t.heard, $3::numeric) AS weight ' +
      'FROM totals t JOIN presets p ON p.id = t.preset_id WHERE NOT p.hidden )'
  );
  expect(text).toContain(
    'site AS ( SELECT SUM(weight * stayed / heard) / SUM(weight) AS share FROM capped )'
  );
  expect(text).toContain(
    'kinds AS ( SELECT factory, SUM(weight * stayed / heard) / SUM(weight) AS share FROM capped GROUP BY factory )'
  );
});

it('keeps the share of each kind, of the site where a kind has none: the rank of a preset saved since', async () => {
  // no listens at all: no share of the site, none of the kinds
  const { text } = (await run()).insert;
  expect(text).toContain(
    'each_kind AS ( SELECT v.factory, COALESCE(k.share, site.share) AS share ' +
      'FROM (VALUES (false), (true)) v(factory) CROSS JOIN site LEFT JOIN kinds k ON k.factory = v.factory ' +
      'WHERE site.share IS NOT NULL )'
  );
  expect(text).toContain(
    'kept AS ( INSERT INTO kind_shares (factory, share) SELECT factory, share FROM each_kind )'
  );
});

it('scores every visible preset, an unheard one by the share of its kind', async () => {
  // no shares of the kinds (no listens at all): no scores
  const { text } = (await run()).insert;
  expect(text).toContain(
    'shares AS ( SELECT p.id, COALESCE(t.votes, 0) AS votes, t.stayed, t.heard, site.share AS site_share, ' +
      'e.share AS kind_share FROM presets p CROSS JOIN site JOIN each_kind e ON e.factory = p.factory ' +
      'LEFT JOIN totals t ON t.preset_id = p.id WHERE NOT p.hidden )'
  );
  expect(text).toContain(
    'posteriors AS ( SELECT *, (COALESCE(stayed, 0) + $4::numeric * kind_share) / (COALESCE(heard, 0) + $5::numeric) ' +
      'AS posterior FROM shares )'
  );
});

it('lifts a preset over the share of its kind only with a minimum of votes, shows the votes as users', async () => {
  // quarantine: before, the listens can only lower it
  expect((await run()).insert.text).toContain(
    'SELECT id, CASE WHEN votes >= $6 THEN posterior ELSE LEAST(posterior, kind_share) END, votes,'
  );
});

it('marks presets with a minimum of votes and a share not below the site share as popular', async () => {
  // the site share is a rounded quotient: with a tolerance a preset at exactly the average counts
  expect((await run()).insert.text).toMatch(
    /votes >= \$7 AND stayed \/ heard >= site_share - 1e-12 FROM posteriors$/
  );
});

it('qualifies the presets with a minimum of votes once (cleanup keeps them)', async () => {
  const { text } = (await run()).qualify;
  expect(text).toBe(
    'UPDATE presets SET qualified_at = now() WHERE qualified_at IS NULL ' +
      'AND id IN (SELECT preset_id FROM preset_scores WHERE unique_users >= $1)'
  );
});

it('takes the minimum of votes from MIN_UNIQUE_USERS', async () => {
  process.env.MIN_UNIQUE_USERS = '10';
  const { insert, qualify, packs } = await run();
  expect(insert.values).toEqual(values({ min: 10 }));
  expect(qualify.values).toEqual([10]);
  expect(packs.values).toEqual([30, 30, 30, 30, 10]);
});

describe('the score of a pack', () => {
  it('counts a listener once a pack, by its last listen and its last stay of the visible presets', async () => {
    expect((await run()).packs.text).toContain(
      'WITH weighted AS ( SELECT p.pack_id, power(0.5, (current_date - max(l.heard)) / $1::numeric) AS listen, ' +
        'CASE WHEN max(l.stayed) > current_date - 60 ' +
        'THEN power(0.5, (current_date - max(l.stayed)) / $2::numeric) END AS stay ' +
        'FROM listens l JOIN presets p ON p.id = l.preset_id ' +
        'WHERE p.pack_id IS NOT NULL AND NOT p.hidden AND l.heard > current_date - 60 ' +
        'GROUP BY p.pack_id, l.ip_hash )'
    );
  });

  it('scores every pack with the prior of the share of the presets of the synth, none without shares', async () => {
    const { text } = (await run()).packs;
    expect(text).toContain(
      'posteriors AS ( SELECT pk.id, COALESCE(t.votes, 0) AS votes, k.share AS kind_share, ' +
        '(COALESCE(t.stayed, 0) + $3::numeric * k.share) / (COALESCE(t.heard, 0) + $4::numeric) AS posterior ' +
        'FROM packs pk LEFT JOIN kind_shares k ON k.factory LEFT JOIN totals t ON t.pack_id = pk.id )'
    );
    // quarantine as of a preset
    expect(text).toContain(
      'UPDATE packs pk SET score = CASE WHEN s.votes >= $5 THEN s.posterior ' +
        'ELSE LEAST(s.posterior, s.kind_share) END FROM posteriors s WHERE s.id = pk.id'
    );
  });

  it('takes the prior from SCORE_PRIOR_LISTENERS', async () => {
    process.env.SCORE_PRIOR_LISTENERS = '4.5';
    expect((await run()).packs.values).toEqual([30, 30, 4.5, 4.5, 2]);
  });
});

it('takes the popular minimum from POPULAR_MIN_USERS and the prior from SCORE_PRIOR_LISTENERS', async () => {
  process.env.POPULAR_MIN_USERS = '25';
  process.env.SCORE_PRIOR_LISTENERS = '4.5';
  expect((await run()).insert.values).toEqual(values({ popularMin: 25, prior: 4.5 }));
});

it.each(['0', '-1', 'abc'])('uses the default thresholds and prior for %s', async (value) => {
  process.env.MIN_UNIQUE_USERS = value;
  process.env.POPULAR_MIN_USERS = value;
  process.env.SCORE_PRIOR_LISTENERS = value;
  const { insert, qualify } = await run();
  expect(insert.values).toEqual(values());
  expect(qualify.values).toEqual([2]);
});

it('stops when a query fails', async () => {
  mockSql.respond(/INSERT INTO preset_scores/, new Error('timeout'));
  await expect(recomputeScores()).rejects.toThrow('timeout');
  expect(mockSql.queries).toHaveLength(3);
});
