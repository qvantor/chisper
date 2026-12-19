import { purgeCache } from '@netlify/functions';
import {
  CLAIM_MAX,
  DESCRIPTION_LINK_MESSAGE,
  EMPTY_PRESET_INFO,
  PRESET_NAME_MAX_LENGTH,
  presetDataSchema,
  presetHash,
} from '../../libs/preset-schema/src';
import { BROWSER_REVALIDATE, PRESET_CDN_CACHE, SUMMARY_TAGS } from '../utils/cdn-cache';
import { sha256 } from '../utils/http';
import { verifyTurnstile } from '../utils/turnstile';
import handler, { config } from '../functions/presets.mjs';
import { createFakeSql, JsonValue, pgError } from './fake-sql';
import {
  caller,
  context,
  ID,
  IP_HASH,
  IP_SALT,
  OTHER_ID,
  request,
  SESSION_QUERY,
  SESSION_TOKEN_HASH,
  sessionRequest,
  settled,
  signedIn,
  SITE,
  USER_ID,
} from './helpers';

const mockSql = createFakeSql();
jest.mock('../utils/db', () => ({ db: () => mockSql.sql }));
jest.mock('../utils/turnstile', () => ({ verifyTurnstile: jest.fn() }));
jest.mock('@netlify/functions', () => ({ purgeCache: jest.fn() }));

const verifyTurnstileMock = verifyTurnstile as jest.Mock;
const purgeCacheMock = purgeCache as jest.Mock;

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

// unrounded number to check that the stored sound is normalized
const data = { ...presetDataSchema.parse({}), filter: { a: true, cut: 1234.5678 } };
const EDIT_TOKEN = 'e'.repeat(43);
const CLIP_ID = uuid(77);

// the columns of an empty info, as the DB gives them
const INFO_ROW = { category: null, subcategory: null, description: null, tags: [] };
const INFO = EMPTY_PRESET_INFO;
// a row of a list as the DB gives it and the item of the answer
const listRow = (i: number, row: Record<string, unknown> = {}) => ({
  id: uuid(i),
  name: `P${i}`,
  uniqueUsers: i,
  ...INFO_ROW,
  factory: false,
  features: [],
  hasClip: false,
  aiGenerated: false,
  ...row,
});
const listItem = (i: number, item: Record<string, unknown> = {}) => ({
  id: uuid(i),
  name: `P${i}`,
  uniqueUsers: i,
  ...INFO,
  features: [],
  factory: false,
  pack: null,
  ...item,
});
const PACK_ID = uuid(88);
// the columns of the pack of a preset as the DB gives them, and the pack of the answer
const PACK_ROW = { packSlug: 'retro-game-sounds', packName: 'Retro Game Sounds' };
const PACK = { slug: 'retro-game-sounds', name: 'Retro Game Sounds' };

const Q = {
  findByHash:
    /^SELECT id, name, clip_id AS "clipId", category, subcategory, description, tags, owner_id AS "ownerId", private, hidden FROM presets WHERE hash =/,
  nameTaken: /WHERE lower\(name\) = lower/,
  countPresets: /FROM "presets" WHERE ip_hash/,
  countReports: /FROM "reports" WHERE ip_hash/,
  insert: /^INSERT INTO presets/,
  editable: /^SELECT edit_token_hash/,
  rename: /^UPDATE presets SET (name|private)/,
  clipRefused: /^SELECT 1 FROM clips WHERE id = \$1 AND private/,
  followPrivate: /^UPDATE clips c SET private = true/,
  followPublic: /^UPDATE clips c SET private = false/,
  sharedClip: /^UPDATE presets p SET clip_id = d\.id/,
  visibility: /^UPDATE presets p SET private =/,
  left: /^SELECT p\.id, EXISTS \(/,
  update: /^UPDATE presets SET name/,
  info: /^UPDATE presets SET category/,
  opened: /^UPDATE presets SET author_opened_at/,
  get: /^SELECT p\.id, p\.name, p\.data, p\.created_at/,
  top: /AND \(p\.featured OR s\.popular\)/,
  counts: /GROUP BY category, subcategory/,
  list: /AS "cursorKey" FROM presets p LEFT JOIN preset_scores/,
  total:
    /^SELECT count\(\*\)::int AS total FROM presets p LEFT JOIN preset_scores s ON s\.preset_id = p\.id WHERE NOT p\.hidden/,
  anchor: /AS "anchorKey" FROM presets p LEFT JOIN preset_scores/,
  byIds: /p\.id = ANY/,
  exists: /^SELECT id FROM presets WHERE id/,
  insertReport: /^INSERT INTO reports/,
  hide: /^UPDATE presets SET hidden/,
  held: /^SELECT EXISTS \(SELECT 1 FROM "presets" WHERE hash = \$1\) AS held/,
};

const call = caller(handler);

// the row of a preset an edit checks
interface EditableRow {
  editTokenHash: string | null;
  hidden: boolean;
  throttled: boolean;
  name: string;
  ownerId: string | null;
  private: boolean;
  clipId: string | null;
  packId: string | null;
}
const EDITABLE_ROW: EditableRow = {
  editTokenHash: sha256(EDIT_TOKEN),
  hidden: false,
  throttled: false,
  name: 'Old name',
  ownerId: null,
  private: false,
  clipId: null,
  packId: null,
};

const decodeCursor = (cursor: string) => JSON.parse(Buffer.from(cursor, 'base64url').toString());
const encodeCursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

beforeEach(() => {
  mockSql.reset();
  mockSql.respond(Q.countPresets, [{ count: 0 }]);
  mockSql.respond(Q.countReports, [{ count: 0 }]);
  verifyTurnstileMock.mockReset().mockResolvedValue(true);
  purgeCacheMock.mockReset().mockResolvedValue(undefined);
  process.env.IP_HASH_SALT = IP_SALT;
  delete process.env.BETTER_AUTH_SECRET;
  delete process.env.BETTER_AUTH_URL;
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.REPORT_HIDE_THRESHOLD;
});

it('is routed to /api/presets', () => {
  expect(config.path).toEqual(['/api/presets', '/api/presets/*']);
});

describe('routing', () => {
  it.each([`/api/presets/${ID}/report/more`, `/api/presets/${ID}/unknown`, '/api/presets/top/x/y'])(
    '404 for %s',
    async (path) => {
      const { status, body } = await call('GET', path);
      expect(status).toBe(404);
      expect(body).toEqual({ error: 'Not found' });
      expect(mockSql.queries).toHaveLength(0);
    }
  );

  it.each([
    ['DELETE', '/api/presets'],
    ['PUT', '/api/presets'],
    ['POST', '/api/presets/top'],
    ['POST', '/api/presets/name-available?name=a'],
    ['POST', `/api/presets/${ID}`],
    ['DELETE', `/api/presets/${ID}`],
    ['GET', `/api/presets/${ID}/report`],
    ['GET', `/api/presets/${ID}/opened`],
  ])('405 for %s %s', async (method, path) => {
    const { status, body } = await call(method, path);
    expect(status).toBe(405);
    expect(body).toEqual({ error: 'Method not allowed' });
  });

  it('accepts a trailing slash', async () => {
    const { status } = await call('GET', '/api/presets/');
    expect(status).toBe(200);
    expect(mockSql.find(Q.list)).toHaveLength(1);
  });

  it('hides database errors behind 500', async () => {
    mockSql.respond(Q.get, new Error('connection refused'));
    const { status, body } = await call('GET', `/api/presets/${ID}`);
    expect(status).toBe(500);
    expect(body).toEqual({ error: 'Internal error' });
  });
});

describe('POST /api/presets', () => {
  const save = (body: unknown = { name: 'My Pad', data, turnstileToken: 'turnstile' }) =>
    call('POST', '/api/presets', body);

  it('creates a preset and returns the edit token once', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: null }]);
    const { status, body } = await save({ name: '  My   Pad ', data, turnstileToken: 'turnstile' });

    expect(status).toBe(201);
    expect(body).toEqual({
      id: ID,
      name: 'My Pad',
      existed: false,
      editToken: expect.any(String),
      clipId: null,
      info: INFO,
    });
    expect(body.editToken.length).toBeGreaterThanOrEqual(40);
    expect(verifyTurnstileMock).toHaveBeenCalledWith('turnstile', '1.2.3.4');

    const [insert] = mockSql.find(Q.insert);
    const [hash, name, stored, ipHash, editTokenHash, clipId, ...info] = insert.values;
    expect(hash).toBe(presetHash(data));
    expect(name).toBe('My Pad');
    expect((stored as JsonValue).json).toMatchObject({ filter: { a: true, cut: 1235, t: 'lowpass' } });
    expect(ipHash).toBe(IP_HASH);
    expect(editTokenHash).toBe(sha256(body.editToken));
    // no clip: it opens without one
    expect(clipId).toBeNull();
    // no info, nothing it does: a preset of All and of the search only; no account: public, no owner
    expect(info).toEqual([null, null, null, [], [], false, null]);
    expect(insert.values).not.toContain(body.editToken);
    expect(insert.values).not.toContain('1.2.3.4');
  });

  describe('of an account', () => {
    const saveAs = async (origin?: string | null) => {
      const response = await handler(
        sessionRequest('POST', '/api/presets', { name: 'My Pad', data, turnstileToken: 't' }, origin),
        context
      );
      return { status: response.status, body: await response.json() };
    };

    beforeEach(() => {
      signedIn();
      mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: null }]);
    });

    it('saves the preset as its own: the user of the session, looked up by the hash of its token', async () => {
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      expect((await saveAs()).status).toBe(201);
      const [session] = mockSql.find(SESSION_QUERY);
      expect(session.text).toContain('AND expires_at > now()');
      expect(session.values).toEqual([SESSION_TOKEN_HASH]);
      expect(mockSql.find(Q.insert)[0].values.slice(-1)[0]).toBe(USER_ID);
    });

    it('saves it as no one\u2019s under a session that is gone', async () => {
      expect((await saveAs()).status).toBe(201);
      expect(mockSql.find(Q.insert)[0].values.slice(-1)[0]).toBeNull();
    });

    it.each([null, 'https://evil.example'])(
      'refuses the cookie of a session from a page of another site (%s) with 403, before anything',
      async (origin) => {
        expect(await saveAs(origin)).toEqual({ status: 403, body: { error: 'Forbidden' } });
        expect(mockSql.queries).toEqual([]);
      }
    );

    it('never looks a session up for an answer the CDN keeps', async () => {
      mockSql.respond(Q.get, [{ id: ID, private: false }]);
      await handler(sessionRequest('GET', `/api/presets/${ID}`), context);
      await handler(sessionRequest('GET', '/api/presets?sort=new'), context);
      await handler(sessionRequest('GET', '/api/presets/top'), context);
      await handler(sessionRequest('GET', '/api/presets/counts'), context);
      expect(mockSql.find(SESSION_QUERY)).toEqual([]);
    });

    it('gives the browser no token of a preset of the account: its session edits it', async () => {
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      const { status, body } = await saveAs();
      expect(status).toBe(201);
      expect(body.editToken).toBeUndefined();
      expect(body.private).toBeUndefined();
      // edit_token_hash
      expect(mockSql.find(Q.insert)[0].values[4]).toBeNull();
    });

    describe('private', () => {
      const savePrivate = async (body: Record<string, unknown> = {}) => {
        const response = await handler(
          sessionRequest('POST', '/api/presets', {
            name: 'My Pad',
            data,
            turnstileToken: 't',
            private: true,
            ...body,
          }),
          context
        );
        return { status: response.status, body: await response.json() };
      };

      it('saves it private, its name only among the presets of the account', async () => {
        mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
        const { status, body } = await savePrivate();
        expect(status).toBe(201);
        expect(body.private).toBe(true);
        expect(mockSql.find(Q.insert)[0].values.slice(-2)).toEqual([true, USER_ID]);
        const [taken] = mockSql.find(Q.nameTaken);
        expect(taken.text).toBe(
          'SELECT 1 FROM presets WHERE lower(name) = lower($1) AND (false OR owner_id = $2) LIMIT 1'
        );
        expect(taken.values).toEqual(['My Pad', USER_ID]);
      });

      it('makes its own clip private with it, and tells it', async () => {
        mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
        mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: CLIP_ID }]);
        mockSql.respond(Q.followPrivate, [{ id: CLIP_ID }]);
        const { status, body } = await savePrivate({ clipId: CLIP_ID });
        expect(status).toBe(201);
        expect(body.clips).toEqual([{ id: CLIP_ID, private: true }]);
        expect(mockSql.find(Q.followPrivate)[0].values).toEqual([[CLIP_ID], USER_ID, USER_ID]);
      });

      it('tells no clip where none followed it (one a public preset plays stays public)', async () => {
        mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
        mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: CLIP_ID }]);
        const { status, body } = await savePrivate({ clipId: CLIP_ID });
        expect(status).toBe(201);
        expect(body).not.toHaveProperty('clips');
      });

      it('refuses a guest with 401, before anything', async () => {
        const { status, body } = await save({ name: 'My Pad', data, turnstileToken: 't', private: true });
        expect(status).toBe(401);
        expect(body).toEqual({ error: 'Sign in to save a private preset' });
        expect(mockSql.find(Q.insert)).toHaveLength(0);
        expect(verifyTurnstileMock).not.toHaveBeenCalled();
      });
    });

    it('takes a public name among the public presets and those of the account', async () => {
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      await saveAs();
      const [taken] = mockSql.find(Q.nameTaken);
      expect(taken.text).toBe(
        'SELECT 1 FROM presets WHERE lower(name) = lower($1) AND (NOT private OR owner_id = $2) LIMIT 1'
      );
    });

    it('makes its own clip public with a public preset', async () => {
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: CLIP_ID }]);
      const response = await handler(
        sessionRequest('POST', '/api/presets', {
          name: 'My Pad',
          data,
          turnstileToken: 't',
          clipId: CLIP_ID,
        }),
        context
      );
      expect(response.status).toBe(201);
      expect(mockSql.find(Q.followPublic)[0].values).toEqual([[CLIP_ID], USER_ID]);
    });

    it('opens a public preset with the public clip of the notes of its own private one, and tells it', async () => {
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: CLIP_ID }]);
      mockSql.respond(Q.sharedClip, [{ id: ID, clipId: uuid(78), from: CLIP_ID }]);
      const response = await handler(
        sessionRequest('POST', '/api/presets', {
          name: 'My Pad',
          data,
          turnstileToken: 't',
          clipId: CLIP_ID,
        }),
        context
      );
      const body = await response.json();
      expect(body.clipId).toBe(uuid(78));
      expect(body.clips).toEqual([{ id: CLIP_ID, private: true, to: uuid(78) }]);
    });

    describe('a sound saved before', () => {
      const mine = (row: Record<string, unknown> = {}) => ({
        id: OTHER_ID,
        name: 'Mine',
        clipId: null,
        ...INFO_ROW,
        ownerId: USER_ID,
        private: true,
        hidden: false,
        ...row,
      });
      const theirs = { ...mine(), id: uuid(5), name: 'Theirs', ownerId: uuid(6), private: false };
      const saveWith = async (isPrivate: boolean) => {
        const response = await handler(
          sessionRequest('POST', '/api/presets', {
            name: 'My Pad',
            data,
            turnstileToken: 't',
            private: isPrivate,
          }),
          context
        );
        await settled();
        return { status: response.status, body: await response.json() };
      };
      const writes = () => mockSql.queries.filter(({ text }) => /^(UPDATE|INSERT|DELETE)/.test(text));

      beforeEach(() => mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]));

      it('looks up its own presets of the sound and the public one, never a private one of another', async () => {
        await saveAs();
        const [lookup] = mockSql.find(Q.findByHash);
        expect(lookup.text).toContain('WHERE hash = $1 AND (NOT private OR owner_id = $2)');
        expect(lookup.values).toEqual([presetHash(data), USER_ID]);
      });

      it('returns its own private preset of the sound to a private save, as it is', async () => {
        mockSql.respond(Q.findByHash, [mine()]);
        expect(await saveWith(true)).toEqual({
          status: 200,
          body: {
            id: OTHER_ID,
            name: 'Mine',
            clipId: null,
            info: INFO,
            existed: true,
            private: true,
            own: true,
          },
        });
        expect(writes()).toEqual([]);
        expect(verifyTurnstileMock).not.toHaveBeenCalled();
      });

      // (who sees it changes in Mine alone: it asks where the preset has listeners or a pack)
      it('returns its own public preset of the sound to a private save as it is, public', async () => {
        mockSql.respond(Q.findByHash, [mine({ private: false, clipId: CLIP_ID })]);
        expect(await saveWith(true)).toEqual({
          status: 200,
          body: { id: OTHER_ID, name: 'Mine', clipId: CLIP_ID, info: INFO, existed: true, own: true },
        });
        expect(writes()).toEqual([]);
        expect(mockSql.find(Q.visibility)).toHaveLength(0);
        expect(purgeCacheMock).not.toHaveBeenCalled();
        expect(verifyTurnstileMock).not.toHaveBeenCalled();
      });

      it('saves a sound another account has public as a private preset of its own in a private save', async () => {
        mockSql.respond(Q.findByHash, [theirs]);
        const { status, body } = await saveWith(true);
        expect(status).toBe(201);
        expect(body).toMatchObject({ id: ID, existed: false, private: true, own: true });
        expect(mockSql.find(Q.insert)[0].values.slice(-2)).toEqual([true, USER_ID]);
        expect(verifyTurnstileMock).toHaveBeenCalled();
      });

      it('returns its own private preset of the sound to a public save as it is, private', async () => {
        mockSql.respond(Q.findByHash, [mine()]);
        expect(await saveWith(false)).toEqual({
          status: 200,
          body: {
            id: OTHER_ID,
            name: 'Mine',
            clipId: null,
            info: INFO,
            existed: true,
            private: true,
            own: true,
          },
        });
        expect(writes()).toEqual([]);
        expect(mockSql.find(Q.left)).toHaveLength(0);
        expect(purgeCacheMock).not.toHaveBeenCalled();
      });

      it('answers a public save with the public preset of the sound over its own private one', async () => {
        mockSql.respond(Q.findByHash, [mine(), theirs]);
        expect(await saveWith(false)).toEqual({
          status: 200,
          body: { id: theirs.id, name: 'Theirs', clipId: null, info: INFO, existed: true },
        });
        expect(writes()).toEqual([]);
      });

      it('returns its own hidden preset of the sound as it is (it holds the sound of the account)', async () => {
        mockSql.respond(Q.findByHash, [mine({ private: false, hidden: true })]);
        expect((await saveWith(true)).body).toMatchObject({ id: OTHER_ID, existed: true, own: true });
        expect(writes()).toEqual([]);
      });

      it('takes its own preset of the sound a concurrent save made', async () => {
        let lookups = 0;
        mockSql.respond(Q.findByHash, () => (lookups++ === 0 ? [] : [mine()]));
        mockSql.respond(Q.insert, pgError('23505', 'presets_owner_hash_key'));
        expect((await saveWith(true)).body).toMatchObject({ id: OTHER_ID, existed: true, private: true });
      });

      // (until 013_private_unique.sql the unique sound of the whole table holds it: ON CONFLICT takes the public one)
      it('refuses a private save of a sound a public preset has with 409 while the key of the whole table holds it', async () => {
        mockSql.respond(Q.findByHash, [theirs]);
        mockSql.respond(Q.insert, []);
        mockSql.respond(Q.held, [{ held: true }]);
        expect(await saveWith(true)).toEqual({
          status: 409,
          body: { error: 'Another preset has the same sound' },
        });
        expect(mockSql.find(Q.held)[0].values).toEqual([presetHash(data)]);
      });
    });
  });

  // a private preset of another account is as deleted: its sound is a new public preset (its owner made it private
  // after a public preset of another opened with its sound, say)
  it('saves a sound another account keeps private as a new public preset, never meeting it', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: null }]);
    const { status } = await save();
    expect(status).toBe(201);
    const [lookup] = mockSql.find(Q.findByHash);
    expect(lookup.text).toContain('WHERE hash = $1 AND (NOT private )');
    expect(lookup.values).toEqual([presetHash(data)]);
    // (the sound is one public preset: its partial index)
    expect(mockSql.find(Q.insert)[0].text).toContain('ON CONFLICT (hash) WHERE NOT private DO NOTHING');
  });

  it('takes the name of a guest among the public presets alone', async () => {
    await save();
    expect(mockSql.find(Q.nameTaken)[0].text).toBe(
      'SELECT 1 FROM presets WHERE lower(name) = lower($1) AND (NOT private ) LIMIT 1'
    );
  });

  // (its owner made it private after this preset was opened with it: the preset of its sound saved again opens with none)
  it('refuses a private clip of another account as one not there, before the captcha', async () => {
    mockSql.respond(Q.clipRefused, [{ '?column?': 1 }]);
    const { status, body } = await save({ name: 'My Pad', data, turnstileToken: 't', clipId: CLIP_ID });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Clip not found' });
    expect(mockSql.find(Q.clipRefused)[0].values).toEqual([CLIP_ID, null]);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
  });

  it('leaves the clip of no one as it is', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: CLIP_ID }]);
    expect((await save({ name: 'My Pad', data, turnstileToken: 't', clipId: CLIP_ID })).status).toBe(201);
    expect(mockSql.find(/^UPDATE clips/)).toHaveLength(0);
  });

  it('saves the clip the preset opens with', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: CLIP_ID }]);
    const { status, body } = await save({ name: 'My Pad', data, turnstileToken: 't', clipId: CLIP_ID });
    expect(status).toBe(201);
    expect(body.clipId).toBe(CLIP_ID);
    expect(mockSql.find(Q.insert)[0].values[5]).toBe(CLIP_ID);
    expect(mockSql.find(Q.insert)[0].text).toContain('RETURNING id, name, clip_id AS "clipId"');
  });

  it('saves the names of its macros, trimmed', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad', clipId: null }]);
    const named = { ...data, mac: { n1: ' Bright  Air ' }, mod: { 'macro1:filter.cutoff': 0.5 } };
    const { status } = await save({ name: 'My Pad', data: named, turnstileToken: 't' });
    expect(status).toBe(201);
    const [hash, , stored] = mockSql.find(Q.insert)[0].values;
    expect((stored as JsonValue).json).toMatchObject({ mac: { n1: 'Bright Air' } });
    expect(hash).toBe(presetHash(named));
  });

  it('rejects a clip that is not saved with 400', async () => {
    mockSql.respond(Q.insert, pgError('23503', 'presets_clip_id_fkey'));
    const { status, body } = await save({ name: 'My Pad', data, turnstileToken: 't', clipId: CLIP_ID });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Clip not found' });
  });

  it('gives every preset a new edit token', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad' }]);
    const first = await save();
    const second = await save();
    expect(first.body.editToken).not.toBe(second.body.editToken);
  });

  it('saves its info and what it does, worked out of its data', async () => {
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Bass', clipId: null }]);
    const info = {
      category: 'bass',
      subcategory: 'sub',
      description: '  Deep   and round ',
      tags: ['warm', 'dark'],
    };
    const sound = { ...data, v: { max: 1, port: 80 } };
    const { status, body } = await save({ name: 'My Bass', data: sound, turnstileToken: 't', info });
    expect(status).toBe(201);
    const saved = {
      category: 'bass',
      subcategory: 'sub',
      description: 'Deep and round',
      tags: ['dark', 'warm'],
    };
    expect(body.info).toEqual(saved);
    const [insert] = mockSql.find(Q.insert);
    expect(insert.text).toContain('category, subcategory, description, tags, features, private, owner_id)');
    expect(insert.text).toContain('$7, $8, $9, $10::text[], $11::text[], $12, $13)');
    expect(insert.values.slice(6)).toEqual([
      'bass',
      'sub',
      'Deep and round',
      ['dark', 'warm'],
      ['mono', 'glide'],
      false,
      null,
    ]);
  });

  it.each([
    ['a subcategory of another category', { category: 'pad', subcategory: 'sub' }],
    ['a subcategory without a category', { subcategory: 'sub' }],
    ['an unknown category', { category: 'noise' }],
    ['an unknown tag', { tags: ['loud'] }],
    ['four tags', { tags: ['dark', 'warm', 'soft', 'wide'] }],
    ['a too long description', { description: 'x'.repeat(281) }],
  ])('rejects an info with %s with 400', async (_, info) => {
    const { status, body } = await save({ name: 'My Pad', data, turnstileToken: 't', info });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Invalid preset' });
    expect(mockSql.queries).toHaveLength(0);
  });

  it.each(['see https://spam.example', 'at www.spam', 'go to spam.com now'])(
    'rejects a description with a link, %p, saying so',
    async (description) => {
      const { status, body } = await save({
        name: 'My Pad',
        data,
        turnstileToken: 't',
        info: { description },
      });
      expect(status).toBe(400);
      expect(body).toEqual({ error: DESCRIPTION_LINK_MESSAGE });
    }
  );

  it('rejects a profane description with 400, naming its word', async () => {
    const info = { description: 'a fucking bass' };
    const { status, body } = await save({ name: 'My Pad', data, turnstileToken: 't', info });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Please leave “fucking” out of the description' });
    expect(mockSql.queries).toHaveLength(0);
  });

  it('returns an existing preset with the same sound without the captcha, its clip and info kept', async () => {
    const existing = { ...INFO_ROW, category: 'pad', tags: ['warm'] };
    mockSql.respond(Q.findByHash, [{ id: OTHER_ID, name: 'Old name', clipId: CLIP_ID, ...existing }]);
    const info = { category: 'bass', description: 'Another' };
    const { status, body } = await save({
      name: 'My Pad',
      data,
      turnstileToken: 'turnstile',
      clipId: null,
      info,
    });
    expect(status).toBe(200);
    expect(body).toEqual({
      id: OTHER_ID,
      name: 'Old name',
      existed: true,
      clipId: CLIP_ID,
      info: { ...INFO, category: 'pad', tags: ['warm'] },
    });
    expect(mockSql.find(Q.findByHash)[0].values).toEqual([presetHash(data)]);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
    expect(mockSql.find(Q.insert)).toHaveLength(0);
  });

  it('returns the existing preset even when the name and the limit are taken', async () => {
    mockSql.respond(Q.findByHash, [{ id: OTHER_ID, name: 'Old name' }]);
    mockSql.respond(Q.nameTaken, [{ '?column?': 1 }]);
    mockSql.respond(Q.countPresets, [{ count: 100 }]);
    expect((await save()).status).toBe(200);
  });

  it('rejects a taken name with 409', async () => {
    mockSql.respond(Q.nameTaken, [{ '?column?': 1 }]);
    const { status, body } = await save();
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'Name “My Pad” is already taken' });
    expect(mockSql.find(Q.nameTaken)[0].values).toEqual(['My Pad']);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
  });

  it('limits saves to 5 per hour per IP', async () => {
    mockSql.respond(Q.countPresets, [{ count: 5 }]);
    const { status } = await save();
    expect(status).toBe(429);
    expect(mockSql.find(Q.countPresets)[0].values).toEqual([IP_HASH]);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();

    mockSql.respond(Q.countPresets, [{ count: 4 }]);
    mockSql.respond(Q.insert, [{ id: ID, name: 'My Pad' }]);
    expect((await save()).status).toBe(201);
  });

  it('rejects a failed captcha with 403', async () => {
    verifyTurnstileMock.mockResolvedValue(false);
    const { status, body } = await save();
    expect(status).toBe(403);
    expect(body).toEqual({ error: 'Captcha check failed, try again' });
    expect(mockSql.find(Q.insert)).toHaveLength(0);
  });

  it('returns the preset saved by a concurrent request with the same sound', async () => {
    let lookups = 0;
    mockSql.respond(Q.findByHash, () =>
      lookups++ === 0 ? [] : [{ id: OTHER_ID, name: 'Concurrent', clipId: null, ...INFO_ROW }]
    );
    const { status, body } = await save();
    expect(status).toBe(200);
    expect(body).toEqual({ id: OTHER_ID, name: 'Concurrent', existed: true, clipId: null, info: INFO });
    expect(body.editToken).toBeUndefined();
  });

  it('rejects a name taken by a concurrent request with 409', async () => {
    mockSql.respond(Q.insert, pgError('23505', 'presets_public_name_key'));
    const { status, body } = await save();
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'Name “My Pad” is already taken' });
  });

  // (until 013_private_unique.sql: the unique name of the whole table, which Postgres tells first)
  it('rejects a name the key of the whole table holds with 409', async () => {
    mockSql.respond(Q.insert, pgError('23505', 'presets_name_key'));
    const { status, body } = await save();
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'Name “My Pad” is already taken' });
  });

  it('fails with 500 when the conflicting preset is gone', async () => {
    expect((await save()).status).toBe(500);
    // (no row of the sound is there at all)
    expect(mockSql.find(Q.held)).toHaveLength(1);
  });

  it('fails with 500 on other database errors', async () => {
    mockSql.respond(Q.insert, pgError('23505', 'some_other_key'));
    expect((await save()).status).toBe(500);
  });

  it.each([
    ['invalid JSON', '{'],
    ['a missing captcha token', { name: 'My Pad', data }],
    ['an empty name', { name: '   ', data, turnstileToken: 't' }],
    ['a too long name', { name: 'x'.repeat(PRESET_NAME_MAX_LENGTH + 1), data, turnstileToken: 't' }],
    ['out of range data', { name: 'My Pad', data: { ...data, v: { max: 100 } }, turnstileToken: 't' }],
    ['a clip id that is not a uuid', { name: 'My Pad', data, turnstileToken: 't', clipId: 'clip' }],
    // (it would be saved as the default type, under the hash of that sound)
    [
      'a filter type it does not know',
      { name: 'My Pad', data: { ...data, filter: { t: 'comb', res: 80 } }, turnstileToken: 't' },
    ],
  ])('rejects %s with 400', async (_, body) => {
    const { status } = await save(body);
    expect(status).toBe(400);
    expect(mockSql.queries).toHaveLength(0);
  });

  it('rejects profane names with 400', async () => {
    const { status, body } = await save({ name: 'fuck', data, turnstileToken: 't' });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Please choose another name' });
  });

  it('rejects profane names of macros with 400: whoever opens the preset sees them', async () => {
    const named = {
      ...data,
      mac: { n1: 'Bright', n2: 'Assorted shit' },
      mod: { 'macro1:osc1.wave': 0.5, 'macro2:filter.cutoff': 0.5 },
    };
    const { status, body } = await save({ name: 'My Pad', data: named, turnstileToken: 't' });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Please choose other names of the macros' });
    expect(mockSql.queries).toHaveLength(0);
  });

  it('rejects bodies over 20 KB with 413', async () => {
    const { status } = await save({ name: 'My Pad', data, turnstileToken: 't', junk: 'x'.repeat(20 * 1024) });
    expect(status).toBe(413);
  });
});

describe('PUT /api/presets/:id', () => {
  const update = (body: unknown = { name: 'New name', data, editToken: EDIT_TOKEN }, id = ID) =>
    call('PUT', `/api/presets/${id}`, body);
  const editable = (row: Partial<EditableRow>) => mockSql.respond(Q.editable, [{ ...EDITABLE_ROW, ...row }]);

  // the row the update returns
  const updated = (clipId: string | null, info: Record<string, unknown> = {}) => [
    { clipId, ...INFO_ROW, ...info },
  ];

  it('overwrites the name and the sound, the clip and the info kept without them in the request', async () => {
    editable({});
    mockSql.respond(Q.update, updated(CLIP_ID, { category: 'pad' }));
    const { status, body } = await update({ name: ' New   name ', data, editToken: EDIT_TOKEN });
    expect(status).toBe(200);
    expect(body).toEqual({ id: ID, name: 'New name', clipId: CLIP_ID, info: { ...INFO, category: 'pad' } });

    expect(mockSql.find(Q.editable)[0].values).toEqual([5, ID]);
    const [query] = mockSql.find(Q.update);
    const [name, stored, hash, features, id] = query.values;
    expect(name).toBe('New name');
    expect((stored as JsonValue).json).toMatchObject({ filter: { cut: 1235 } });
    expect(hash).toBe(presetHash(data));
    expect(features).toEqual([]);
    expect(id).toBe(ID);
    expect(query.text).toContain('features = $4::text[], updated_at = now()');
    expect(query.text).not.toContain('clip_id =');
    expect(query.text).not.toContain('category =');
    expect(query.text).toContain('RETURNING clip_id AS "clipId", category, subcategory, description, tags');
    // the CDN answers the updated preset
    expect(purgeCacheMock).toHaveBeenCalledTimes(1);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
  });

  it('purges the pack of a preset of a pack too (its list has the name and the sound)', async () => {
    editable({});
    mockSql.respond(Q.update, updated(null, { packId: PACK_ID }));
    expect((await update()).status).toBe(200);
    expect(mockSql.find(Q.update)[0].text).toContain('tags, pack_id AS "packId"');
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`, `pack-${PACK_ID}`] });
  });

  it('purges the tag of the id in lower case, as the DB gives it, whatever the case of the URL', async () => {
    editable({});
    mockSql.respond(Q.update, updated(null));
    const { status, body } = await update(undefined, ID.toUpperCase());
    expect(status).toBe(200);
    expect(body).toEqual({ id: ID, name: 'New name', clipId: null, info: INFO });
    expect(mockSql.find(Q.update)[0].values[4]).toBe(ID);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
  });

  it('succeeds when the purge of the cache fails, logging it', async () => {
    editable({});
    mockSql.respond(Q.update, updated(null));
    purgeCacheMock.mockRejectedValue(new Error('purge failed'));
    const { status, body } = await update();
    expect(status).toBe(200);
    expect(body).toEqual({ id: ID, name: 'New name', clipId: null, info: INFO });
    expect(console.error).toHaveBeenCalledWith('Cache purge failed', [`preset-${ID}`], expect.any(Error));
  });

  it('answers without waiting for the purge, handed to the runtime', async () => {
    editable({});
    mockSql.respond(Q.update, updated(null));
    // the purge API hangs until the end of the test
    let answerPurge: () => void = () => undefined;
    purgeCacheMock.mockReturnValue(new Promise<void>((resolve) => (answerPurge = resolve)));
    const waitUntil = jest.fn();
    const body = { name: 'New name', data, editToken: EDIT_TOKEN };
    const response = await handler(request('PUT', `/api/presets/${ID}`, body), { ...context, waitUntil });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: ID, name: 'New name', clipId: null, info: INFO });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
    answerPurge();
    await waitUntil.mock.calls[0][0];
  });

  it.each([
    ['sets the clip the preset opens with', CLIP_ID],
    ['takes the clip away with null', null],
  ])('%s', async (_, clipId) => {
    editable({});
    mockSql.respond(Q.update, updated(clipId));
    const { status, body } = await update({ name: 'New name', data, editToken: EDIT_TOKEN, clipId });
    expect(status).toBe(200);
    expect(body).toEqual({ id: ID, name: 'New name', clipId, info: INFO });
    const [query] = mockSql.find(Q.update);
    expect(query.text).toContain('updated_at = now() , clip_id = $5 WHERE id = $6');
    expect(query.values.slice(4)).toEqual([clipId, ID]);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
  });

  it('overwrites the info with the one of the request, what the sound does worked out again', async () => {
    editable({});
    const info = { category: 'lead', subcategory: 'soft', description: 'Airy', tags: ['soft'] };
    mockSql.respond(Q.update, updated(null, info));
    const sound = { ...data, v: { max: 1 } };
    const { status, body } = await update({ name: 'New name', data: sound, editToken: EDIT_TOKEN, info });
    expect(status).toBe(200);
    expect(body.info).toEqual(info);
    const [query] = mockSql.find(Q.update);
    expect(query.text).toContain(
      'updated_at = now() , category = $5, subcategory = $6, description = $7, tags = $8::text[] WHERE id = $9'
    );
    expect(query.values.slice(3)).toEqual([['mono'], 'lead', 'soft', 'Airy', ['soft'], ID]);
  });

  it('empties the info with an empty one', async () => {
    editable({});
    mockSql.respond(Q.update, updated(null));
    const { body } = await update({ name: 'New name', data, editToken: EDIT_TOKEN, info: {} });
    expect(body.info).toEqual(INFO);
    expect(mockSql.find(Q.update)[0].values.slice(4, 8)).toEqual([null, null, null, []]);
  });

  it('rejects a clip that is not saved with 400', async () => {
    editable({});
    mockSql.respond(Q.update, pgError('23503', 'presets_clip_id_fkey'));
    const { status, body } = await update({ name: 'New name', data, editToken: EDIT_TOKEN, clipId: CLIP_ID });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Clip not found' });
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it('returns 404 for an invalid id without a query', async () => {
    const { status } = await update(undefined, 'not-a-uuid');
    expect(status).toBe(404);
    expect(mockSql.queries).toHaveLength(0);
  });

  it('returns 404 for a missing or hidden preset', async () => {
    expect((await update()).status).toBe(404);
    editable({ hidden: true });
    expect((await update()).status).toBe(404);
    expect(mockSql.find(Q.update)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a preset without a token', null],
    ['a wrong token', sha256('another token value')],
    ['a malformed stored hash', 'short'],
  ])('rejects %s with 403', async (_, editTokenHash) => {
    editable({ editTokenHash });
    const { status, body } = await update();
    expect(status).toBe(403);
    expect(body).toEqual({ error: 'You can only edit presets saved from this browser' });
    expect(mockSql.find(Q.update)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it('allows one update per 5 seconds', async () => {
    editable({ throttled: true });
    expect((await update()).status).toBe(429);
    expect(mockSql.find(Q.update)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  // (a preset of an account saved before 012_private.sql has the token of its browser too)
  it('takes no token for a preset of an account: its owner signs in, a private one is not there', async () => {
    editable({ ownerId: OTHER_ID });
    const { status, body } = await update();
    expect(status).toBe(401);
    expect(body).toEqual({ error: 'Sign in to edit your preset' });
    editable({ ownerId: OTHER_ID, private: true });
    const missing = await update();
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Preset not found' });
    expect(mockSql.find(Q.update)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  describe('of an account', () => {
    const updateAs = async (body: unknown = { name: 'New name', data }, origin: string | null = SITE) => {
      const response = await handler(sessionRequest('PUT', `/api/presets/${ID}`, body, origin), context);
      await settled();
      return { status: response.status, body: await response.json() };
    };

    beforeEach(() => signedIn());

    it('lets its owner overwrite it by its session, without a token', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID });
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      mockSql.respond(Q.update, updated(null));
      expect((await updateAs()).status).toBe(200);
      expect(mockSql.find(Q.editable)[0].text).toContain(
        'name, owner_id AS "ownerId", private, clip_id AS "clipId", pack_id AS "packId"'
      );
      expect(mockSql.find(Q.update)).toHaveLength(1);
    });

    it('refuses another account with 403, and tells of a private preset of another nothing (404)', async () => {
      editable({ editTokenHash: null, ownerId: OTHER_ID });
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      expect((await updateAs()).status).toBe(403);
      editable({ editTokenHash: null, ownerId: OTHER_ID, private: true });
      expect(await updateAs()).toEqual({ status: 404, body: { error: 'Preset not found' } });
      expect(mockSql.find(Q.update)).toHaveLength(0);
    });

    it('refuses the session of a page of another site with 403', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID });
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      expect(await updateAs(undefined, 'https://evil.example')).toEqual({
        status: 403,
        body: { error: 'Forbidden' },
      });
      expect(mockSql.find(SESSION_QUERY)).toHaveLength(0);
    });

    it('makes a new clip of its own as the preset is, and purges it where it changed', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, private: true });
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      mockSql.respond(Q.update, updated(CLIP_ID));
      mockSql.respond(Q.followPrivate, [{ id: CLIP_ID }]);
      const { status, body } = await updateAs({ name: 'New name', data, clipId: CLIP_ID });
      expect(status).toBe(200);
      expect(body.clips).toEqual([{ id: CLIP_ID, private: true }]);
      const [follow] = mockSql.find(Q.followPrivate);
      expect(follow.values).toEqual([[CLIP_ID], USER_ID, USER_ID]);
      // (never one a public preset or a preset of another plays: a private one of another would open with it)
      expect(follow.text).toContain(
        'AND NOT EXISTS ( SELECT 1 FROM presets p WHERE p.clip_id = c.id AND (NOT p.private OR p.owner_id IS DISTINCT FROM $3))'
      );
      expect(follow.text).toContain('AND NOT EXISTS (SELECT 1 FROM pack_items i WHERE i.clip_id = c.id)');
      expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`, `clip-${CLIP_ID}`] });
    });

    it('refuses a private clip of another account as one not there', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID });
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      mockSql.respond(Q.clipRefused, [{ '?column?': 1 }]);
      expect(await updateAs({ name: 'New name', data, clipId: CLIP_ID })).toEqual({
        status: 400,
        body: { error: 'Clip not found' },
      });
      expect(mockSql.find(Q.clipRefused)[0].values).toEqual([CLIP_ID, USER_ID]);
      expect(mockSql.find(Q.update)).toHaveLength(0);
    });
  });

  it('refuses an edit without a token nor a session with 403', async () => {
    editable({});
    const { status, body } = await update({ name: 'New name', data });
    expect(status).toBe(403);
    expect(body).toEqual({ error: 'You can only edit presets saved from this browser' });
    expect(mockSql.find(Q.update)).toHaveLength(0);
  });

  it('rejects a name of another preset with 409', async () => {
    editable({});
    mockSql.respond(Q.update, pgError('23505', 'presets_public_name_key'));
    const { status, body } = await update();
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'Name “New name” is already taken' });
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it('rejects a name of the presets of the account of its owner with 409', async () => {
    editable({});
    mockSql.respond(Q.update, pgError('23505', 'presets_owner_name_key'));
    expect((await update()).status).toBe(409);
  });

  // (until 013_private_unique.sql: the unique name and sound of the whole table, which Postgres tells first)
  describe('under the keys of the whole table', () => {
    const row = (id: string, name: string, ownerId: string | null, isPrivate: boolean) => ({
      id,
      name,
      clipId: null,
      ...INFO_ROW,
      ownerId,
      private: isPrivate,
      hidden: false,
    });

    it('rejects a name with 409', async () => {
      editable({});
      mockSql.respond(Q.update, pgError('23505', 'presets_name_key'));
      const { status, body } = await update();
      expect(status).toBe(409);
      expect(body).toEqual({ error: 'Name “New name” is already taken' });
    });

    it('rejects a sound with 409 and returns the preset it meets', async () => {
      editable({});
      mockSql.respond(Q.update, pgError('23505', 'presets_hash_key'));
      mockSql.respond(Q.findByHash, [row(OTHER_ID, 'Other', null, false)]);
      const { status, body } = await update();
      expect(status).toBe(409);
      expect(body).toEqual({ error: 'This sound is already saved as “Other”', id: OTHER_ID, name: 'Other' });
    });

    // (a private one of another: nothing of it told)
    it('rejects a sound of a preset it may not meet with 409', async () => {
      editable({});
      mockSql.respond(Q.update, pgError('23505', 'presets_hash_key'));
      const { status, body } = await update();
      expect(status).toBe(409);
      expect(body).toEqual({ error: 'Another preset has the same sound' });
      expect(purgeCacheMock).not.toHaveBeenCalled();
    });
  });

  it('rejects a sound of another public preset with 409 and returns that preset', async () => {
    editable({});
    mockSql.respond(Q.update, pgError('23505', 'presets_public_hash_key'));
    mockSql.respond(Q.findByHash, [
      {
        id: OTHER_ID,
        name: 'Other',
        clipId: null,
        ...INFO_ROW,
        ownerId: null,
        private: false,
        hidden: false,
      },
    ]);
    const { status, body } = await update();
    expect(status).toBe(409);
    expect(body).toEqual({ error: 'This sound is already saved as “Other”', id: OTHER_ID, name: 'Other' });
    expect(mockSql.find(Q.findByHash)[0].values).toEqual([presetHash(data)]);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  // (a private one never meets a public one of the sound: the indexes; a private one of another is none of its business)
  it('rejects a sound of another preset of the account with 409 and returns that preset', async () => {
    signedIn();
    editable({ editTokenHash: null, ownerId: USER_ID, private: true });
    mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
    mockSql.respond(Q.update, pgError('23505', 'presets_owner_hash_key'));
    mockSql.respond(Q.findByHash, [
      {
        id: uuid(5),
        name: 'Public',
        clipId: null,
        ...INFO_ROW,
        ownerId: null,
        private: false,
        hidden: false,
      },
      {
        id: OTHER_ID,
        name: 'Mine',
        clipId: null,
        ...INFO_ROW,
        ownerId: USER_ID,
        private: true,
        hidden: false,
      },
    ]);
    const response = await handler(
      sessionRequest('PUT', `/api/presets/${ID}`, { name: 'My Pad', data }),
      context
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'This sound is already saved as “Mine”',
      id: OTHER_ID,
      name: 'Mine',
    });
    expect(mockSql.find(Q.findByHash)[0].values).toEqual([presetHash(data), USER_ID]);
  });

  it('fails with 500 on other database errors', async () => {
    editable({});
    mockSql.respond(Q.update, new Error('deadlock'));
    expect((await update()).status).toBe(500);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid JSON', '{'],
    ['a short token', { name: 'New name', data, editToken: 'short' }],
    ['a profane name', { name: 'fuck', data, editToken: EDIT_TOKEN }],
    [
      'a profane description',
      { name: 'New name', data, editToken: EDIT_TOKEN, info: { description: 'shit' } },
    ],
    [
      'a profane name of a macro',
      {
        name: 'New name',
        data: { ...data, mac: { n3: 'fuck' }, mod: { 'macro3:osc1.wave': 0.5 } },
        editToken: EDIT_TOKEN,
      },
    ],
    ['an unknown tag', { name: 'New name', data, editToken: EDIT_TOKEN, info: { tags: ['loud'] } }],
    ['a clip id that is not a uuid', { name: 'New name', data, editToken: EDIT_TOKEN, clipId: 'clip' }],
    [
      'a filter type it does not know',
      { name: 'New name', data: { ...data, filter: { t: 'comb', res: 80 } }, editToken: EDIT_TOKEN },
    ],
  ])('rejects %s with 400', async (_, body) => {
    editable({});
    expect((await update(body)).status).toBe(400);
    expect(mockSql.find(Q.update)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });
});

describe('PUT /api/presets/:id/info', () => {
  const INFO_BODY = {
    category: 'fx',
    subcategory: 'game',
    description: ' Coins  and jumps ',
    tags: ['bright'],
  };
  const edit = (body: unknown = { editToken: EDIT_TOKEN, info: INFO_BODY }, id = ID) =>
    call('PUT', `/api/presets/${id}/info`, body);
  const editable = (row: Partial<EditableRow>) => mockSql.respond(Q.editable, [{ ...EDITABLE_ROW, ...row }]);
  // the row the update returns: what it set
  const RETURNING = 'RETURNING name, category, subcategory, description, tags, private, pack_id AS "packId"';
  beforeEach(() =>
    mockSql.respond(Q.info, ({ values }) => [
      {
        name: 'Old name',
        category: values[0],
        subcategory: values[1],
        description: values[2],
        tags: values[3],
        private: false,
        packId: null,
      },
    ])
  );

  it('writes the info alone, the sound, name and hash as they are, and purges the preset', async () => {
    editable({});
    const { status, body } = await edit();
    expect(status).toBe(200);
    const info = { category: 'fx', subcategory: 'game', description: 'Coins and jumps', tags: ['bright'] };
    expect(body).toEqual({ id: ID, name: 'Old name', info, private: false });
    expect(mockSql.find(Q.editable)[0].values).toEqual([5, ID]);
    const [query] = mockSql.find(Q.info);
    expect(query.text).toBe(
      'UPDATE presets SET category = $1, subcategory = $2, description = $3, tags = $4::text[], ' +
        `updated_at = now() WHERE id = $5 ${RETURNING}`
    );
    expect(query.values).toEqual(['fx', 'game', 'Coins and jumps', ['bright'], ID]);
    expect(mockSql.find(Q.update)).toHaveLength(0);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
  });

  it('empties the info', async () => {
    editable({});
    const { body } = await edit({ editToken: EDIT_TOKEN, info: { description: '   ' } });
    expect(body).toEqual({ id: ID, name: 'Old name', info: INFO, private: false });
    expect(mockSql.find(Q.info)[0].values).toEqual([null, null, null, [], ID]);
  });

  it('rejects a wrong token with 403, a missing or hidden preset with 404, a quick edit with 429', async () => {
    expect((await edit()).status).toBe(404);
    editable({ editTokenHash: sha256('another token value') });
    expect((await edit()).status).toBe(403);
    editable({ hidden: true });
    expect((await edit()).status).toBe(404);
    editable({ throttled: true });
    expect((await edit()).status).toBe(429);
    expect(mockSql.find(Q.info)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid JSON', '{', 'Invalid JSON'],
    ['nothing to change', { editToken: EDIT_TOKEN }, 'Invalid info'],
    ['an empty name', { name: '  ' }, 'Invalid info'],
    ['an unknown category', { editToken: EDIT_TOKEN, info: { category: 'noise' } }, 'Invalid info'],
    ['a link', { editToken: EDIT_TOKEN, info: { description: 'www.spam.io' } }, DESCRIPTION_LINK_MESSAGE],
    [
      'a profane description',
      { editToken: EDIT_TOKEN, info: { description: 'fuck' } },
      'Please leave “fuck” out of the description',
    ],
  ])('rejects %s with 400 without a query', async (_, body, error) => {
    editable({});
    const response = await edit(body);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error });
    expect(mockSql.queries).toHaveLength(0);
  });

  it('answers 404 for an invalid id and 405 for another method', async () => {
    expect((await edit(undefined, 'nope')).status).toBe(404);
    expect((await call('GET', `/api/presets/${ID}/info`)).status).toBe(405);
  });

  it('renames a preset or changes who sees it by the session of its owner alone, never by a token', async () => {
    editable({});
    const { status, body } = await edit({ editToken: EDIT_TOKEN, name: 'New name' });
    expect(status).toBe(401);
    expect(body).toEqual({ error: 'Sign in to rename your preset or change who sees it' });
    expect(mockSql.find(Q.rename)).toHaveLength(0);
  });

  it('takes no token for the info of a preset of an account: its owner signs in', async () => {
    editable({ ownerId: OTHER_ID });
    const { status, body } = await edit();
    expect(status).toBe(401);
    expect(body).toEqual({ error: 'Sign in to edit your preset' });
    expect(mockSql.find(Q.info)).toHaveLength(0);
  });

  describe('of its owner', () => {
    const editAs = async (body: unknown) => {
      const response = await handler(sessionRequest('PUT', `/api/presets/${ID}/info`, body), context);
      await settled();
      return { status: response.status, body: await response.json() };
    };

    beforeEach(() => {
      signedIn();
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
    });

    // (a preset of an account saved before 012_private.sql has the token of its browser too)
    it('renames a preset of its own whose token the browser sent too', async () => {
      editable({ editTokenHash: sha256(EDIT_TOKEN), ownerId: USER_ID });
      mockSql.respond(Q.info, [{ ...INFO_ROW, name: 'New name', private: false, packId: null }]);
      const { status } = await editAs({ editToken: EDIT_TOKEN, info: {}, name: 'New name' });
      expect(status).toBe(200);
    });

    it('renames it with its info, the new name of its pack purged too', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, packId: PACK_ID });
      mockSql.respond(Q.info, [{ ...INFO_ROW, name: 'New name', private: false, packId: PACK_ID }]);
      const { status, body } = await editAs({ info: {}, name: ' New  name ' });
      expect(status).toBe(200);
      expect(body).toEqual({ id: ID, name: 'New name', info: INFO, private: false });
      const [query] = mockSql.find(Q.info);
      expect(query.text).toContain('tags = $4::text[], name = $5, updated_at = now() WHERE id = $6');
      expect(query.values.slice(4)).toEqual(['New name', ID]);
      expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`, `pack-${PACK_ID}`] });
    });

    it('refuses a profane name', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID });
      expect(await editAs({ name: 'fuck' })).toEqual({
        status: 400,
        body: { error: 'Please choose another name' },
      });
    });

    // (until 013_private_unique.sql: the unique name of the whole table, which Postgres tells first)
    it('refuses a name the key of the whole table holds with 409', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID });
      mockSql.respond(Q.info, pgError('23505', 'presets_name_key'));
      expect(await editAs({ info: {}, name: 'New name' })).toEqual({
        status: 409,
        body: { error: 'Name “New name” is already taken' },
      });
      expect(purgeCacheMock).not.toHaveBeenCalled();
    });

    it('makes it private: its clip follows, its pack and the list of the packs purged with it', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, clipId: CLIP_ID, packId: PACK_ID });
      mockSql.respond(Q.rename, [{ ...INFO_ROW, name: 'Old name', private: true, packId: PACK_ID }]);
      mockSql.respond(Q.followPrivate, [{ id: CLIP_ID }]);
      const { status, body } = await editAs({ private: true });
      expect(status).toBe(200);
      expect(body).toEqual({
        id: ID,
        name: 'Old name',
        info: INFO,
        private: true,
        clips: [{ id: CLIP_ID, private: true }],
      });
      const [query] = mockSql.find(Q.rename);
      // (who sees it is no edit of the preset: its date stays)
      expect(query.text).toBe(`UPDATE presets SET private = $1 WHERE id = $2 ${RETURNING}`);
      // (in one transaction with its clip)
      expect(query.transaction).toBe(true);
      const [follow] = mockSql.find(Q.followPrivate);
      expect(follow.values).toEqual([[CLIP_ID], USER_ID, USER_ID]);
      expect(follow.transaction).toBe(true);
      expect(purgeCacheMock).toHaveBeenCalledWith({
        tags: [`preset-${ID}`, `pack-${PACK_ID}`, 'packs', ...SUMMARY_TAGS, `clip-${CLIP_ID}`],
      });
    });

    it('makes it public again: its clip follows', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, clipId: CLIP_ID, private: true });
      mockSql.respond(Q.rename, [{ ...INFO_ROW, name: 'Old name', private: false, packId: null }]);
      mockSql.respond(Q.followPublic, [{ id: CLIP_ID }]);
      const { status, body } = await editAs({ private: false });
      expect(status).toBe(200);
      expect(body.clips).toEqual([{ id: CLIP_ID, private: false }]);
      expect(mockSql.find(Q.followPublic)[0].values).toEqual([[CLIP_ID], USER_ID]);
      expect(purgeCacheMock).toHaveBeenCalledWith({
        tags: [`preset-${ID}`, ...SUMMARY_TAGS, `clip-${CLIP_ID}`],
      });
    });

    it('opens it with the public clip of the notes of its own private one, which another public clip has', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, clipId: CLIP_ID, private: true });
      mockSql.respond(Q.rename, [{ ...INFO_ROW, name: 'Old name', private: false, packId: null }]);
      mockSql.respond(Q.sharedClip, [{ id: ID, clipId: uuid(78), from: CLIP_ID }]);
      const { status, body } = await editAs({ private: false });
      expect(status).toBe(200);
      // (its own stays private: the track that holds it takes the public one, the same notes)
      expect(body.clips).toEqual([{ id: CLIP_ID, private: true, to: uuid(78) }]);
      const [shared] = mockSql.find(Q.sharedClip);
      expect(shared.text).toContain('FROM clips c JOIN clips d ON d.hash = c.hash AND NOT d.private');
      expect(shared.text).toContain('RETURNING p.id, d.id AS "clipId", c.id AS "from"');
      expect(shared.values).toEqual([[ID], USER_ID]);
      expect(shared.transaction).toBe(true);
    });

    it('refuses to make it public where a public preset has its sound with 409', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, private: true });
      mockSql.respond(Q.rename, pgError('23505', 'presets_public_hash_key'));
      expect(await editAs({ private: false })).toEqual({
        status: 409,
        body: { error: 'A public preset has the same sound' },
      });
      expect(purgeCacheMock).not.toHaveBeenCalled();
    });

    it('refuses a public name another public preset has with 409, naming it', async () => {
      editable({ editTokenHash: null, ownerId: USER_ID, private: true, name: 'Pad' });
      mockSql.respond(Q.rename, pgError('23505', 'presets_public_name_key'));
      expect(await editAs({ private: false })).toEqual({
        status: 409,
        body: { error: 'Name “Pad” is already taken' },
      });
      expect(mockSql.find(Q.followPublic)).toHaveLength(0);
      expect(purgeCacheMock).not.toHaveBeenCalled();
    });

    it('tells another account of a private preset nothing (404)', async () => {
      editable({ editTokenHash: null, ownerId: OTHER_ID, private: true });
      expect((await editAs({ private: false })).status).toBe(404);
    });
  });
});

describe('POST /api/presets/:id/opened', () => {
  const open = (body: unknown = { editToken: EDIT_TOKEN }, id = ID) =>
    call('POST', `/api/presets/${id}/opened`, body);

  it('marks a visible preset with this edit token as opened by its author, once a day', async () => {
    const { status, body } = await open();
    expect(status).toBe(204);
    expect(body).toBeUndefined();

    expect(mockSql.queries).toHaveLength(1);
    const [query] = mockSql.find(Q.opened);
    expect(query.text).toBe(
      'UPDATE presets SET author_opened_at = now() WHERE id = $1 AND edit_token_hash = $2 AND NOT hidden ' +
        "AND (author_opened_at IS NULL OR author_opened_at < now() - interval '1 day')"
    );
    expect(query.values).toEqual([ID, sha256(EDIT_TOKEN)]);
  });

  it('returns 404 for an invalid id without a query', async () => {
    expect((await open(undefined, 'not-a-uuid')).status).toBe(404);
    expect(mockSql.queries).toHaveLength(0);
  });

  it.each([
    ['invalid JSON', '{'],
    ['a missing token', {}],
    ['a short token', { editToken: 'short' }],
  ])('rejects %s with 400 without a query', async (_, body) => {
    const response = await open(body);
    expect(response.status).toBe(400);
    expect(mockSql.queries).toHaveLength(0);
  });

  it('fails with 500 on database errors', async () => {
    mockSql.respond(Q.opened, new Error('connection refused'));
    expect((await open()).status).toBe(500);
  });
});

describe('GET /api/presets/:id', () => {
  const row = { id: ID, name: 'Pad', data, createdAt: '2026-01-01T00:00:00Z' };
  const rest = { ...INFO_ROW, factory: false, features: [], aiGenerated: false };
  const answered = { info: INFO, factory: false, features: [], pack: null };
  const noClip = { clipId: null, clipName: null, clipData: null, ...rest };
  const clipData = { bpm: 128, length: 3840, notes: [[0, 480, 60, 100]] };

  it('returns a visible preset, kept by the CDN under its tag', async () => {
    mockSql.respond(Q.get, [{ ...row, ...noClip }]);
    const { status, body, headers } = await call('GET', `/api/presets/${ID}`);
    expect(status).toBe(200);
    expect(body).toEqual({ ...row, clip: null, ...answered });
    expect(headers.get('Cache-Control')).toBe(BROWSER_REVALIDATE);
    expect(headers.get('Netlify-CDN-Cache-Control')).toBe(PRESET_CDN_CACHE);
    expect(headers.get('Netlify-Cache-Tag')).toBe(`preset-${ID}`);
    // a day, a minute stale at most: one deleted, hidden or not purged is never answered the week of a list
    expect(PRESET_CDN_CACHE).toBe('public, durable, s-maxage=86400, stale-while-revalidate=60');

    const [query] = mockSql.find(Q.get);
    expect(query.values).toEqual([ID]);
    expect(query.text).toContain('LEFT JOIN clips c ON c.id = p.clip_id');
    expect(query.text).toContain('AND NOT p.hidden');
  });

  it('returns the clip it opens with, its name in it', async () => {
    mockSql.respond(Q.get, [{ ...row, clipId: CLIP_ID, clipName: 'Riff', clipData, ...rest }]);
    const { body, headers } = await call('GET', `/api/presets/${ID}`);
    expect(body).toEqual({
      ...row,
      clip: { id: CLIP_ID, clip: { ...clipData, name: 'Riff' } },
      ...answered,
      features: ['clip'],
    });
    // an update of the clip purges the presets that open with it
    expect(headers.get('Netlify-Cache-Tag')).toBe(`preset-${ID},clip-${CLIP_ID}`);

    mockSql.respond(Q.get, [{ ...row, clipId: CLIP_ID, clipName: null, clipData, ...rest }]);
    expect((await call('GET', `/api/presets/${ID}`)).body.clip).toEqual({ id: CLIP_ID, clip: clipData });
  });

  it('returns its info, whether it is of the synth and what it does, in the order of the icons', async () => {
    const info = { category: 'fx', subcategory: 'game', description: 'Coins', tags: ['bright'] };
    mockSql.respond(Q.get, [
      { ...row, ...noClip, ...info, factory: true, features: ['tempo-sync', 'mono'], aiGenerated: true },
    ]);
    const { body } = await call('GET', `/api/presets/${ID}`);
    expect(body).toEqual({
      ...row,
      clip: null,
      info,
      factory: true,
      features: ['ai', 'tempo-sync', 'mono'],
      pack: null,
    });
    expect(mockSql.find(Q.get)[0].text).toContain(
      'p.category, p.subcategory, p.description, p.tags, p.factory, p.features, p.ai_generated AS "aiGenerated"'
    );
  });

  it('returns its pack, kept by the CDN under the tag of the pack too (its writes purge it)', async () => {
    mockSql.respond(Q.get, [{ ...row, ...noClip, packId: PACK_ID, ...PACK_ROW }]);
    const { body, headers } = await call('GET', `/api/presets/${ID}`);
    expect(body).toEqual({ ...row, clip: null, ...answered, pack: PACK });
    expect(headers.get('Netlify-Cache-Tag')).toBe(`preset-${ID},pack-${PACK_ID}`);
    // a hidden pack is none
    expect(mockSql.find(Q.get)[0].text).toContain(
      'pk.id AS "packId", pk.slug AS "packSlug", pk.name AS "packName", p.private, p.owner_id AS "ownerId" ' +
        'FROM presets p LEFT JOIN clips c ON c.id = p.clip_id LEFT JOIN packs pk ON pk.id = p.pack_id AND NOT pk.hidden'
    );
  });

  it('returns 404 for a missing or hidden preset, never cached', async () => {
    const { status, body, headers } = await call('GET', `/api/presets/${ID}`);
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'Preset not found' });
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(headers.get('Netlify-CDN-Cache-Control')).toBeNull();
  });

  it('returns 404 for an invalid id without a query', async () => {
    expect((await call('GET', '/api/presets/123')).status).toBe(404);
    expect(mockSql.queries).toHaveLength(0);
  });

  describe('private', () => {
    const own = { ...row, ...noClip, private: true, ownerId: USER_ID };
    const get = async (origin: string | null = null) => {
      const response = await handler(sessionRequest('GET', `/api/presets/${ID}`, undefined, origin), context);
      return { status: response.status, headers: response.headers, body: await response.json() };
    };

    beforeEach(() => signedIn());

    it('opens for its owner alone, by its session, never kept', async () => {
      mockSql.respond(Q.get, [own]);
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      const { status, headers, body } = await get();
      expect(status).toBe(200);
      expect(body).toEqual({ ...row, clip: null, ...answered, private: true });
      expect(headers.get('Cache-Control')).toBe('private, no-store');
      expect(headers.get('Netlify-CDN-Cache-Control')).toBeNull();
      expect(headers.get('Netlify-Cache-Tag')).toBeNull();
    });

    it('opens with its private clip', async () => {
      mockSql.respond(Q.get, [
        { ...own, clipId: CLIP_ID, clipName: null, clipData, clipPrivate: true, clipOwnerId: USER_ID },
      ]);
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      // (its owner knows it private: its link opens for it alone)
      expect((await get()).body.clip).toEqual({ id: CLIP_ID, clip: clipData, private: true });
    });

    it('never opens with a private clip of another account', async () => {
      mockSql.respond(Q.get, [
        { ...own, clipId: CLIP_ID, clipName: null, clipData, clipPrivate: true, clipOwnerId: OTHER_ID },
      ]);
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      expect((await get()).body.clip).toBeNull();
    });

    it('is not there for anyone else: the 404 of a preset not there, never cached', async () => {
      mockSql.respond(Q.get, [own]);
      mockSql.respond(SESSION_QUERY, [{ userId: OTHER_ID }]);
      const other = await get();
      expect(other.status).toBe(404);
      expect(other.body).toEqual({ error: 'Preset not found' });
      expect(other.headers.get('Cache-Control')).toBe('no-store');
      // a guest; the owner's cookie sent by a page of another site
      const guest = await call('GET', `/api/presets/${ID}`);
      expect(guest.status).toBe(404);
      mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
      expect((await get('https://evil.example')).status).toBe(404);
    });

    it('never opens a public preset with a private clip', async () => {
      mockSql.respond(Q.get, [
        { ...row, ...rest, clipId: CLIP_ID, clipName: null, clipData, clipPrivate: true },
      ]);
      const { body, headers } = await call('GET', `/api/presets/${ID}`);
      expect(body.clip).toBeNull();
      expect(headers.get('Netlify-Cache-Tag')).toBe(`preset-${ID}`);
    });
  });
});

describe('GET /api/presets/name-available', () => {
  const check = (name?: string) =>
    call(
      'GET',
      `/api/presets/name-available${name === undefined ? '' : `?name=${encodeURIComponent(name)}`}`
    );

  it('reports a free name', async () => {
    const { status, body } = await check('Pad');
    expect(status).toBe(200);
    expect(body).toEqual({ available: true });
  });

  it('reports a taken name', async () => {
    mockSql.respond(Q.nameTaken, [{ '?column?': 1 }]);
    expect((await check('Pad')).body).toEqual({ available: false });
  });

  it('normalizes the name before the lookup', async () => {
    await check('  My   Pad ');
    expect(mockSql.find(Q.nameTaken)[0].values).toEqual(['My Pad']);
  });

  it.each([undefined, '', '   ', 'x'.repeat(PRESET_NAME_MAX_LENGTH + 1)])(
    'rejects %p with 400',
    async (name) => {
      const { status, body } = await check(name);
      expect(status).toBe(400);
      expect(body).toEqual({ error: 'Invalid name' });
      expect(mockSql.queries).toHaveLength(0);
    }
  );

  it('checks a name of a guest among the public presets, private=1 and except of a guest too', async () => {
    await call('GET', `/api/presets/name-available?name=Pad&private=1&except=${ID}`);
    const [taken] = mockSql.find(Q.nameTaken);
    expect(taken.text).toContain('AND (NOT private ) LIMIT 1');
    expect(taken.values).toEqual(['Pad']);
  });

  it('rejects an except that is no id with 400', async () => {
    const { status } = await call('GET', '/api/presets/name-available?name=Pad&except=x');
    expect(status).toBe(400);
    expect(mockSql.queries).toHaveLength(0);
  });

  // Edit info of a private preset of the account made public under its name: its own name is no other's
  it('checks a name of an account except a preset of its own', async () => {
    signedIn();
    mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
    await handler(
      sessionRequest(
        'GET',
        `/api/presets/name-available?name=Pad&except=${ID.toUpperCase()}`,
        undefined,
        null
      ),
      context
    );
    const [taken] = mockSql.find(Q.nameTaken);
    expect(taken.text).toBe(
      'SELECT 1 FROM presets WHERE lower(name) = lower($1) AND id <> $2 AND (NOT private OR owner_id = $3) LIMIT 1'
    );
    expect(taken.values).toEqual(['Pad', ID, USER_ID]);
  });

  it.each([
    ['a public one among the public presets and those of the account', '', '(NOT private OR owner_id = $2)'],
    ['a private one among those of the account', '&private=1', '(false OR owner_id = $2)'],
  ])('checks a name of an account, %s, never kept', async (_, query, condition) => {
    signedIn();
    mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
    const response = await handler(
      sessionRequest('GET', `/api/presets/name-available?name=Pad${query}`, undefined, null),
      context
    );
    expect(await response.json()).toEqual({ available: true });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const [taken] = mockSql.find(Q.nameTaken);
    expect(taken.text).toContain(condition);
    expect(taken.values).toEqual(['Pad', USER_ID]);
  });
});

// the rank of popular: the featured presets first, then the score (a preset saved since the scores were made has none:
// the share of its kind as they were counted, 0 before any listens); of equal ranks one with a clip first, then the
// newer one
const RANK =
  '(p.featured::int + COALESCE(s.score, (SELECT k.share FROM kind_shares k WHERE k.factory = p.factory), 0))';
const POPULAR_ORDER = `${RANK} DESC, p.clip_id IS NOT NULL DESC, p.created_at DESC, p.id DESC`;

describe('GET /api/presets/top', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, i) => listRow(i));
  const items = (count: number) => Array.from({ length: count }, (_, i) => listItem(i));

  it('returns at most 50 presets in one query, cached for 5 minutes', async () => {
    mockSql.respond(Q.top, rows(50));
    const { status, body, headers } = await call('GET', '/api/presets/top');
    expect(status).toBe(200);
    expect(body).toEqual(items(50));
    expect(headers.get('Cache-Control')).toBe('public, s-maxage=300');
    // (a preset made private or public, or deleted, purges it)
    expect(headers.get('Netlify-Cache-Tag')).toBe('presets-top');
    expect(mockSql.queries).toHaveLength(1);
    expect(mockSql.find(Q.top)[0].values).toEqual([50]);
  });

  it('takes every visible featured preset and the visible presets above the popular threshold', async () => {
    await call('GET', '/api/presets/top');
    const [query] = mockSql.find(Q.top);
    expect(query.text).toContain('FROM presets p LEFT JOIN preset_scores s ON s.preset_id = p.id');
    expect(query.text).toContain(
      'WHERE NOT p.hidden AND NOT p.private AND (p.featured OR s.popular) ORDER BY'
    );
  });

  it('puts featured presets first whatever their score, the rest by score: the order of popular', async () => {
    await call('GET', '/api/presets/top');
    const [query] = mockSql.find(Q.top);
    expect(query.text).toContain(`ORDER BY ${POPULAR_ORDER} LIMIT`);
  });

  it('shows unique users of featured presets below the popular threshold, 0 without a score', async () => {
    await call('GET', '/api/presets/top');
    const [query] = mockSql.find(Q.top);
    expect(query.text).toContain('COALESCE(s.unique_users, 0) AS "uniqueUsers"');
  });

  it('returns featured presets on a cold start', async () => {
    mockSql.respond(Q.top, rows(1));
    expect((await call('GET', '/api/presets/top')).body).toEqual(items(1));
  });

  it('gives each its info, origin and features: of its data, its clip and AI, in the order of the icons', async () => {
    const info = { category: 'fx', subcategory: 'game', description: 'Coins', tags: ['bright'] };
    mockSql.respond(Q.top, [
      listRow(0, {
        ...info,
        factory: true,
        features: ['glide', 'tempo-sync'],
        hasClip: true,
        aiGenerated: true,
      }),
    ]);
    const { body } = await call('GET', '/api/presets/top');
    expect(body).toEqual([
      listItem(0, { ...info, factory: true, features: ['clip', 'ai', 'tempo-sync', 'glide'] }),
    ]);
    expect(mockSql.find(Q.top)[0].text).toContain(
      'p.factory, p.features, p.clip_id IS NOT NULL AS "hasClip", p.ai_generated AS "aiGenerated"'
    );
  });

  it('gives each the pack it is of, none of a hidden pack', async () => {
    mockSql.respond(Q.top, [listRow(0, PACK_ROW), listRow(1, { packSlug: null, packName: null })]);
    expect((await call('GET', '/api/presets/top')).body).toEqual([listItem(0, { pack: PACK }), listItem(1)]);
    expect(mockSql.find(Q.top)[0].text).toContain(
      'pk.slug AS "packSlug", pk.name AS "packName" FROM presets p ' +
        'LEFT JOIN preset_scores s ON s.preset_id = p.id LEFT JOIN packs pk ON pk.id = p.pack_id AND NOT pk.hidden ' +
        'WHERE NOT p.hidden AND NOT p.private'
    );
  });

  it('gives the popular presets to a query of a filter (an older browser)', async () => {
    mockSql.respond(Q.top, rows(2));
    const { status, body } = await call('GET', '/api/presets/top?category=fx&subcategory=game&tags=dark');
    expect(status).toBe(200);
    expect(body).toEqual(items(2));
    const [query] = mockSql.find(Q.top);
    expect(query.text).toContain(
      'WHERE NOT p.hidden AND NOT p.private AND (p.featured OR s.popular) ORDER BY'
    );
    expect(query.values).toEqual([50]);
  });
});

describe('GET /api/presets/counts', () => {
  it('counts the visible presets of each category and subcategory, cached for 5 minutes', async () => {
    mockSql.respond(Q.counts, [
      { category: null, subcategory: null, count: 10 },
      { category: 'fx', subcategory: null, count: 3 },
      { category: 'fx', subcategory: 'game', count: 5 },
      { category: 'fx', subcategory: 'magic', count: 2 },
      { category: 'drums', subcategory: null, count: 1 },
    ]);
    const { status, body, headers } = await call('GET', '/api/presets/counts');
    expect(status).toBe(200);
    expect(body).toEqual({
      total: 21,
      categories: {
        fx: { count: 10, subcategories: { game: 5, magic: 2 } },
        drums: { count: 1, subcategories: {} },
      },
    });
    expect(headers.get('Cache-Control')).toBe('public, s-maxage=300');
    expect(headers.get('Netlify-Cache-Tag')).toBe('presets-counts');
    expect(mockSql.find(Q.counts)[0].text).toBe(
      'SELECT category, subcategory, count(*)::int AS count FROM presets p WHERE NOT p.hidden AND NOT p.private ' +
        'GROUP BY category, subcategory'
    );
  });

  it('answers 405 for another method', async () => {
    expect((await call('POST', '/api/presets/counts')).status).toBe(405);
  });
});

describe('GET /api/presets', () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, i) => listRow(i, { cursorKey: `key-${i}` }));
  const list = (query = '') => call('GET', `/api/presets${query}`);
  const POPULAR_KEY = '[0.4,true,"2026-11-23T20:08:00.123456+00:00"]';

  it('returns the newest visible presets by default, how many there are on the first page', async () => {
    mockSql.respond(Q.list, rows(2));
    mockSql.respond(Q.total, [{ total: 2 }]);
    const { status, body, headers } = await list();
    expect(status).toBe(200);
    expect(body).toEqual({ items: [listItem(0), listItem(1)], nextCursor: null, total: 2 });
    expect(headers.get('Cache-Control')).toBe('public, s-maxage=60');
    expect(headers.get('Netlify-Cache-Tag')).toBe('presets-lists');

    const [query] = mockSql.find(Q.list);
    expect(query.text).toContain('p.created_at::text AS "cursorKey"');
    expect(query.text).toContain('WHERE NOT p.hidden');
    expect(query.text).toContain('ORDER BY p.created_at DESC, p.id DESC');
    expect(query.text).not.toContain('ILIKE');
    expect(query.values).toEqual([31]);
  });

  it('returns a cursor of the last item when there are more rows', async () => {
    mockSql.respond(Q.list, rows(31));
    const { body } = await list();
    expect(body.items).toHaveLength(30);
    expect(body.items[29]).toEqual(listItem(29));
    expect(decodeCursor(body.nextCursor)).toEqual(['key-29', uuid(29)]);
  });

  it('returns no cursor for exactly one page', async () => {
    mockSql.respond(Q.list, rows(30));
    expect((await list()).body.nextCursor).toBeNull();
  });

  it.each([
    [
      'new',
      'p.created_at::text',
      '(p.created_at, p.id) < ($1::timestamptz, $2::uuid)',
      'p.created_at DESC, p.id DESC',
    ],
    ['name', 'p.name', '(p.name, p.id) > ($1, $2::uuid)', 'p.name, p.id'],
  ])('continues %s sort after the key of the cursor, asking no preset', async (sort, key, after, order) => {
    mockSql.respond(Q.list, rows(31));
    const first = await list(`?sort=${sort}`);
    const [firstQuery] = mockSql.find(Q.list);
    expect(firstQuery.text).toContain(`${key} AS "cursorKey"`);
    expect(firstQuery.text).toContain(`ORDER BY ${order}`);
    expect(firstQuery.text).not.toContain(after);

    await list(`?sort=${sort}&cursor=${first.body.nextCursor}`);
    const [, nextQuery] = mockSql.find(Q.list);
    expect(nextQuery.text).toContain(`AND ${after}`);
    expect(nextQuery.values).toEqual(['key-29', uuid(29), 31]);
    expect(mockSql.find(Q.anchor)).toHaveLength(0);
  });

  it('counts the presets of the filter on the first page alone, a next page tells no number', async () => {
    mockSql.respond(Q.list, rows(31));
    mockSql.respond(Q.total, [{ total: 75 }]);
    const first = await list('?category=bass&tags=dark&q=acid');
    expect(first.body.total).toBe(75);
    const [count] = mockSql.find(Q.total);
    const [query] = mockSql.find(Q.list);
    // the conditions of the list, no order nor limit
    expect(count.text).toBe(
      'SELECT count(*)::int AS total FROM presets p LEFT JOIN preset_scores s ON s.preset_id = p.id ' +
        'WHERE NOT p.hidden AND NOT p.private AND p.category = $1 ' +
        'AND p.tags @> $2::text[] AND (p.name ILIKE $3 OR p.description ILIKE $4 )'
    );
    expect(count.values).toEqual(query.values.slice(0, -1));

    const next = await list(`?category=bass&tags=dark&q=acid&cursor=${first.body.nextCursor}`);
    expect(next.body).not.toHaveProperty('total');
    expect(mockSql.find(Q.total)).toHaveLength(1);
  });

  it('continues popular sort after the cursor: its rank, its clip, its creation', async () => {
    mockSql.respond(Q.list, [...rows(29), listRow(29, { cursorKey: POPULAR_KEY }), listRow(30)]);
    const first = await list('?sort=popular');
    const [firstQuery] = mockSql.find(Q.list);
    expect(firstQuery.text).toContain(
      `json_build_array(${RANK}, p.clip_id IS NOT NULL, p.created_at)::text AS "cursorKey"`
    );
    expect(firstQuery.text).toContain(`ORDER BY ${POPULAR_ORDER} LIMIT`);
    expect(decodeCursor(first.body.nextCursor)).toEqual([POPULAR_KEY, uuid(29)]);

    // the preset of the cursor is no longer listed (hidden since): after the key of the cursor
    await list(`?sort=popular&cursor=${first.body.nextCursor}`);
    const [anchorQuery] = mockSql.find(Q.anchor);
    expect(anchorQuery.text).toBe(
      `SELECT json_build_array(${RANK}, p.clip_id IS NOT NULL, p.created_at)::text AS "anchorKey" ` +
        'FROM presets p LEFT JOIN preset_scores s ON s.preset_id = p.id WHERE NOT p.hidden AND NOT p.private AND p.id = $1::uuid'
    );
    expect(anchorQuery.values).toEqual([uuid(29)]);
    const [, nextQuery] = mockSql.find(Q.list);
    expect(nextQuery.text).toContain(
      `AND (${RANK}, p.clip_id IS NOT NULL, p.created_at, p.id) < ($1::float8, $2::boolean, $3::timestamptz, $4::uuid)`
    );
    expect(nextQuery.values).toEqual([0.4, true, '2026-11-23T20:08:00.123456+00:00', uuid(29), 31]);
  });

  it('continues popular sort after the preset of the cursor where it is now: the scores were counted again', async () => {
    // the share of its kind went up since the page before: the presets nobody has heard with it
    mockSql.respond(Q.anchor, [{ anchorKey: '[0.4131,true,"2026-11-23T20:08:00.123456+00:00"]' }]);
    await list(`?sort=popular&cursor=${encodeCursor([POPULAR_KEY, uuid(29)])}`);
    const [nextQuery] = mockSql.find(Q.list);
    expect(nextQuery.values).toEqual([0.4131, true, '2026-11-23T20:08:00.123456+00:00', uuid(29), 31]);
  });

  it.each([
    ['not JSON', 'key-29'],
    ['a key of before (its rank alone)', '2.4'],
    ['a key of three other things', '["0.4",true,"2026-11-23"]'],
    ['a short key', '[0.4,true]'],
  ])('rejects a cursor of popular with %s with 400', async (_, key) => {
    const { status, body } = await list(`?sort=popular&cursor=${encodeCursor([key, ID])}`);
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Invalid cursor' });
    expect(mockSql.queries).toHaveLength(0);
  });

  it('searches by name and description with escaped LIKE wildcards and no caching', async () => {
    const { headers } = await list(`?q=${encodeURIComponent(' 50%_off\\ ')}`);
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(headers.get('Netlify-Cache-Tag')).toBeNull();
    const [query] = mockSql.find(Q.list);
    expect(query.text).toContain('AND (p.name ILIKE $1 OR p.description ILIKE $2 )');
    expect(query.values).toEqual(['%50\\%\\_off\\\\%', '%50\\%\\_off\\\\%', 31]);
  });

  it('searches the tags by their labels too', async () => {
    await list('?q=DAR');
    const [query] = mockSql.find(Q.list);
    expect(query.text).toContain('AND (p.name ILIKE $1 OR p.description ILIKE $2 OR p.tags && $3::text[])');
    expect(query.values).toEqual(['%DAR%', '%DAR%', ['dark'], 31]);
  });

  it('filters by a category, a subcategory, tags, features and an origin, the sort and cursor kept', async () => {
    await list('?category=bass&subcategory=sub&tags=dark&features=glide,tempo-sync&origin=factory&sort=name');
    const [query] = mockSql.find(Q.list);
    expect(query.text).toContain(
      'WHERE NOT p.hidden AND NOT p.private AND p.category = $1 AND p.subcategory = $2 AND p.tags @> $3::text[] ' +
        'AND p.features @> $4::text[] AND p.factory ORDER BY p.name, p.id'
    );
    expect(query.values).toEqual(['bass', 'sub', ['dark'], ['glide', 'tempo-sync'], 31]);
  });

  it('caches a filtered list without a search', async () => {
    const { headers } = await list('?category=pad');
    expect(headers.get('Cache-Control')).toBe('public, s-maxage=60');
    // (a preset made private or public, or deleted, purges them all)
    expect(headers.get('Netlify-Cache-Tag')).toBe('presets-lists');
  });

  it('gives the presets of a list of the browser in its order, those still there, when each is deleted, never cached', async () => {
    const EXPIRES = '2027-03-01T10:00:00.000Z';
    mockSql.respond(Q.byIds, [listRow(2, { expires: EXPIRES }), listRow(1, { expires: null })]);
    const ids = [uuid(2), uuid(9), uuid(1).toUpperCase()];
    const { status, body, headers } = await list(`?ids=${ids.join(',')}`);
    expect(status).toBe(200);
    expect(body).toEqual({
      items: [listItem(2, { expires: EXPIRES }), listItem(1, { expires: null })],
      nextCursor: null,
    });
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(mockSql.find(Q.list)).toHaveLength(0);
    const [query] = mockSql.find(Q.byIds);
    // (a private preset of anyone: no session)
    expect(query.text).toContain(
      'FROM presets p LEFT JOIN preset_scores s ON s.preset_id = p.id ' +
        'LEFT JOIN packs pk ON pk.id = p.pack_id AND NOT pk.hidden ' +
        'WHERE NOT p.hidden AND NOT p.private AND p.id = ANY($1::uuid[])'
    );
    // as the cleanup deletes it: a preset of an account, qualified, featured or of the synth never
    expect(query.text).toContain(
      'CASE WHEN p.owner_id IS NULL AND p.qualified_at IS NULL AND NOT p.featured AND NOT p.factory ' +
        "THEN GREATEST(p.created_at, p.updated_at, p.author_opened_at) + interval '90 days' END AS expires"
    );
    expect(query.text).toMatch(/ORDER BY array_position\(\$2::uuid\[\], p\.id\)$/);
    expect(query.values).toEqual([ids, ids]);
  });

  it('gives a private preset of a list to its owner alone, signed in: never kept', async () => {
    signedIn();
    mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
    mockSql.respond(Q.byIds, [listRow(2)]);
    const response = await handler(
      sessionRequest('GET', `/api/presets?ids=${uuid(2)}`, undefined, null),
      context
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const [query] = mockSql.find(Q.byIds);
    expect(query.text).toContain(
      'WHERE NOT p.hidden AND (NOT p.private OR p.owner_id = $1) AND p.id = ANY($2::uuid[])'
    );
    expect(query.values[0]).toBe(USER_ID);
  });

  it('rejects more than 100 ids or one that is not a uuid with 400', async () => {
    const many = Array.from({ length: 101 }, (_, i) => uuid(i)).join(',');
    expect((await list(`?ids=${many}`)).status).toBe(400);
    expect((await list('?ids=abc')).status).toBe(400);
    expect(mockSql.queries).toHaveLength(0);
  });

  it('ignores a blank search', async () => {
    await list('?q=%20%20');
    expect(mockSql.find(Q.list)[0].text).not.toContain('ILIKE');
  });

  it.each([
    ['an unknown sort', '?sort=random'],
    ['the sort top', '?sort=top'],
    ['a too long search', `?q=${'x'.repeat(PRESET_NAME_MAX_LENGTH + 1)}`],
  ])('rejects %s with 400', async (_, query) => {
    const { status, body } = await list(query);
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Invalid query' });
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['a non-uuid id', encodeCursor(['key', 'abc'])],
    ['a non-string key', encodeCursor([1, ID])],
    ['not an array', encodeCursor({ key: 'a' })],
  ])('rejects a cursor with %s with 400', async (_, cursor) => {
    const { status, body } = await list(`?cursor=${cursor}`);
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Invalid cursor' });
    expect(mockSql.queries).toHaveLength(0);
  });
});

describe('POST /api/presets/:id/report', () => {
  const report = (id = ID, body: unknown = { turnstileToken: 'turnstile' }) =>
    call('POST', `/api/presets/${id}/report`, body);

  it('stores the report and hides the preset over the threshold', async () => {
    mockSql.respond(Q.exists, [{ id: ID }]);
    const { status, body } = await report();
    expect(status).toBe(204);
    expect(body).toBeUndefined();

    expect(mockSql.find(Q.countReports)[0].values).toEqual([IP_HASH]);
    const [insert] = mockSql.find(Q.insertReport);
    expect(insert.values).toEqual([ID, IP_HASH]);
    expect(insert.text).toContain('ON CONFLICT DO NOTHING');
    const [hide] = mockSql.find(Q.hide);
    expect(hide.values).toEqual([ID, ID, 5]);
    expect(hide.text).toContain('AND NOT hidden');
    // reports never hide a preset of the synth nor a featured one
    expect(hide.text).toContain('AND NOT factory AND NOT featured');
    expect(hide.text).toContain('RETURNING id');
    expect(verifyTurnstileMock).toHaveBeenCalledWith('turnstile', '1.2.3.4');
    // under the threshold: nothing hidden, nothing purged
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it('purges the cached preset once reports hide it', async () => {
    mockSql.respond(Q.exists, [{ id: ID }]);
    mockSql.respond(Q.hide, [{ id: ID, packId: null }]);
    expect((await report()).status).toBe(204);
    expect(purgeCacheMock).toHaveBeenCalledTimes(1);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
    expect(mockSql.find(Q.hide)[0].text).toContain('RETURNING id, pack_id AS "packId"');
  });

  it('purges its pack too, which lists it no more', async () => {
    mockSql.respond(Q.exists, [{ id: ID }]);
    mockSql.respond(Q.hide, [{ id: ID, packId: PACK_ID }]);
    expect((await report()).status).toBe(204);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`, `pack-${PACK_ID}`] });
  });

  it('purges the tag of the id in lower case, as the DB gives it, whatever the case of the URL', async () => {
    mockSql.respond(Q.exists, [{ id: ID }]);
    mockSql.respond(Q.hide, [{ id: ID }]);
    expect((await report(ID.toUpperCase())).status).toBe(204);
    expect(mockSql.find(Q.hide)[0].values).toEqual([ID, ID, 5]);
    expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${ID}`] });
  });

  it('hides the preset when the purge of the cache fails, logging it', async () => {
    mockSql.respond(Q.exists, [{ id: ID }]);
    mockSql.respond(Q.hide, [{ id: ID }]);
    purgeCacheMock.mockRejectedValue(new Error('purge failed'));
    expect((await report()).status).toBe(204);
    expect(mockSql.find(Q.hide)).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith('Cache purge failed', [`preset-${ID}`], expect.any(Error));
  });

  it('takes the threshold from REPORT_HIDE_THRESHOLD', async () => {
    process.env.REPORT_HIDE_THRESHOLD = '3';
    mockSql.respond(Q.exists, [{ id: ID }]);
    await report();
    expect(mockSql.find(Q.hide)[0].values).toEqual([ID, ID, 3]);
  });

  it('limits reports to 20 per hour per IP', async () => {
    mockSql.respond(Q.countReports, [{ count: 20 }]);
    mockSql.respond(Q.exists, [{ id: ID }]);
    expect((await report()).status).toBe(429);
    expect(mockSql.find(Q.insertReport)).toHaveLength(0);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing preset, its captcha not spent', async () => {
    expect((await report()).status).toBe(404);
    expect(mockSql.find(Q.insertReport)).toHaveLength(0);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
  });

  it('refuses a report without a body (older clients)', async () => {
    const { status, body } = await call('POST', `/api/presets/${ID}/report`);
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'Invalid JSON' });
    expect(mockSql.queries).toHaveLength(0);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
  });

  it.each([{}, { turnstileToken: '' }])('refuses a report without a captcha token: %j', async (body) => {
    const { status, body: answer } = await report(ID, body);
    expect(status).toBe(400);
    expect(answer).toEqual({ error: 'Invalid report' });
    expect(mockSql.queries).toHaveLength(0);
    expect(verifyTurnstileMock).not.toHaveBeenCalled();
  });

  it('stores no report and hides nothing when the captcha fails', async () => {
    mockSql.respond(Q.exists, [{ id: ID }]);
    verifyTurnstileMock.mockResolvedValue(false);
    const { status, body } = await report();
    expect(status).toBe(403);
    expect(body).toEqual({ error: 'Captcha check failed, try again' });
    expect(mockSql.find(Q.insertReport)).toHaveLength(0);
    expect(mockSql.find(Q.hide)).toHaveLength(0);
    expect(purgeCacheMock).not.toHaveBeenCalled();
  });

  it('returns 404 for an invalid id without a query', async () => {
    expect((await report('nope')).status).toBe(404);
    expect(mockSql.queries).toHaveLength(0);
  });

  it('tells nothing of a private preset: one not there', async () => {
    await report();
    expect(mockSql.find(Q.exists)[0].text).toBe('SELECT id FROM presets WHERE id = $1 AND NOT private');
  });
});

// a request of the account of the session (USER_ID), from a page of the site
const callAs = async (method: string, path: string, body?: unknown, origin: string | null = SITE) => {
  const response = await handler(sessionRequest(method, path, body, origin), context);
  await settled();
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
};

describe('the presets of an account', () => {
  beforeEach(() => {
    signedIn();
    mockSql.respond(SESSION_QUERY, [{ userId: USER_ID }]);
  });

  describe('GET /api/presets/mine', () => {
    const MINE = /AS "savedAt"/;
    const FAVORITES = /^SELECT f\.preset_id AS "presetId" FROM favorites/;

    it('gives its presets, who sees each, when saved, and its Favorites, never kept', async () => {
      const SAVED = '2026-12-01T10:00:00.000Z';
      mockSql.respond(MINE, [
        listRow(1, { private: true, savedAt: SAVED }),
        listRow(2, { private: false, savedAt: SAVED, ...PACK_ROW }),
      ]);
      mockSql.respond(FAVORITES, [{ presetId: uuid(5) }, { presetId: uuid(1) }]);
      // a GET of a page of the site sends no Origin
      const { status, headers, body } = await callAs('GET', '/api/presets/mine', undefined, null);
      expect(status).toBe(200);
      expect(headers.get('Cache-Control')).toBe('private, no-store');
      expect(body).toEqual({
        presets: [
          listItem(1, { private: true, savedAt: SAVED }),
          listItem(2, { private: false, savedAt: SAVED, pack: PACK }),
        ],
        favorites: [uuid(5), uuid(1)],
      });
      const [mine] = mockSql.find(MINE);
      expect(mine.text).toContain(
        'WHERE NOT p.hidden AND (NOT p.private OR p.owner_id = $1) AND p.owner_id = $2 ORDER BY p.created_at DESC'
      );
      expect(mine.values).toEqual([USER_ID, USER_ID]);
      const [favorites] = mockSql.find(FAVORITES);
      expect(favorites.text).toContain(
        'WHERE f.user_id = $1 AND NOT p.hidden AND (NOT p.private OR p.owner_id = $2) ORDER BY f.created_at DESC'
      );
    });

    it('answers 401 without a session, and to a page of another site', async () => {
      expect((await call('GET', '/api/presets/mine')).status).toBe(401);
      expect((await callAs('GET', '/api/presets/mine', undefined, 'https://evil.example')).status).toBe(401);
      expect(mockSql.find(MINE)).toHaveLength(0);
    });

    it.each([
      ['POST', '/api/presets/mine'],
      ['GET', '/api/presets/mine/visibility'],
      ['GET', '/api/presets/mine/delete'],
    ])('answers 405 for %s %s', async (method, path) => {
      expect((await callAs(method, path)).status).toBe(405);
    });

    it('answers 404 for another path', async () => {
      expect((await callAs('POST', '/api/presets/mine/other')).status).toBe(404);
    });
  });

  describe('POST /api/presets/mine/visibility', () => {
    const VISIBILITY = Q.visibility;
    const TAKEN = Q.left;

    it('makes its presets private: their clips follow, their tags, packs and clips purged', async () => {
      mockSql.respond(VISIBILITY, [
        { id: uuid(1), clipId: CLIP_ID, packId: PACK_ID },
        { id: uuid(2), clipId: null, packId: null },
      ]);
      mockSql.respond(Q.followPrivate, [{ id: CLIP_ID }]);
      const { status, body } = await callAs('POST', '/api/presets/mine/visibility', {
        ids: [uuid(1).toUpperCase(), uuid(2), uuid(3)],
        private: true,
      });
      expect(status).toBe(200);
      expect(body).toEqual({
        changed: [uuid(1), uuid(2)],
        taken: [],
        duplicate: [],
        clips: [{ id: CLIP_ID, private: true }],
      });
      const [query] = mockSql.find(VISIBILITY);
      expect(query.text).toBe(
        'UPDATE presets p SET private = $1 WHERE p.id = ANY($2::uuid[]) AND p.owner_id = $3 AND NOT p.hidden ' +
          'AND p.private <> $4 RETURNING p.id, p.clip_id AS "clipId", p.pack_id AS "packId"'
      );
      expect(query.values).toEqual([true, [uuid(1), uuid(2), uuid(3)], USER_ID, true]);
      // (in one transaction with their clips)
      expect(query.transaction).toBe(true);
      expect(mockSql.find(TAKEN)).toHaveLength(0);
      const [follow] = mockSql.find(Q.followPrivate);
      expect(follow.values).toEqual([[CLIP_ID], USER_ID, USER_ID]);
      expect(follow.transaction).toBe(true);
      // (the popular presets, the counts and the lists the CDN keeps had them)
      expect(purgeCacheMock).toHaveBeenCalledWith({
        tags: [
          `preset-${uuid(1)}`,
          `preset-${uuid(2)}`,
          `pack-${PACK_ID}`,
          'packs',
          'presets-top',
          'presets-counts',
          'presets-lists',
          `clip-${CLIP_ID}`,
        ],
      });
    });

    it('makes public those whose names and sounds no public preset has, tells the others', async () => {
      mockSql.respond(VISIBILITY, [{ id: uuid(1), clipId: CLIP_ID, packId: null }]);
      mockSql.respond(TAKEN, [
        { id: uuid(2), duplicate: false },
        { id: uuid(3), duplicate: true },
      ]);
      const { status, body } = await callAs('POST', '/api/presets/mine/visibility', {
        ids: [uuid(1), uuid(2), uuid(3)],
        private: false,
      });
      expect(status).toBe(200);
      expect(body).toEqual({ changed: [uuid(1)], taken: [uuid(2)], duplicate: [uuid(3)] });
      expect(mockSql.find(VISIBILITY)[0].text).toContain(
        'AND NOT EXISTS ( SELECT 1 FROM presets q WHERE NOT q.private AND (lower(q.name) = lower(p.name) OR q.hash = p.hash))'
      );
      const [left] = mockSql.find(TAKEN);
      expect(left.text).toContain('SELECT 1 FROM presets q WHERE NOT q.private AND q.hash = p.hash');
      expect(left.values).toEqual([[uuid(1), uuid(2), uuid(3)], USER_ID]);
      expect(mockSql.find(Q.followPublic)[0].values).toEqual([[CLIP_ID], USER_ID]);
      expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${uuid(1)}`, ...SUMMARY_TAGS] });
    });

    it('tells the clips that followed them: one made public, one left private once for all its presets', async () => {
      mockSql.respond(VISIBILITY, [
        { id: uuid(1), clipId: CLIP_ID, packId: null },
        { id: uuid(2), clipId: uuid(77), packId: null },
        { id: uuid(3), clipId: uuid(77), packId: null },
      ]);
      mockSql.respond(Q.followPublic, [{ id: CLIP_ID }]);
      mockSql.respond(Q.sharedClip, [
        { id: uuid(2), clipId: uuid(78), from: uuid(77) },
        { id: uuid(3), clipId: uuid(78), from: uuid(77) },
      ]);
      const { body } = await callAs('POST', '/api/presets/mine/visibility', {
        ids: [uuid(1), uuid(2), uuid(3)],
        private: false,
      });
      expect(body.clips).toEqual([
        { id: CLIP_ID, private: false },
        { id: uuid(77), private: true, to: uuid(78) },
      ]);
    });

    it('answers 409 to a sound or notes taken meanwhile', async () => {
      mockSql.respond(Q.followPublic, pgError('23505', 'clips_public_hash_key'));
      mockSql.respond(VISIBILITY, [{ id: uuid(1), clipId: CLIP_ID, packId: null }]);
      expect(
        (await callAs('POST', '/api/presets/mine/visibility', { ids: [uuid(1)], private: false })).status
      ).toBe(409);
      mockSql.respond(VISIBILITY, pgError('23505', 'presets_public_hash_key'));
      expect(
        (await callAs('POST', '/api/presets/mine/visibility', { ids: [uuid(1)], private: false })).status
      ).toBe(409);
      expect(purgeCacheMock).not.toHaveBeenCalled();
    });

    it('answers 409 to a name taken meanwhile', async () => {
      mockSql.respond(VISIBILITY, pgError('23505', 'presets_public_name_key'));
      const { status } = await callAs('POST', '/api/presets/mine/visibility', {
        ids: [uuid(1)],
        private: false,
      });
      expect(status).toBe(409);
    });

    it('answers 401 to a guest, 403 to a page of another site, 400 to a body of no ids', async () => {
      expect((await call('POST', '/api/presets/mine/visibility', { ids: [ID], private: true })).status).toBe(
        401
      );
      expect(
        (await callAs('POST', '/api/presets/mine/visibility', { ids: [ID], private: true }, null)).status
      ).toBe(403);
      expect((await callAs('POST', '/api/presets/mine/visibility', { ids: [], private: true })).status).toBe(
        400
      );
      expect(mockSql.find(VISIBILITY)).toHaveLength(0);
    });
  });

  describe('POST /api/presets/mine/delete', () => {
    const DELETE = /^DELETE FROM presets/;
    const DELETE_CLIPS = /^DELETE FROM clips/;

    it('deletes its presets, never one of the synth or of a pack, with their private clips nothing else plays', async () => {
      mockSql.respond(DELETE, [
        { id: uuid(1), clipId: CLIP_ID, packId: null, private: true },
        { id: uuid(2), clipId: null, packId: null, private: true },
      ]);
      mockSql.respond(DELETE_CLIPS, [{ id: CLIP_ID }]);
      const { status, body } = await callAs('POST', '/api/presets/mine/delete', { ids: [uuid(1), uuid(2)] });
      expect(status).toBe(200);
      expect(body).toEqual({ deleted: [uuid(1), uuid(2)] });
      const [query] = mockSql.find(DELETE);
      expect(query.text).toBe(
        'DELETE FROM presets WHERE id = ANY($1::uuid[]) AND owner_id = $2 AND NOT factory ' +
          'AND NOT EXISTS (SELECT 1 FROM pack_items WHERE preset_id = presets.id) ' +
          'RETURNING id, clip_id AS "clipId", pack_id AS "packId", private'
      );
      const [clips] = mockSql.find(DELETE_CLIPS);
      expect(clips.text).toContain('AND c.owner_id = $2 AND c.private');
      expect(clips.values).toEqual([[CLIP_ID], USER_ID]);
      // (both in one transaction)
      expect([query.transaction, clips.transaction]).toEqual([true, true]);
      // (private ones: in no answer of a list the CDN keeps)
      expect(purgeCacheMock).toHaveBeenCalledWith({
        tags: [`preset-${uuid(1)}`, `preset-${uuid(2)}`, `clip-${CLIP_ID}`],
      });
    });

    it('purges the popular presets, the counts and the lists with a public one', async () => {
      mockSql.respond(DELETE, [{ id: uuid(1), clipId: null, packId: null, private: false }]);
      expect((await callAs('POST', '/api/presets/mine/delete', { ids: [uuid(1)] })).status).toBe(200);
      expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${uuid(1)}`, ...SUMMARY_TAGS] });
    });

    it('answers 401 to a guest', async () => {
      expect((await call('POST', '/api/presets/mine/delete', { ids: [ID] })).status).toBe(401);
      expect(mockSql.find(DELETE)).toHaveLength(0);
    });
  });

  describe('PUT and DELETE /api/presets/:id/favorite', () => {
    const INSERT = /^INSERT INTO favorites/;
    const TRIM = /^DELETE FROM favorites WHERE user_id = \$1 AND preset_id NOT IN/;

    it('adds a Favorite, the oldest past the most an account keeps going', async () => {
      mockSql.respond(INSERT, [{ preset_id: ID }]);
      expect((await callAs('PUT', `/api/presets/${ID}/favorite`)).status).toBe(204);
      const [insert] = mockSql.find(INSERT);
      expect(insert.text).toBe(
        'INSERT INTO favorites (user_id, preset_id) SELECT $1, p.id FROM presets p ' +
          'WHERE p.id = $2 AND NOT p.hidden AND (NOT p.private OR p.owner_id = $3) ' +
          'ON CONFLICT (user_id, preset_id) DO UPDATE SET created_at = now() RETURNING preset_id'
      );
      expect(insert.values).toEqual([USER_ID, ID, USER_ID]);
      expect(mockSql.find(TRIM)[0].values).toEqual([USER_ID, USER_ID, 200]);
    });

    it('never adds a private preset of another: 404', async () => {
      expect((await callAs('PUT', `/api/presets/${ID}/favorite`)).status).toBe(404);
      expect(mockSql.find(TRIM)).toHaveLength(0);
    });

    it('removes a Favorite', async () => {
      expect((await callAs('DELETE', `/api/presets/${ID}/favorite`)).status).toBe(204);
      expect(
        mockSql.find(/^DELETE FROM favorites WHERE user_id = \$1 AND preset_id = \$2/)[0].values
      ).toEqual([USER_ID, ID]);
    });

    it('answers 401 to a guest, 405 to another method', async () => {
      expect((await call('PUT', `/api/presets/${ID}/favorite`)).status).toBe(401);
      expect((await callAs('GET', `/api/presets/${ID}/favorite`)).status).toBe(405);
    });
  });

  describe('POST /api/presets/claim', () => {
    const TOKEN = 'k'.repeat(43);
    const CONFLICTS = /^SELECT p\.id, p\.name, p\.pack_id AS "packId" FROM presets p, unnest/;
    const CLAIM_PRESETS = /^UPDATE presets p SET owner_id = \$1, edit_token_hash = NULL FROM unnest/;
    const RENAME = /^UPDATE presets SET owner_id = \$1, edit_token_hash = NULL, name/;
    const CLAIM_CLIPS = /^UPDATE clips c SET owner_id/;
    const FAVORITES = /^INSERT INTO favorites \(user_id, preset_id, created_at\)/;

    it('takes the presets and clips of no one whose secrets the browser kept, and its Favorites in their order', async () => {
      mockSql.respond(CLAIM_PRESETS, [{ id: uuid(1) }, { id: uuid(2) }]);
      mockSql.respond(CLAIM_CLIPS, [{ id: CLIP_ID }]);
      mockSql.respond(FAVORITES, [{ presetId: uuid(5) }, { presetId: uuid(6) }, { presetId: uuid(7) }]);
      const { status, body } = await callAs('POST', '/api/presets/claim', {
        presetEditTokens: { [uuid(1)]: TOKEN, [uuid(2).toUpperCase()]: EDIT_TOKEN },
        clipEditTokens: { [CLIP_ID]: TOKEN },
        presetFavorites: [uuid(5), uuid(6), uuid(7)],
      });
      expect(status).toBe(200);
      expect(body).toEqual({ presets: 2, clips: 1, favorites: 3 });
      const [presets] = mockSql.find(CLAIM_PRESETS);
      // (shown; a sound the account has stays of no one: the hash is unique among its presets)
      expect(presets.text).toContain(
        'WHERE p.id = t.id AND p.edit_token_hash = t.hash AND p.owner_id IS NULL AND NOT p.hidden ' +
          'AND NOT EXISTS (SELECT 1 FROM presets q WHERE q.owner_id = $4 AND q.hash = p.hash)'
      );
      // only the hashes of the secrets
      expect(presets.values).toEqual([
        USER_ID,
        [uuid(1), uuid(2)],
        [sha256(TOKEN), sha256(EDIT_TOKEN)],
        USER_ID,
      ]);
      const [clips] = mockSql.find(CLAIM_CLIPS);
      expect(clips.text).toContain(
        'WHERE c.id = t.id AND c.edit_token_hash = t.hash AND c.owner_id IS NULL ' +
          'AND NOT EXISTS (SELECT 1 FROM clips d WHERE d.owner_id = $4 AND d.hash = c.hash)'
      );
      expect(clips.values).toEqual([USER_ID, [CLIP_ID], [sha256(TOKEN)], USER_ID]);
      // (in one transaction)
      expect(
        mockSql.queries
          .filter(({ text }) => !SESSION_QUERY.test(text))
          .every(({ transaction }) => transaction)
      ).toBe(true);
      // (nothing renamed: nothing to purge)
      expect(purgeCacheMock).not.toHaveBeenCalled();
      const [favorites] = mockSql.find(FAVORITES);
      expect(favorites.text).toContain('AND NOT p.hidden AND (NOT p.private OR p.owner_id = $3)');
      expect(favorites.values.slice(0, 2)).toEqual([USER_ID, [uuid(5), uuid(6), uuid(7)]]);
      expect(JSON.stringify(mockSql.queries)).not.toContain(TOKEN);
    });

    it('renames a preset of a name the account has, purging its tags and its pack\u2019s', async () => {
      mockSql.respond(CONFLICTS, [{ id: uuid(1), name: 'Pad', packId: PACK_ID }]);
      mockSql.respond(Q.nameTaken, ({ values }) => (values[0] === 'Pad (2)' ? [{ '?column?': 1 }] : []));
      mockSql.respond(RENAME, [{ id: uuid(1) }]);
      const { body } = await callAs('POST', '/api/presets/claim', { presetEditTokens: { [uuid(1)]: TOKEN } });
      expect(body).toEqual({ presets: 1, clips: 0, favorites: 0 });
      const [rename] = mockSql.find(RENAME);
      expect(rename.values).toEqual([USER_ID, 'Pad (3)', uuid(1)]);
      expect(rename.transaction).toBe(true);
      expect(purgeCacheMock).toHaveBeenCalledWith({ tags: [`preset-${uuid(1)}`, `pack-${PACK_ID}`] });
    });

    // (the account saved the sound and the notes itself: those of the browser stay of no one, its secrets its own)
    it('tells the presets and clips it left of no one, the browser keeps their secrets', async () => {
      const LEFT_PRESETS = /^SELECT p\.id FROM presets p, unnest/;
      const LEFT_CLIPS = /^SELECT c\.id FROM clips c, unnest/;
      mockSql.respond(CLAIM_PRESETS, [{ id: uuid(1) }]);
      mockSql.respond(LEFT_PRESETS, [{ id: uuid(2) }]);
      mockSql.respond(LEFT_CLIPS, [{ id: CLIP_ID }]);
      const { body } = await callAs('POST', '/api/presets/claim', {
        presetEditTokens: { [uuid(1)]: TOKEN, [uuid(2)]: TOKEN },
        clipEditTokens: { [CLIP_ID]: TOKEN },
      });
      expect(body).toEqual({
        presets: 1,
        clips: 0,
        favorites: 0,
        left: { presets: [uuid(2)], clips: [CLIP_ID] },
      });
      const [presets] = mockSql.find(LEFT_PRESETS);
      // (still of no one by the secret kept, after the claim in the same transaction; a hidden one is forgotten)
      expect(presets.text).toContain(
        'WHERE p.id = t.id AND p.edit_token_hash = t.hash AND p.owner_id IS NULL AND NOT p.hidden'
      );
      expect(presets.values).toEqual([
        [uuid(1), uuid(2)],
        [sha256(TOKEN), sha256(TOKEN)],
      ]);
      expect(presets.transaction).toBe(true);
      expect(mockSql.queries.indexOf(presets)).toBeGreaterThan(
        mockSql.queries.indexOf(mockSql.find(CLAIM_PRESETS)[0])
      );
      const [clips] = mockSql.find(LEFT_CLIPS);
      expect(clips.text).toContain('WHERE c.id = t.id AND c.edit_token_hash = t.hash AND c.owner_id IS NULL');
      expect(clips.values).toEqual([[CLIP_ID], [sha256(TOKEN)]]);
    });

    it('takes a browser at the caps: CLAIM_MAX tokens of presets and of clips and CLAIM_MAX Favorites', async () => {
      const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const tokens = (from: number) =>
        Object.fromEntries(Array.from({ length: CLAIM_MAX }, (_, i) => [id(from + i), 'x'.repeat(128)]));
      const { status } = await callAs('POST', '/api/presets/claim', {
        presetEditTokens: tokens(0),
        clipEditTokens: tokens(CLAIM_MAX),
        presetFavorites: Array.from({ length: CLAIM_MAX }, (_, i) => id(2 * CLAIM_MAX + i)),
      });
      expect(status).toBe(200);
    });

    it('asks nothing of an empty browser', async () => {
      const { body } = await callAs('POST', '/api/presets/claim', {});
      expect(body).toEqual({ presets: 0, clips: 0, favorites: 0 });
      expect(mockSql.queries.filter(({ text }) => !SESSION_QUERY.test(text))).toEqual([]);
    });

    it('answers 401 to a guest, 403 to a page of another site, 400 to a broken body', async () => {
      expect((await call('POST', '/api/presets/claim', {})).status).toBe(401);
      expect((await callAs('POST', '/api/presets/claim', {}, 'https://evil.example')).status).toBe(403);
      expect((await callAs('POST', '/api/presets/claim', { presetEditTokens: { x: TOKEN } })).status).toBe(
        400
      );
    });
  });
});
