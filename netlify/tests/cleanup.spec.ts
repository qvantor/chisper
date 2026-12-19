import { purgeCache } from '@netlify/functions';
import cleanup, { config } from '../functions/cleanup.mjs';
import { createFakeSql } from './fake-sql';
import { ID, OTHER_ID } from './helpers';

const mockSql = createFakeSql();
jest.mock('../utils/db', () => ({ db: () => mockSql.sql }));
jest.mock('@netlify/functions', () => ({ purgeCache: jest.fn() }));

const purgeCacheMock = purgeCache as jest.Mock;
const deletePresets = /^DELETE FROM presets/;

beforeEach(() => {
  mockSql.reset();
  purgeCacheMock.mockReset().mockResolvedValue(undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('runs daily', () => {
  expect(config.schedule).toBe('@daily');
});

it('removes unqualified presets not saved, edited or opened by their author for 90 days (never featured, factory or of an account), old listeners and reports', async () => {
  await cleanup();
  const [presets, listens, reports] = mockSql.queries;
  expect(mockSql.queries).toHaveLength(7);
  expect(presets.text).toBe(
    'DELETE FROM presets WHERE GREATEST(created_at, updated_at, author_opened_at) ' +
      "< now() - interval '90 days' AND qualified_at IS NULL AND NOT featured AND NOT factory AND owner_id IS NULL " +
      'RETURNING id'
  );
  // stayed <= heard: the whole row is out of the 60 days of the scores
  expect(listens.text).toBe('DELETE FROM listens WHERE heard < current_date - 60');
  // reports of hidden presets and those older than half a year
  expect(reports.text).toBe(
    "DELETE FROM reports WHERE created_at < now() - interval '180 days' " +
      'OR preset_id IN (SELECT id FROM presets WHERE hidden)'
  );
});

it('purges the cached answers of the deleted presets in one request', async () => {
  mockSql.respond(deletePresets, [{ id: ID }, { id: OTHER_ID }]);
  await cleanup();
  expect(purgeCacheMock).toHaveBeenCalledTimes(1);
  expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`, `preset-${OTHER_ID}`] });
});

it('purges nothing when no preset is deleted', async () => {
  await cleanup();
  expect(purgeCacheMock).not.toHaveBeenCalled();
});

it('goes on when the purge of the cache fails, logging it', async () => {
  mockSql.respond(deletePresets, [{ id: ID }]);
  purgeCacheMock.mockRejectedValue(new Error('purge failed'));
  await cleanup();
  expect(console.error).toHaveBeenCalledWith('Cache purge failed', [`preset-${ID}`], expect.any(Error));
  expect(mockSql.find(/^DELETE FROM clips/)).toHaveLength(1);
});

it('removes clips not saved, edited or opened by their link for 180 days, but those of an account or a preset or a pack plays', async () => {
  await cleanup();
  const clips = mockSql.find(/^DELETE FROM clips/);
  expect(clips).toHaveLength(1);
  // GREATEST skips NULLs: a clip never edited nor opened counts from its creation
  expect(clips[0].text).toBe(
    "DELETE FROM clips WHERE GREATEST(created_at, updated_at, opened_at) < now() - interval '180 days' " +
      'AND owner_id IS NULL AND NOT EXISTS (SELECT 1 FROM presets WHERE clip_id = clips.id) ' +
      'AND NOT EXISTS (SELECT 1 FROM pack_items WHERE clip_id = clips.id)'
  );
  expect(clips[0].values).toEqual([]);
});

it('removes the expired sessions, the codes expired a day ago and the attempts the limits no longer count', async () => {
  await cleanup();
  expect(mockSql.queries.slice(4).map(({ text, values }) => [text, values])).toEqual([
    ['DELETE FROM sessions WHERE expires_at < now()', []],
    ["DELETE FROM verifications WHERE expires_at < now() - interval '1 day'", []],
    ["DELETE FROM auth_attempts WHERE created_at < now() - interval '1 day'", []],
  ]);
});

it('fails as it failed, told to Error Tracking with the context of the function', async () => {
  process.env.NX_PUBLIC_ANALYTICS_KEY = 'phc_key';
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
  const failure = new Error('the DB is down');
  mockSql.respond(/^DELETE FROM presets/, failure);
  const context = {
    deploy: { context: 'production', id: 'deploy-1', published: true },
    waitUntil: jest.fn(),
  };
  await expect(cleanup(new Request('https://chisper.qvantor.org/'), context as never)).rejects.toBe(failure);
  const [, init] = fetchMock.mock.calls[0];
  const { batch } = JSON.parse(String(init?.body));
  expect(batch[0].properties).toMatchObject({
    fn: 'cleanup',
    $exception_fingerprint: 'server:cleanup:Error',
  });
  delete process.env.NX_PUBLIC_ANALYTICS_KEY;
});
