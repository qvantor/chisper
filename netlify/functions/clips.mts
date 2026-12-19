import type { Config, Context } from '@netlify/functions';
import type postgres from 'postgres';
import type { z } from 'zod';
import {
  CLIP_NOT_FOUND,
  clipIdSchema,
  normalizeClip,
  normalizedClipHash,
  saveClipRequestSchema,
  updateClipRequestSchema,
} from '../../libs/preset-schema/src';
import type { Clip, ClipResponse, SaveClipResponse, UpdateClipResponse } from '../../libs/preset-schema/src';
import { clipTag, packTag, purgeTags } from '../utils/cdn-cache';
import { db } from '../utils/db';
import { editTokenFor, matchesEditToken } from '../utils/edit-token';
import { errorResponse, getIpHash, HttpError, json, readJson } from '../utils/http';
import {
  clipOfRow,
  countLastHour,
  isHashHeld,
  isUniqueViolation,
  opensPrivately,
  ownAndShared,
  savedBefore,
} from '../utils/queries';
import { causeOf, reportError } from '../utils/report';
import { isOwnerSession, opensFor, PRIVATE_HEADERS, sessionUserId, signInError } from '../utils/session';
import { verifyTurnstile } from '../utils/turnstile';

// clips of the track: opened only by their links (`?clip=<id>`), no list, no search, no scores

// a clip of CLIP_NOTES_MAX notes at their longest numbers is ~49 KB of JSON, its CLIP_POINTS_MAX points of lines ~43
// KB more, a captcha token up to 4 KB
const MAX_BODY_BYTES = 128 * 1024;
const SAVES_PER_HOUR = 10;
const UPDATE_INTERVAL_SECONDS = 5;

interface NotesRow {
  id: string;
  ownerId: string | null;
  private: boolean;
}

// the clips of notes a request of `userId` meets (ownAndShared): its own and the public one
const clipsOfNotes = async (sql: postgres.ISql, hash: string, userId: string | null) =>
  ownAndShared(
    await sql<NotesRow[]>`
      SELECT id, owner_id AS "ownerId", private FROM clips
      WHERE hash = ${hash} AND (NOT private ${userId ? sql`OR owner_id = ${userId}` : sql``})`,
    userId
  );

// the unique notes of the whole table until 013_private_unique.sql (Postgres tells the older index first): a private
// clip meets a public one there too
const OLD_HASH_KEY = 'clips_hash_key';

// the same notes are one public clip and one of each account (their hash: 012_private.sql)
const isNotesViolation = (error: unknown) =>
  isUniqueViolation(error, 'clips_public_hash_key') ||
  isUniqueViolation(error, 'clips_owner_hash_key') ||
  isUniqueViolation(error, OLD_HASH_KEY);

const existedOf = ({ id, private: isPrivate }: NotesRow): SaveClipResponse => ({
  id,
  existed: true,
  ...(isPrivate && { private: true }),
});

// Notes saved before answer their save (savedBefore) without spending the captcha, without a token: the account's own
// made private or public as the save asks (private: but one a public preset, a preset of another or a pack plays,
// opensPrivately; public: but where another public clip has them, savedBefore gives it), else the public one, which
// may be someone else's and stays theirs (anyone reads a clip and may save its notes again; a private save of them is
// a clip of its own). A clip is saved once a public one and once an account's, by its notes; a save never takes it
// from its account: a deletion of the account takes it, but where a pack or a preset of someone else opens with it
// (utils/auth.ts)
const keepNotes = async (
  context: Context,
  row: NotesRow,
  ownerId: string | null,
  isPrivate: boolean
): Promise<SaveClipResponse> => {
  if (ownerId === null || row.ownerId !== ownerId || row.private === isPrivate) return existedOf(row);
  const sql = db();
  try {
    const [changed] = await sql<{ id: string }[]>`
      UPDATE clips c SET private = ${isPrivate}
      WHERE c.id = ${row.id} AND c.owner_id = ${ownerId} AND c.private <> ${isPrivate}
        AND ${isPrivate ? opensPrivately(sql, ownerId) : sql`NOT EXISTS (SELECT 1 FROM clips d WHERE d.hash = c.hash AND NOT d.private)`}
      RETURNING c.id`;
    if (!changed) return existedOf(row);
  } catch (error) {
    // the same notes saved public meanwhile
    if (!isUniqueViolation(error, 'clips_public_hash_key')) throw error;
    return existedOf(row);
  }
  // (a preset the CDN keeps opens with no private clip: nothing of it to purge, the tag for safety)
  context.waitUntil(purgeTags([clipTag(row.id)]));
  return existedOf({ ...row, private: isPrivate });
};

// the name is the only part typed by hand: a profane one is told, the rest is a broken client
const invalidClip = (error: z.ZodError) => {
  const name = error.issues.find(
    ({ path, code }) => path[0] === 'clip' && path[1] === 'name' && code === 'custom'
  );
  return new HttpError(400, name?.message ?? 'Invalid clip');
};

// the name is stored apart from the data: the same notes under another name are the same clip (its hash)
const parseClipBody = async <T extends { clip: unknown }>(req: Request, schema: z.ZodType<T>) => {
  const parsed = schema.safeParse(await readJson(req, MAX_BODY_BYTES));
  if (!parsed.success) throw invalidClip(parsed.error);
  const { name, ...data } = normalizeClip(parsed.data.clip);
  return { ...parsed.data, name: name ?? null, data, hash: normalizedClipHash(data) };
};

// in lower case, as the DB gives it: Postgres takes a uuid in any case, the tags of the CDN are those of the DB
const parseId = (id: string) => {
  const parsed = clipIdSchema.safeParse(id);
  if (!parsed.success) throw new HttpError(400, 'Invalid clip id');
  return parsed.data.toLowerCase();
};

const saveClip = async (req: Request, context: Context) => {
  // the account of a session saves it as its own (a deletion of the account deletes it)
  const ownerId = await sessionUserId(req);
  const {
    turnstileToken,
    name,
    data,
    hash,
    private: isPrivate = false,
  } = await parseClipBody(req, saveClipRequestSchema);
  // a clip of no one is public: its link opens for anyone
  if (isPrivate && !ownerId) throw signInError('save a private clip');

  const sql = db();
  const ipHash = getIpHash(context);
  const [notes, count] = await Promise.all([
    clipsOfNotes(sql, hash, ownerId),
    countLastHour('clips', ipHash),
  ]);
  const before = savedBefore(notes, isPrivate);
  if (before) return json(await keepNotes(context, before, ownerId, isPrivate));
  if (count >= SAVES_PER_HOUR) throw new HttpError(429, 'Too many clips saved, try again later');

  if (!(await verifyTurnstile(turnstileToken, context.ip)))
    throw new HttpError(403, 'Captcha check failed, try again');

  // the author gets the token once, only its hash is stored (none of an account)
  const { token: editToken, hash: editTokenHash } = editTokenFor(ownerId);
  try {
    const [inserted] = await sql<{ id: string }[]>`
      INSERT INTO clips (hash, name, data, ip_hash, edit_token_hash, private, owner_id)
      VALUES (${hash}, ${name}, ${sql.json(data)}, ${ipHash}, ${editTokenHash}, ${isPrivate}, ${ownerId})
      ON CONFLICT (hash) WHERE NOT private DO NOTHING
      RETURNING id`;
    if (inserted) {
      const saved: SaveClipResponse = {
        id: inserted.id,
        existed: false,
        ...(editToken && { editToken }),
        ...(isPrivate && { private: true }),
      };
      return json(saved, 201);
    }
  } catch (error) {
    // (one of the account: its index)
    if (!isUniqueViolation(error, 'clips_owner_hash_key')) throw error;
  }

  // saved by a concurrent request since the lookup above
  const concurrent = savedBefore(await clipsOfNotes(sql, hash, ownerId), isPrivate);
  if (concurrent) return json(existedOf(concurrent));
  // a clip this save may not meet holds them (the unique notes of the whole table, ON CONFLICT: before 013)
  if (await isHashHeld('clips', hash)) throw new HttpError(409, 'Another clip has the same notes');
  throw new Error(`clip ${hash} conflicted but is gone`);
};

// overwrites the notes and the name, links to the clip play the updated one, so do presets that open with it (the CDN
// keeps them under the tag of the clip) and the rows of packs that play it (the packs give their clips whole, under
// their own tags; the answer doesn't wait for its purge). By the secret of the browser it was saved from (a clip of no
// one: one of an account saved before 012_private.sql has it too, no key to it), or by the session of its owner; a
// private one is not there for anyone else
const updateClip = async (id: string, req: Request, context: Context) => {
  const clipId = parseId(id);
  const { editToken, name, data, hash } = await parseClipBody(req, updateClipRequestSchema);

  const sql = db();
  const [clip] = await sql<
    { editTokenHash: string | null; throttled: boolean; ownerId: string | null; private: boolean }[]
  >`
    SELECT edit_token_hash AS "editTokenHash",
      COALESCE(updated_at > now() - make_interval(secs => ${UPDATE_INTERVAL_SECONDS}), false) AS throttled,
      owner_id AS "ownerId", private
    FROM clips WHERE id = ${clipId}`;
  if (!clip) throw new HttpError(404, CLIP_NOT_FOUND);
  const tokenMatches = matchesEditToken(clip.editTokenHash, editToken);
  if (!(clip.ownerId === null && tokenMatches) && !(await isOwnerSession(req, clip.ownerId))) {
    if (clip.private) throw new HttpError(404, CLIP_NOT_FOUND);
    if (tokenMatches) throw signInError('edit your clip');
    throw new HttpError(403, 'You can only edit clips saved from this browser');
  }
  if (clip.throttled) throw new HttpError(429, 'Too many updates, try again in a few seconds');

  let packIds: string[] = [];
  try {
    const [updated] = await sql<{ packIds: string[] }[]>`
      UPDATE clips SET hash = ${hash}, name = ${name}, data = ${sql.json(data)}, updated_at = now()
      WHERE id = ${clipId}
      RETURNING ARRAY(SELECT DISTINCT i.pack_id FROM pack_items i WHERE i.clip_id = clips.id) AS "packIds"`;
    packIds = updated?.packIds ?? [];
  } catch (error) {
    // the same notes of this clip are its own row, they never conflict; another clip of its account, or another public
    // one (as the clip is: a private one only meets those of its account), has them
    if (!isNotesViolation(error)) throw error;
    const { own, shared } = await clipsOfNotes(sql, hash, clip.ownerId);
    const existing = isUniqueViolation(error, 'clips_owner_hash_key')
      ? own
      : isUniqueViolation(error, OLD_HASH_KEY)
        ? (own ?? shared)
        : shared;
    return json({ error: 'These notes are already saved as another clip', id: existing?.id }, 409);
  }
  context.waitUntil(purgeTags([clipTag(clipId), ...packIds.map(packTag)]));
  return json({ id: clipId } as UpdateClipResponse);
};

// cleanup keeps a clip whose link is opened; one write a day at most, and the clip is read even if it fails
const markOpened = async (clipId: string) => {
  try {
    await db()`
      UPDATE clips SET opened_at = now()
      WHERE id = ${clipId} AND (opened_at IS NULL OR opened_at < now() - interval '1 day')`;
  } catch (error) {
    console.error(error);
    void reportError(error, { fn: 'clips', fingerprint: `server:clips:opened:${causeOf(error)}` });
  }
};

// a private clip is its owner's alone (its session looked up only then): to anyone else the 404 of one not there
const getClip = async (id: string, req: Request) => {
  const clipId = parseId(id);
  // (the mark beside the read: a missing clip marks nothing)
  const [[row]] = await Promise.all([
    db()<
      {
        id: string;
        name: string | null;
        data: Clip;
        createdAt: string;
        ownerId: string | null;
        private: boolean;
      }[]
    >`
      SELECT id, name, data, created_at AS "createdAt", owner_id AS "ownerId", private
      FROM clips WHERE id = ${clipId}`,
    markOpened(clipId),
  ]);
  if (!row || !(await opensFor(req, row))) throw new HttpError(404, CLIP_NOT_FOUND);

  const { name, data, createdAt } = row;
  const clip: ClipResponse = {
    id: row.id,
    clip: clipOfRow(name, data),
    createdAt,
    ...(row.private && { private: true }),
  };
  // not cached: the author can overwrite the clip
  return json(clip, 200, row.private ? PRIVATE_HEADERS : undefined);
};

export default async (req: Request, context: Context) => {
  try {
    const url = new URL(req.url);
    const [id, ...rest] = url.pathname
      .replace(/^\/api\/clips\/?/, '')
      .split('/')
      .filter(Boolean);
    if (rest.length > 0) throw new HttpError(404, 'Not found');

    // no list of clips: GET /api/clips is not allowed
    if (!id) {
      if (req.method === 'POST') return await saveClip(req, context);
    } else {
      if (req.method === 'GET') return await getClip(id, req);
      if (req.method === 'PUT') return await updateClip(id, req, context);
    }
    throw new HttpError(405, 'Method not allowed');
  } catch (error) {
    return errorResponse(error, 'clips');
  }
};

export const config: Config = {
  path: ['/api/clips', '/api/clips/*'],
};
