import type { Config, Context } from '@netlify/functions';
import type postgres from 'postgres';
import { z } from 'zod';
import {
  claimRequestSchema,
  CLIP_NOT_FOUND,
  DATA_FEATURES,
  countPresets,
  deletePresetsRequestSchema,
  EMPTY_PRESET_INFO,
  FAVORITES_MAX,
  isProfane,
  listPresetsQuerySchema,
  normalizePreset,
  presetFeatures,
  presetHash,
  presetIdSchema,
  presetNameSchema,
  presetOpenedRequestSchema,
  presetVisibilityRequestSchema,
  profaneMacroName,
  reportPresetRequestSchema,
  savePresetRequestSchema,
  sortFeatures,
  tagsMatching,
  updatePresetInfoRequestSchema,
  updatePresetRequestSchema,
} from '../../libs/preset-schema/src';
import type {
  ClaimResponse,
  Clip,
  DataFeature,
  DeletePresetsResponse,
  FollowedClip,
  MineResponse,
  NameAvailableResponse,
  OwnPresetItem,
  Preset,
  PresetCategory,
  PresetFilter,
  PresetInfo,
  PresetListItem,
  PresetPack,
  PresetSort,
  PresetsPage,
  PresetTag,
  PresetVisibilityResponse,
  SavePresetResponse,
  UpdatePresetInfoResponse,
  UpdatePresetResponse,
} from '../../libs/preset-schema/src';
import {
  cachedHeaders,
  clipTag,
  COUNTS_TAG,
  LIST_CACHE,
  LISTS_TAG,
  PACKS_TAG,
  packTag,
  PRESET_CDN_CACHE,
  presetTag,
  purgeTags,
  SUMMARY_CACHE,
  SUMMARY_TAGS,
  TOP_TAG,
} from '../utils/cdn-cache';
import { db } from '../utils/db';
import { editTokenFor, matchesEditToken } from '../utils/edit-token';
import { envNumber } from '../utils/env';
import { empty, errorResponse, getIpHash, HttpError, json, readJson, sha256 } from '../utils/http';
import { freeName, isNameTaken } from '../utils/preset-names';
import {
  clipOfRow,
  countLastHour,
  distinctIds,
  isForeignKeyViolation,
  isHashHeld,
  isUniqueViolation,
  opensPrivately,
  ownAndShared,
  savedBefore,
} from '../utils/queries';
import {
  isOwnerSession,
  opensFor,
  PRIVATE_HEADERS,
  readSessionUserId,
  sessionUserId,
  signInError,
} from '../utils/session';
import { verifyTurnstile } from '../utils/turnstile';

const MAX_BODY_BYTES = 20 * 1024;
const SAVES_PER_HOUR = 5;
const REPORTS_PER_HOUR = 20;
const TOP_SIZE = 50;
const PAGE_SIZE = 30;
const UPDATE_INTERVAL_SECONDS = 5;

const nameTakenError = (name: string) => new HttpError(409, `Name “${name}” is already taken`);
// the clip a preset is saved with is gone (deleted by the cleanup), never was or opens for its owner alone
const clipNotFoundError = () => new HttpError(400, CLIP_NOT_FOUND);
// a change of who sees presets that a concurrent save beat to a public name, sound or notes
const raceError = () => new HttpError(409, 'A name or a sound was just taken, try again');

// the unique name and sound of the whole table until 013_private_unique.sql (Postgres tells the older index first): a
// private row meets a public one there too
const OLD_NAME_KEY = 'presets_name_key';
const OLD_HASH_KEY = 'presets_hash_key';

// a concurrent save took the name (either index of the names: utils/preset-names.ts)
const isNameViolation = (error: unknown) =>
  isUniqueViolation(error, 'presets_public_name_key') ||
  isUniqueViolation(error, 'presets_owner_name_key') ||
  isUniqueViolation(error, OLD_NAME_KEY);
// the sound is a preset already among the public ones or among those of the account (012_private.sql)
const isSoundViolation = (error: unknown) =>
  isUniqueViolation(error, 'presets_public_hash_key') ||
  isUniqueViolation(error, 'presets_owner_hash_key') ||
  isUniqueViolation(error, OLD_HASH_KEY);
const sameSoundError = () => new HttpError(409, 'Another preset has the same sound');

// the columns of the info of a preset (PresetInfo)
interface InfoRow {
  category: PresetCategory | null;
  subcategory: string | null;
  description: string | null;
  tags: PresetTag[];
}

const infoOf = ({ category, subcategory, description, tags }: InfoRow): PresetInfo => ({
  category,
  subcategory,
  description,
  tags,
});

// the info written into its columns (an update)
const setInfo = (sql: postgres.ISql, info: PresetInfo) =>
  sql`category = ${info.category}, subcategory = ${info.subcategory}, description = ${info.description},
    tags = ${info.tags}::text[]`;

// what a preset does: the features of its data (a column), its clip and AI of its row, in the order of the icons
const featuresOf = (features: DataFeature[], hasClip: boolean, aiGenerated: boolean) =>
  sortFeatures([
    ...features,
    ...(hasClip ? (['clip'] as const) : []),
    ...(aiGenerated ? (['ai'] as const) : []),
  ]);

// the pack of a preset as its row has it (the columns of a visible pack: none of a hidden one)
interface PackRow {
  packSlug: string | null;
  packName: string | null;
}

const packOf = ({ packSlug, packName }: PackRow): PresetPack | null =>
  packSlug && packName ? { slug: packSlug, name: packName } : null;

// the tags of a preset in the CDN: its own, its pack's (null: none; the pack lists its name and its sound)
const presetTags = (presetId: string, packId: string | null) => [
  presetTag(presetId),
  ...(packId ? [packTag(packId)] : []),
];

interface SoundRow extends InfoRow {
  id: string;
  name: string;
  clipId: string | null;
  ownerId: string | null;
  private: boolean;
  hidden: boolean;
}

// the presets of a sound a request of `userId` meets (ownAndShared): its own and the public one, a hidden one too (it
// holds its sound: a save of it answers a preset hidden, never one more of it)
const presetsOfSound = async (sql: postgres.ISql, hash: string, userId: string | null) =>
  ownAndShared(
    await sql<SoundRow[]>`
      SELECT id, name, clip_id AS "clipId", category, subcategory, description, tags, owner_id AS "ownerId", private,
        hidden
      FROM presets
      WHERE hash = ${hash} AND (NOT private ${userId ? sql`OR owner_id = ${userId}` : sql``})`,
    userId
  );

// A sound saved before answers its save (savedBefore) without spending the captcha, its name, its clip, its info and who
// sees it as they are: the account's own (a save never makes it private or public: Mine does, and asks where it has
// listeners or a pack), else the public one. A private save of a sound another public preset has is a preset of its own
const existedOf = (row: SoundRow, userId: string | null): SavePresetResponse => ({
  id: row.id,
  name: row.name,
  clipId: row.clipId,
  info: infoOf(row),
  existed: true,
  ...(row.private && { private: true }),
  ...(userId !== null && row.ownerId === userId && { own: true }),
});

// a clip a preset opens with that opens for its owner alone, of an account other than the one saving (none: it opens
// for the account, or is not there: the foreign key tells)
const isClipRefused = async (clipId: string, userId: string | null) =>
  (
    await db()`
      SELECT 1 FROM clips WHERE id = ${clipId} AND private AND owner_id IS DISTINCT FROM ${userId}`
  ).length > 0;

// a preset that changed and the clip it opens with
interface ChangedPreset {
  id: string;
  clipId: string | null;
}

// The own clips of presets follow them (`presets`: those that changed, `sql` the transaction of the change): private
// with them, but one a public preset, a preset of another (private too: its owner opens it) or a row of a pack plays
// (opensPrivately); public with them, but one whose notes another public clip has (their hash is unique among the
// public clips): those presets open with that one from now on, the same notes (the private one stays as it is). A clip
// of no one stays public. The tags of the clips to purge, the clips the presets open with now (`moved`, by preset) and
// what changed of the clips (`clips`: the client's track holds one of them maybe)
const followClips = async (
  sql: postgres.ISql,
  presets: readonly ChangedPreset[],
  ownerId: string,
  isPrivate: boolean
): Promise<{ tags: string[]; moved: Map<string, string>; clips: FollowedClip[] }> => {
  const ids = distinctIds(presets.map(({ clipId }) => clipId));
  const moved = new Map<string, string>();
  if (ids.length === 0) return { tags: [], moved, clips: [] };
  if (isPrivate) {
    const made = await sql<{ id: string }[]>`
      UPDATE clips c SET private = true
      WHERE c.id = ANY(${ids}::uuid[]) AND c.owner_id = ${ownerId} AND NOT c.private AND ${opensPrivately(sql, ownerId)}
      RETURNING c.id`;
    return {
      tags: made.map(({ id }) => clipTag(id)),
      moved,
      clips: made.map(({ id }) => ({ id, private: true })),
    };
  }
  const made = await sql<{ id: string }[]>`
    UPDATE clips c SET private = false
    WHERE c.id = ANY(${ids}::uuid[]) AND c.owner_id = ${ownerId} AND c.private
      AND NOT EXISTS (SELECT 1 FROM clips d WHERE d.hash = c.hash AND NOT d.private)
    RETURNING c.id`;
  // (those still private have notes public as another clip)
  const shared = await sql<{ id: string; clipId: string; from: string }[]>`
    UPDATE presets p SET clip_id = d.id
    FROM clips c JOIN clips d ON d.hash = c.hash AND NOT d.private
    WHERE p.id = ANY(${presets.map(({ id }) => id)}::uuid[]) AND c.id = p.clip_id AND c.owner_id = ${ownerId}
      AND c.private
    RETURNING p.id, d.id AS "clipId", c.id AS "from"`;
  const left = new Map<string, string>();
  for (const { id, clipId, from } of shared) {
    moved.set(id, clipId);
    left.set(from, clipId);
  }
  const clips: FollowedClip[] = [
    ...made.map(({ id }) => ({ id, private: false })),
    ...[...left].map(([id, to]) => ({ id, private: true, to })),
  ];
  return { tags: made.map(({ id }) => clipTag(id)), moved, clips };
};

// the clips that followed presets in an answer (none: not there)
const followedOf = (clips: FollowedClip[]) => (clips.length > 0 ? { clips } : {});

// the tags a change of who sees presets purges: theirs, their packs' and the list of the packs (a private preset
// leaves its pack: packs.mts), the popular presets, the counts and the lists of every preset, their clips' (`clipTags`)
const visibilityTags = (rows: { id: string; packId: string | null }[], clipTags: string[]) => {
  if (rows.length === 0) return [];
  const packIds = distinctIds(rows.map(({ packId }) => packId));
  return [
    ...rows.map(({ id }) => presetTag(id)),
    ...packIds.map(packTag),
    ...(packIds.length > 0 ? [PACKS_TAG] : []),
    ...SUMMARY_TAGS,
    ...clipTags,
  ];
};

// Own presets of `ownerId` made private or public in the transaction `sql` (but hidden ones, those already so): a
// public one needs its name and its sound free among the public presets, else it stays private (`taken`: its
// name, the client asks for another; `duplicate`: its sound, the client tells it), their own clips follow them
// (followClips). What changed, the clips they open with now where they moved, the tags to purge
const changeVisibility = async (sql: postgres.ISql, ids: string[], ownerId: string, isPrivate: boolean) => {
  const changed = await sql<(ChangedPreset & { packId: string | null })[]>`
    UPDATE presets p SET private = ${isPrivate}
    WHERE p.id = ANY(${ids}::uuid[]) AND p.owner_id = ${ownerId} AND NOT p.hidden AND p.private <> ${isPrivate}
      ${
        isPrivate
          ? sql``
          : sql`AND NOT EXISTS (
              SELECT 1 FROM presets q WHERE NOT q.private AND (lower(q.name) = lower(p.name) OR q.hash = p.hash))`
      }
    RETURNING p.id, p.clip_id AS "clipId", p.pack_id AS "packId"`;
  const [left, clips] = await Promise.all([
    isPrivate
      ? []
      : sql<{ id: string; duplicate: boolean }[]>`
          SELECT p.id, EXISTS (SELECT 1 FROM presets q WHERE NOT q.private AND q.hash = p.hash) AS duplicate
          FROM presets p
          WHERE p.id = ANY(${ids}::uuid[]) AND p.owner_id = ${ownerId} AND NOT p.hidden AND p.private`,
    followClips(sql, changed, ownerId, isPrivate),
  ]);
  return {
    changed: changed.map(({ id }) => id),
    taken: left.filter(({ duplicate }) => !duplicate).map(({ id }) => id),
    duplicate: left.filter(({ duplicate }) => duplicate).map(({ id }) => id),
    moved: clips.moved,
    clips: clips.clips,
    tags: visibilityTags(changed, clips.tags),
  };
};

// a change of who sees presets in a transaction of its own, its purge after the answer; a concurrent save that took a
// name, a sound or notes meanwhile: 409
const changeVisibilityNow = async (context: Context, ids: string[], ownerId: string, isPrivate: boolean) => {
  try {
    const change = await db().begin((sql) => changeVisibility(sql, ids, ownerId, isPrivate));
    context.waitUntil(purgeTags(change.tags));
    return change;
  } catch (error) {
    if (
      isNameViolation(error) ||
      isSoundViolation(error) ||
      isUniqueViolation(error, 'clips_public_hash_key')
    )
      throw raceError();
    throw error;
  }
};

// a body zod refused: the description is typed by hand, what is wrong with it (a link, a word) is told; the rest is a
// broken client
const invalidBody = (error: z.ZodError, fallback: string) => {
  const description = error.issues.find(
    ({ path, code }) => path[0] === 'info' && path[1] === 'description' && code === 'custom'
  );
  return new HttpError(400, description?.message ?? fallback);
};

const parsePresetBody = async <T extends { name: string; data: unknown; info?: PresetInfo }>(
  req: Request,
  schema: z.ZodType<T>
) => {
  const parsed = schema.safeParse(await readJson(req, MAX_BODY_BYTES));
  if (!parsed.success) throw invalidBody(parsed.error, 'Invalid preset');
  if (isProfane(parsed.data.name)) throw new HttpError(400, 'Please choose another name');
  const data = normalizePreset(parsed.data.data);
  // the names of its macros are shown to whoever opens it
  if (profaneMacroName(data)) throw new HttpError(400, 'Please choose other names of the macros');
  return { ...parsed.data, data, hash: presetHash(data) };
};

// in lower case, as the DB gives it: Postgres takes a uuid in any case, the tags of the CDN are those of the DB
const parseId = (id: string) => {
  const parsed = presetIdSchema.safeParse(id);
  if (!parsed.success) throw new HttpError(404, 'Preset not found');
  return parsed.data.toLowerCase();
};

const savePreset = async (req: Request, context: Context) => {
  // the account of a session saves it as its own (a deletion of the account deletes it)
  const ownerId = await sessionUserId(req);
  const {
    name,
    turnstileToken,
    data,
    hash,
    clipId = null,
    info = EMPTY_PRESET_INFO,
    private: isPrivate = false,
  } = await parsePresetBody(req, savePresetRequestSchema);
  // a preset of no one is public: whoever has the browser it was saved from edits it
  if (isPrivate && !ownerId) throw signInError('save a private preset');

  const sql = db();
  const ipHash = getIpHash(context);
  const [sound, nameTaken, count, clipRefused] = await Promise.all([
    presetsOfSound(sql, hash, ownerId),
    isNameTaken(sql, name, { ownerId, isPrivate }),
    countLastHour('presets', ipHash),
    clipId ? isClipRefused(clipId, ownerId) : false,
  ]);
  const before = savedBefore(sound, isPrivate);
  if (before) return json(existedOf(before, ownerId));
  if (nameTaken) throw nameTakenError(name);
  if (clipRefused) throw clipNotFoundError();
  if (count >= SAVES_PER_HOUR) throw new HttpError(429, 'Too many presets saved, try again later');

  if (!(await verifyTurnstile(turnstileToken, context.ip)))
    throw new HttpError(403, 'Captcha check failed, try again');

  // the author gets the token once, only its hash is stored (none of an account)
  const { token: editToken, hash: editTokenHash } = editTokenFor(ownerId);
  // (its own clip is as the preset is, in the same transaction: a new clip has no tag to purge)
  const insert = async (tx: postgres.ISql) => {
    const [inserted] = await tx<{ id: string; name: string; clipId: string | null }[]>`
      INSERT INTO presets (hash, name, data, ip_hash, edit_token_hash, clip_id,
        category, subcategory, description, tags, features, private, owner_id)
      VALUES (${hash}, ${name}, ${tx.json(data)}, ${ipHash}, ${editTokenHash}, ${clipId},
        ${info.category}, ${info.subcategory}, ${info.description}, ${info.tags}::text[],
        ${presetFeatures(data)}::text[], ${isPrivate}, ${ownerId})
      ON CONFLICT (hash) WHERE NOT private DO NOTHING
      RETURNING id, name, clip_id AS "clipId"`;
    if (!inserted || !ownerId || !inserted.clipId) return inserted && { inserted, clips: [] };
    const { moved, clips } = await followClips(tx, [inserted], ownerId, isPrivate);
    return { inserted: { ...inserted, clipId: moved.get(inserted.id) ?? inserted.clipId }, clips };
  };
  try {
    const done = ownerId && clipId ? await sql.begin(insert) : await insert(sql);
    if (done) {
      const saved: SavePresetResponse = {
        ...done.inserted,
        info,
        existed: false,
        ...(editToken && { editToken }),
        ...(isPrivate && { private: true }),
        ...(ownerId && { own: true }),
        ...followedOf(done.clips),
      };
      return json(saved, 201);
    }
  } catch (error) {
    // checks above can race with a concurrent save
    if (isNameViolation(error)) throw nameTakenError(name);
    if (isForeignKeyViolation(error, 'presets_clip_id_fkey')) throw clipNotFoundError();
    if (isUniqueViolation(error, 'clips_public_hash_key')) throw raceError();
    if (!isUniqueViolation(error, 'presets_owner_hash_key')) throw error;
  }
  // the same sound saved meanwhile (public: ON CONFLICT; of the account: its index)
  const again = savedBefore(await presetsOfSound(sql, hash, ownerId), isPrivate);
  if (again) return json(existedOf(again, ownerId));
  // a row this save may not meet holds it (the unique sound of the whole table, ON CONFLICT: before 013)
  if (await isHashHeld('presets', hash)) throw sameSoundError();
  throw new Error(`preset ${hash} conflicted but is gone`);
};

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

// an edit of the author: the preset is there, the token theirs (a preset of no one, saved from this browser) or the
// session its owner's, their last edit a few seconds ago at least. A private one is not there for anyone else. Its row,
// and whether its owner edits it (`byOwner`)
const checkEditable = async (req: Request, presetId: string, editToken: string | undefined) => {
  const [preset] = await db()<EditableRow[]>`
    SELECT edit_token_hash AS "editTokenHash", hidden,
      COALESCE(updated_at > now() - make_interval(secs => ${UPDATE_INTERVAL_SECONDS}), false) AS throttled,
      name, owner_id AS "ownerId", private, clip_id AS "clipId", pack_id AS "packId"
    FROM presets WHERE id = ${presetId}`;
  if (!preset || preset.hidden) throw new HttpError(404, 'Preset not found');
  // (a preset of an account saved before 012_private.sql has the token of its browser too: no key to it, its owner
  // edits it by the session alone; a browser signed out, a shared computer)
  const tokenMatches = matchesEditToken(preset.editTokenHash, editToken);
  const byToken = preset.ownerId === null && tokenMatches;
  const byOwner = await isOwnerSession(req, preset.ownerId);
  if (!byToken && !byOwner) {
    if (preset.private) throw new HttpError(404, 'Preset not found');
    if (tokenMatches) throw signInError('edit your preset');
    throw new HttpError(403, 'You can only edit presets saved from this browser');
  }
  if (preset.throttled) throw new HttpError(429, 'Too many updates, try again in a few seconds');
  return { ...preset, byOwner };
};

// what an update of a preset gives back of its row
type UpdatedRow = { clipId: string | null; packId: string | null } & InfoRow;

// overwrites sound and name (and the clip it opens with, when the request names one or null; its info, when the
// request has one), links to the preset play the updated sound (the answer doesn't wait for the purge of the cached
// one). A sound another preset of the account has, or another public one (as the preset is), is refused (409)
const updatePreset = async (id: string, req: Request, context: Context) => {
  const presetId = parseId(id);
  const { name, editToken, data, hash, clipId, info } = await parsePresetBody(req, updatePresetRequestSchema);
  const editable = await checkEditable(req, presetId, editToken);
  const { ownerId } = editable;
  if (clipId && (await isClipRefused(clipId, ownerId))) throw clipNotFoundError();

  // (a new clip of its owner is as the preset is, in the same transaction)
  const update = async (sql: postgres.ISql) => {
    const [row] = await sql<UpdatedRow[]>`
      UPDATE presets SET name = ${name}, data = ${sql.json(data)}, hash = ${hash},
        features = ${presetFeatures(data)}::text[], updated_at = now()
        ${clipId === undefined ? sql`` : sql`, clip_id = ${clipId}`}
        ${info === undefined ? sql`` : sql`, ${setInfo(sql, info)}`}
      WHERE id = ${presetId}
      RETURNING clip_id AS "clipId", category, subcategory, description, tags, pack_id AS "packId"`;
    if (!row || !ownerId || !clipId) return { row, clipTags: [], clips: [] };
    const { tags, moved, clips } = await followClips(
      sql,
      [{ id: presetId, clipId }],
      ownerId,
      editable.private
    );
    return { row: { ...row, clipId: moved.get(presetId) ?? row.clipId }, clipTags: tags, clips };
  };
  let updated: { row: UpdatedRow | undefined; clipTags: string[]; clips: FollowedClip[] };
  try {
    updated = ownerId && clipId ? await db().begin(update) : await update(db());
  } catch (error) {
    // renaming own preset (e.g. changing case) is the same row, so it never conflicts
    if (isNameViolation(error)) throw nameTakenError(name);
    if (isForeignKeyViolation(error, 'presets_clip_id_fkey')) throw clipNotFoundError();
    if (isUniqueViolation(error, 'clips_public_hash_key')) throw raceError();
    if (!isSoundViolation(error)) throw error;
    const { own, shared } = await presetsOfSound(db(), hash, ownerId);
    const existing = isUniqueViolation(error, 'presets_owner_hash_key')
      ? own
      : isUniqueViolation(error, OLD_HASH_KEY)
        ? (own ?? shared)
        : shared;
    // (none it may meet: a private one of another, before 013)
    if (!existing) throw sameSoundError();
    return json(
      {
        error: `This sound is already saved as “${existing.name}”`,
        id: existing.id,
        name: existing.name,
      },
      409
    );
  }
  const { row, clipTags, clips } = updated;
  // (its name and its sound are of its pack too)
  context.waitUntil(purgeTags([...presetTags(presetId, row?.packId ?? null), ...clipTags]));
  const response: UpdatePresetResponse = {
    id: presetId,
    name,
    clipId: row?.clipId ?? null,
    info: row ? infoOf(row) : (info ?? EMPTY_PRESET_INFO),
    ...followedOf(clips),
  };
  return json(response);
};

// Edit info: the category, description and tags of a preset of the author alone, its sound and hash as they are (its
// cached answer purged as by an update); its owner signed in also renames it and changes who sees it (its clip follows,
// a pack leaves it or has it back: in one transaction). A public name or sound another public preset has is refused
// (409)
const updatePresetInfo = async (id: string, req: Request, context: Context) => {
  const presetId = parseId(id);
  const parsed = updatePresetInfoRequestSchema.safeParse(await readJson(req, MAX_BODY_BYTES));
  if (!parsed.success) throw invalidBody(parsed.error, 'Invalid info');
  const { editToken, info, name, private: isPrivate } = parsed.data;
  if (info === undefined && name === undefined && isPrivate === undefined)
    throw new HttpError(400, 'Invalid info');
  const editable = await checkEditable(req, presetId, editToken);
  const { ownerId } = editable;
  if ((name !== undefined || isPrivate !== undefined) && !editable.byOwner)
    throw signInError('rename your preset or change who sees it');
  if (name !== undefined && isProfane(name)) throw new HttpError(400, 'Please choose another name');

  const moved = isPrivate !== undefined && isPrivate !== editable.private;
  const edited = info !== undefined || name !== undefined;
  type InfoUpdated = InfoRow & { name: string; private: boolean; packId: string | null };
  const update = async (sql: postgres.ISql) => {
    const sets = [
      ...(info === undefined ? [] : [setInfo(sql, info)]),
      ...(name === undefined ? [] : [sql`name = ${name}`]),
      ...(isPrivate === undefined ? [] : [sql`private = ${isPrivate}`]),
      ...(edited ? [sql`updated_at = now()`] : []),
    ];
    const [row] = await sql<InfoUpdated[]>`
      UPDATE presets SET ${sets.reduce((all, set) => sql`${all}, ${set}`)}
      WHERE id = ${presetId}
      RETURNING name, category, subcategory, description, tags, private, pack_id AS "packId"`;
    if (!row || !moved || !ownerId) return { row, clipTags: [], clips: [] };
    const { tags, clips } = await followClips(
      sql,
      [{ id: presetId, clipId: editable.clipId }],
      ownerId,
      row.private
    );
    return { row, clipTags: tags, clips };
  };
  let updated: { row: InfoUpdated | undefined; clipTags: string[]; clips: FollowedClip[] };
  try {
    updated = moved ? await db().begin(update) : await update(db());
  } catch (error) {
    if (isNameViolation(error)) throw nameTakenError(name ?? editable.name);
    if (isSoundViolation(error)) throw new HttpError(409, 'A public preset has the same sound');
    if (isUniqueViolation(error, 'clips_public_hash_key')) throw raceError();
    throw error;
  }
  const { row, clipTags, clips } = updated;
  if (!row) throw new HttpError(404, 'Preset not found');
  // (a new name is of its pack too)
  context.waitUntil(
    purgeTags(
      moved
        ? visibilityTags([{ id: presetId, packId: row.packId }], clipTags)
        : name === undefined
          ? [presetTag(presetId)]
          : presetTags(presetId, row.packId)
    )
  );
  const response: UpdatePresetInfoResponse = {
    id: presetId,
    name: row.name,
    info: infoOf(row),
    private: row.private,
    ...followedOf(clips),
  };
  return json(response);
};

// the author opened the preset (the client sends the edit token it keeps): cleanup counts the 90 days of an
// unqualified preset from then. At most one write a day; a wrong token, a missing or hidden preset change nothing
const markOpened = async (id: string, req: Request) => {
  const presetId = parseId(id);
  const parsed = presetOpenedRequestSchema.safeParse(await readJson(req, MAX_BODY_BYTES));
  if (!parsed.success) throw new HttpError(400, 'Invalid edit token');
  await db()`
    UPDATE presets SET author_opened_at = now()
    WHERE id = ${presetId} AND edit_token_hash = ${sha256(parsed.data.editToken)} AND NOT hidden
      AND (author_opened_at IS NULL OR author_opened_at < now() - interval '1 day')`;
  return empty();
};

// whether a name is free for a preset of the request (`private=1`: a private one of the account of its session; a
// signed-in one: among its own presets too; `except`: the preset of the account renamed or made public, its own name
// is no other's)
const getNameAvailable = async (url: URL, req: Request) => {
  const parsed = presetNameSchema.safeParse(url.searchParams.get('name') ?? '');
  if (!parsed.success) throw new HttpError(400, 'Invalid name');
  const except = url.searchParams.get('except');
  if (except !== null && !presetIdSchema.safeParse(except).success)
    throw new HttpError(400, 'Invalid preset');
  const ownerId = await readSessionUserId(req);
  const isPrivate = ownerId !== null && url.searchParams.get('private') === '1';
  const available = !(await isNameTaken(db(), parsed.data, {
    ownerId,
    isPrivate,
    ...(ownerId && except !== null && { exceptId: except.toLowerCase() }),
  }));
  return json({ available } as NameAvailableResponse, 200, ownerId ? PRIVATE_HEADERS : undefined);
};

interface PresetRow extends Pick<Preset, 'id' | 'name' | 'data' | 'createdAt' | 'factory'>, InfoRow, PackRow {
  packId: string | null;
  clipId: string | null;
  clipName: string | null;
  clipData: Omit<Clip, 'name'> | null;
  clipPrivate: boolean | null;
  clipOwnerId: string | null;
  features: DataFeature[];
  aiGenerated: boolean;
  private: boolean;
  ownerId: string | null;
}

// with the clip it opens with (its name in it, as GET /api/clips/:id gives it), its info and its pack. Kept by the CDN
// under the tags of the preset, of its clip and of its pack: an update of either, a preset hidden by reports or deleted
// by cleanup, a pack written again, a preset made private purge them (PRESET_CDN_CACHE). A missing or hidden preset is
// a 404 never cached. A private one is its owner's alone (its session looked up only then): to its owner never kept,
// to anyone else the 404 of one not there
const getPreset = async (id: string, req: Request) => {
  const [row] = await db()<PresetRow[]>`
    SELECT p.id, p.name, p.data, p.created_at AS "createdAt",
      c.id AS "clipId", c.name AS "clipName", c.data AS "clipData", c.private AS "clipPrivate",
      c.owner_id AS "clipOwnerId",
      p.category, p.subcategory, p.description, p.tags, p.factory, p.features, p.ai_generated AS "aiGenerated",
      pk.id AS "packId", pk.slug AS "packSlug", pk.name AS "packName", p.private, p.owner_id AS "ownerId"
    FROM presets p LEFT JOIN clips c ON c.id = p.clip_id
      LEFT JOIN packs pk ON pk.id = p.pack_id AND NOT pk.hidden
    WHERE p.id = ${parseId(id)} AND NOT p.hidden`;
  if (!row || !(await opensFor(req, row))) throw new HttpError(404, 'Preset not found');
  const { clipId, clipName, clipData } = row;
  // (a public preset never opens with a private clip: its clip follows it; a private one with its owner's alone)
  const shown = !row.clipPrivate || (row.private && row.clipOwnerId === row.ownerId);
  // (its owner knows a clip private: its link opens for it alone)
  const clip =
    clipId !== null && clipData !== null && shown
      ? { id: clipId, clip: clipOfRow(clipName, clipData), ...(row.clipPrivate && { private: true }) }
      : null;
  const tags = [...presetTags(row.id, row.packId), ...(clip ? [clipTag(clip.id)] : [])];
  const preset: Preset = {
    id: row.id,
    name: row.name,
    data: row.data,
    createdAt: row.createdAt,
    clip,
    info: infoOf(row),
    factory: row.factory,
    features: featuresOf(row.features, clip !== null, row.aiGenerated),
    pack: packOf(row),
  };
  if (row.private) return json({ ...preset, private: true }, 200, PRIVATE_HEADERS);
  return json(preset, 200, cachedHeaders(PRESET_CDN_CACHE, tags));
};

// a row of a list: its info, its origin, what it does
interface ListRow
  extends Pick<PresetListItem, 'id' | 'name' | 'uniqueUsers' | 'factory' | 'expires'>, InfoRow, PackRow {
  features: DataFeature[];
  hasClip: boolean;
  aiGenerated: boolean;
}

// a preset `p` shown to `viewer` (the user of a session; null: anyone, a list the CDN keeps): not hidden, public or a
// private one of its own (as deleted to anyone else)
const shownTo = (sql: postgres.ISql, viewer: string | null) =>
  sql`NOT p.hidden AND ${viewer ? sql`(NOT p.private OR p.owner_id = ${viewer})` : sql`NOT p.private`}`;

// the columns of a row of a list and where they come from: the presets shown with their scores (and their packs, those
// of the rows: a count or a key needs none)
const listColumns = (sql: postgres.Sql) => sql`
  p.id, p.name, COALESCE(s.unique_users, 0) AS "uniqueUsers", p.category, p.subcategory, p.description, p.tags,
  p.factory, p.features, p.clip_id IS NOT NULL AS "hasClip", p.ai_generated AS "aiGenerated",
  pk.slug AS "packSlug", pk.name AS "packName"`;
// (`viewer`: the user of the session of a list of its own, shownTo)
const listedPresets = (
  sql: postgres.Sql,
  { packs = false, viewer = null }: { packs?: boolean; viewer?: string | null } = {}
) => sql`
  FROM presets p LEFT JOIN preset_scores s ON s.preset_id = p.id
    ${packs ? sql`LEFT JOIN packs pk ON pk.id = p.pack_id AND NOT pk.hidden` : sql``}
  WHERE ${shownTo(sql, viewer)}`;

// the rank of popular: the featured presets first (curated), then every preset by its score (under 1:
// recompute-scores, an unheard one has the share of its kind). A preset saved since the scores were counted has none
// yet: it takes the share of its kind as they were counted (kind_shares, the score of a preset nobody has heard), 0
// before any listens (no shares)
const popularRank = (sql: postgres.Sql) =>
  sql`(p.featured::int + COALESCE(s.score, (SELECT k.share FROM kind_shares k WHERE k.factory = p.factory), 0))`;
// the order of popular (the list and the top): by rank; of equal ranks (the unheard presets of a kind) one with a clip
// first, then the newer one
const popularOrder = (sql: postgres.Sql) =>
  sql`${popularRank(sql)} DESC, p.clip_id IS NOT NULL DESC, p.created_at DESC, p.id DESC`;

const listItem = (row: ListRow): PresetListItem => ({
  id: row.id,
  name: row.name,
  uniqueUsers: row.uniqueUsers,
  ...infoOf(row),
  features: featuresOf(row.features, row.hasClip, row.aiGenerated),
  factory: row.factory,
  pack: packOf(row),
  ...(row.expires !== undefined && { expires: row.expires }),
});

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

// the conditions of a filter (matchesPresetFilter of the schema filters a list of the browser alike): every tag and
// feature asked for, a search in the name, the description and the labels of the tags
const presetFilter = (
  sql: postgres.Sql,
  { q, category, subcategory, tags = [], features = [], origin }: PresetFilter
) => {
  const data = features.filter((feature): feature is DataFeature =>
    (DATA_FEATURES as readonly string[]).includes(feature)
  );
  const pattern = `%${escapeLike(q ?? '')}%`;
  const matching = q ? tagsMatching(q) : [];
  return sql`
    ${category ? sql`AND p.category = ${category}` : sql``}
    ${subcategory ? sql`AND p.subcategory = ${subcategory}` : sql``}
    ${tags.length ? sql`AND p.tags @> ${tags}::text[]` : sql``}
    ${data.length ? sql`AND p.features @> ${data}::text[]` : sql``}
    ${features.includes('clip') ? sql`AND p.clip_id IS NOT NULL` : sql``}
    ${features.includes('ai') ? sql`AND p.ai_generated` : sql``}
    ${origin === 'factory' ? sql`AND p.factory` : origin === 'community' ? sql`AND NOT p.factory` : sql``}
    ${
      q
        ? sql`AND (p.name ILIKE ${pattern} OR p.description ILIKE ${pattern}
            ${matching.length ? sql`OR p.tags && ${matching}::text[]` : sql``})`
        : sql``
    }`;
};

// the popular presets a start opens one of and ◀ ▶ walk without a list: every featured preset (curated) and the
// presets over the popular threshold, in the order of popular (a query of an older browser, of a filter, gets them too)
const getTop = async () => {
  const sql = db();
  const rows = await sql<ListRow[]>`
    SELECT ${listColumns(sql)}
    ${listedPresets(sql, { packs: true })} AND (p.featured OR s.popular)
    ORDER BY ${popularOrder(sql)}
    LIMIT ${TOP_SIZE}`;
  return json(rows.map(listItem), 200, { ...SUMMARY_CACHE, 'Netlify-Cache-Tag': TOP_TAG });
};

// the presets of each category and subcategory (the browser hides the empty ones)
const getCounts = async () => {
  const sql = db();
  const rows = await sql<{ category: PresetCategory | null; subcategory: string | null; count: number }[]>`
    SELECT category, subcategory, count(*)::int AS count FROM presets p WHERE ${shownTo(sql, null)}
    GROUP BY category, subcategory`;
  return json(countPresets(rows), 200, { ...SUMMARY_CACHE, 'Netlify-Cache-Tag': COUNTS_TAG });
};

// keyset pagination, cursor is an opaque [sort key as text, id] pair
const encodeCursor = (key: string, id: string) =>
  Buffer.from(JSON.stringify([key, id])).toString('base64url');
const decodeCursor = (cursor: string): [string, string] => {
  try {
    const [key, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (typeof key !== 'string' || !presetIdSchema.safeParse(id).success) throw new Error();
    return [key, id];
  } catch (e) {
    throw new HttpError(400, 'Invalid cursor');
  }
};

// the key of a cursor of popular (the json_build_array of its query): the rank, whether it has a clip, its creation
const popularKeySchema = z.tuple([z.number(), z.boolean(), z.string()]);
const popularKey = (key: string) => {
  try {
    return popularKeySchema.parse(JSON.parse(key));
  } catch {
    throw new HttpError(400, 'Invalid cursor');
  }
};

// when the cleanup deletes a preset unless it finds listeners (cleanup.mts; none: kept, a preset of an account too)
const expiresColumn = (sql: postgres.Sql) => sql`
  CASE WHEN p.owner_id IS NULL AND p.qualified_at IS NULL AND NOT p.featured AND NOT p.factory
    THEN GREATEST(p.created_at, p.updated_at, p.author_opened_at) + interval '90 days' END AS expires`;

// these presets of a list of the browser (Favorites, Recent, Mine): those still there, in the order asked, one page
// (the browser filters them: matchesPresetFilter), when each is deleted. A private one only to its owner (the session
// of the request: a list of its own, never kept)
const listByIds = async (ids: string[], req: Request) => {
  const sql = db();
  const viewer = await readSessionUserId(req);
  const rows = await sql<ListRow[]>`
    SELECT ${listColumns(sql)}, ${expiresColumn(sql)}
    ${listedPresets(sql, { packs: true, viewer })} AND p.id = ANY(${ids}::uuid[])
    ORDER BY array_position(${ids}::uuid[], p.id)`;
  const page: PresetsPage = { items: rows.map(listItem), nextCursor: null };
  return json(page, 200, viewer ? PRIVATE_HEADERS : undefined);
};

const listPresets = async (url: URL, req: Request) => {
  const parsed = listPresetsQuerySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) throw new HttpError(400, 'Invalid query');
  const { q, sort, cursor, ids } = parsed.data;
  if (ids) return await listByIds(ids, req);
  const sql = db();
  const after = cursor ? decodeCursor(cursor) : null;
  const rank = popularRank(sql);
  const hasClip = sql`p.clip_id IS NOT NULL`;

  const orders: Record<
    PresetSort,
    {
      key: postgres.Fragment;
      after: (key: string, id: string) => postgres.Fragment;
      order: postgres.Fragment;
    }
  > = {
    new: {
      key: sql`p.created_at::text`,
      after: (key, id) => sql`AND (p.created_at, p.id) < (${key}::timestamptz, ${id}::uuid)`,
      order: sql`p.created_at DESC, p.id DESC`,
    },
    name: {
      key: sql`p.name`,
      after: (key, id) => sql`AND (p.name, p.id) > (${key}, ${id}::uuid)`,
      order: sql`p.name, p.id`,
    },
    popular: {
      key: sql`json_build_array(${rank}, ${hasClip}, p.created_at)::text`,
      after: (key, id) => {
        const [keyRank, keyClip, keyCreated] = popularKey(key);
        return sql`AND (${rank}, ${hasClip}, p.created_at, p.id)
          < (${keyRank}::float8, ${keyClip}::boolean, ${keyCreated}::timestamptz, ${id}::uuid)`;
      },
      order: popularOrder(sql),
    },
  };
  const { key, after: afterOf, order } = orders[sort];
  // popular goes on after the preset of the cursor where it is now: the scores are counted again every 30 minutes, the
  // presets nobody has heard all move with the share of their kind, and after the rank of before the rest of them was
  // skipped or given again. A preset no longer listed (hidden since): the key of the cursor
  const afterKey = async ([cursorKey, id]: [string, string]) => {
    if (sort !== 'popular') return cursorKey;
    // a cursor of another shape is refused before any query
    popularKey(cursorKey);
    const [anchor] = await sql<{ anchorKey: string }[]>`
      SELECT ${key} AS "anchorKey" ${listedPresets(sql)} AND p.id = ${id}::uuid`;
    return anchor?.anchorKey ?? cursorKey;
  };
  const afterCondition = after ? afterOf(await afterKey(after), after[1]) : sql``;

  // the first page tells how many presets the filter has (the browser shows the number), the next ones don't
  const [rows, counted] = await Promise.all([
    sql<(ListRow & { cursorKey: string })[]>`
      SELECT ${listColumns(sql)}, ${key} AS "cursorKey"
      ${listedPresets(sql, { packs: true })} ${presetFilter(sql, parsed.data)}
        ${afterCondition}
      ORDER BY ${order}
      LIMIT ${PAGE_SIZE + 1}`,
    after
      ? null
      : sql<{ total: number }[]>`
          SELECT count(*)::int AS total ${listedPresets(sql)} ${presetFilter(sql, parsed.data)}`,
  ]);

  const items = rows.slice(0, PAGE_SIZE).map(listItem);
  const last = rows[PAGE_SIZE - 1];
  const page: PresetsPage = {
    items,
    nextCursor: rows.length > PAGE_SIZE ? encodeCursor(last.cursorKey, last.id) : null,
    ...(counted && { total: counted[0]?.total ?? 0 }),
  };
  return json(
    page,
    200,
    q ? { 'Cache-Control': 'no-store' } : { ...LIST_CACHE, 'Netlify-Cache-Tag': LISTS_TAG }
  );
};

// a report costs a captcha (after what is cheap to refuse, as a save); reports never hide a preset of the synth nor a
// featured one (they are stored all the same)
const reportPreset = async (id: string, req: Request, context: Context) => {
  const presetId = parseId(id);
  const parsed = reportPresetRequestSchema.safeParse(await readJson(req, MAX_BODY_BYTES));
  if (!parsed.success) throw new HttpError(400, 'Invalid report');
  const sql = db();
  const ipHash = getIpHash(context);
  if ((await countLastHour('reports', ipHash)) >= REPORTS_PER_HOUR)
    throw new HttpError(429, 'Too many reports, try again later');

  const [preset] = await sql`SELECT id FROM presets WHERE id = ${presetId} AND NOT private`;
  if (!preset) throw new HttpError(404, 'Preset not found');
  if (!(await verifyTurnstile(parsed.data.turnstileToken, context.ip)))
    throw new HttpError(403, 'Captcha check failed, try again');

  await sql`INSERT INTO reports (preset_id, ip_hash) VALUES (${presetId}, ${ipHash}) ON CONFLICT DO NOTHING`;
  const hidden = await sql<{ id: string; packId: string | null }[]>`
    UPDATE presets SET hidden = true
    WHERE id = ${presetId} AND NOT hidden AND NOT factory AND NOT featured
      AND (SELECT count(*) FROM reports WHERE preset_id = ${presetId}) >= ${envNumber(
        'REPORT_HIDE_THRESHOLD',
        5
      )}
    RETURNING id, pack_id AS "packId"`;
  // the CDN keeps answering it (and its pack) until purged
  if (hidden.length > 0) context.waitUntil(purgeTags(presetTags(presetId, hidden[0].packId)));
  return empty();
};

// the user of the session of a request about its own presets (none: 401)
const ownerOf = async (req: Request, what: string) => {
  const ownerId = await sessionUserId(req);
  if (!ownerId) throw signInError(what);
  return ownerId;
};

// a body of ids of own presets (OWN_IDS_MAX of 36 characters), or of what a browser kept (CLAIM_MAX of each: a token
// of up to 128 characters by its id, a Favorite)
const OWN_BODY_BYTES = 256 * 1024;

const parseOwnBody = async <T,>(req: Request, schema: z.ZodType<T>) => {
  const parsed = schema.safeParse(await readJson(req, OWN_BODY_BYTES));
  if (!parsed.success) throw new HttpError(400, 'Invalid request');
  return parsed.data;
};

// the ids of a request in lower case, as the DB gives them (the tags of the CDN are those of the DB)
const lowerIds = (ids: string[]) => [...new Set(ids.map((id) => id.toLowerCase()))];

// Mine of an account: its presets (the hidden ones are as deleted), who sees each, when it was saved last, the newer
// first; its Favorites (those still there, the last added first). Its session's alone: never kept
const getMine = async (req: Request) => {
  const ownerId = await readSessionUserId(req);
  if (!ownerId) throw signInError('see your presets');
  const sql = db();
  const [rows, favorites] = await Promise.all([
    sql<(ListRow & { private: boolean; savedAt: string })[]>`
      SELECT ${listColumns(sql)}, p.private, GREATEST(p.created_at, p.updated_at) AS "savedAt"
      ${listedPresets(sql, { packs: true, viewer: ownerId })} AND p.owner_id = ${ownerId}
      ORDER BY p.created_at DESC, p.id DESC`,
    sql<{ presetId: string }[]>`
      SELECT f.preset_id AS "presetId" FROM favorites f JOIN presets p ON p.id = f.preset_id
      WHERE f.user_id = ${ownerId} AND ${shownTo(sql, ownerId)}
      ORDER BY f.created_at DESC`,
  ]);
  const presets = rows.map((row): OwnPresetItem => ({
    ...listItem(row),
    private: row.private,
    savedAt: row.savedAt,
  }));
  const mine: MineResponse = { presets, favorites: favorites.map(({ presetId }) => presetId) };
  return json(mine, 200, PRIVATE_HEADERS);
};

// Own presets made private or public at once (their clips follow them; a pack leaves a private one: packs.mts), in a
// transaction (changeVisibility). A public name or sound another public preset has stays private (`taken`: the client
// asks for a new name; `duplicate`: it tells)
const setVisibility = async (req: Request, context: Context) => {
  const ownerId = await ownerOf(req, 'change who sees your presets');
  const { ids, private: isPrivate } = await parseOwnBody(req, presetVisibilityRequestSchema);
  const { changed, taken, duplicate, clips } = await changeVisibilityNow(
    context,
    lowerIds(ids),
    ownerId,
    isPrivate
  );
  const response: PresetVisibilityResponse = { changed, taken, duplicate, ...followedOf(clips) };
  return json(response);
};

// Own presets deleted (never one of the synth nor one a row of a pack plays: the pages of the site keep it), with
// their own private clips nothing else opens with (a public one may have its link shared: it stays), in one
// transaction
const deletePresets = async (req: Request, context: Context) => {
  const ownerId = await ownerOf(req, 'delete your presets');
  const { ids } = await parseOwnBody(req, deletePresetsRequestSchema);
  const { deleted, clips } = await db().begin(async (sql) => {
    const deleted = await sql<
      { id: string; clipId: string | null; packId: string | null; private: boolean }[]
    >`
      DELETE FROM presets
      WHERE id = ANY(${lowerIds(ids)}::uuid[]) AND owner_id = ${ownerId} AND NOT factory
        AND NOT EXISTS (SELECT 1 FROM pack_items WHERE preset_id = presets.id)
      RETURNING id, clip_id AS "clipId", pack_id AS "packId", private`;
    const clipIds = distinctIds(deleted.map(({ clipId }) => clipId));
    const clips =
      clipIds.length === 0
        ? []
        : await sql<{ id: string }[]>`
            DELETE FROM clips c
            WHERE c.id = ANY(${clipIds}::uuid[]) AND c.owner_id = ${ownerId} AND c.private
              AND NOT EXISTS (SELECT 1 FROM presets p WHERE p.clip_id = c.id)
              AND NOT EXISTS (SELECT 1 FROM pack_items i WHERE i.clip_id = c.id)
            RETURNING c.id`;
    return { deleted, clips };
  });
  // (a public one leaves the popular presets, the counts and the lists too)
  context.waitUntil(
    purgeTags([
      ...deleted.flatMap(({ id, packId }) => presetTags(id, packId)),
      ...clips.map(({ id }) => clipTag(id)),
      ...(deleted.some((row) => !row.private) ? SUMMARY_TAGS : []),
    ])
  );
  return json({ deleted: deleted.map(({ id }) => id) } as DeletePresetsResponse);
};

// a Favorite of an account added (never a private preset of another; the oldest past FAVORITES_MAX go) or removed
const setFavorite = async (id: string, req: Request, on: boolean) => {
  const presetId = parseId(id);
  const userId = await ownerOf(req, 'keep your favorites');
  const sql = db();
  if (!on) {
    await sql`DELETE FROM favorites WHERE user_id = ${userId} AND preset_id = ${presetId}`;
    return empty();
  }
  const added = await sql`
    INSERT INTO favorites (user_id, preset_id)
    SELECT ${userId}, p.id FROM presets p WHERE p.id = ${presetId} AND ${shownTo(sql, userId)}
    ON CONFLICT (user_id, preset_id) DO UPDATE SET created_at = now()
    RETURNING preset_id`;
  if (added.length === 0) throw new HttpError(404, 'Preset not found');
  await trimFavorites(sql, userId);
  return empty();
};

// the Favorites of an account past FAVORITES_MAX (the oldest) go
const trimFavorites = (sql: postgres.ISql, userId: string) => sql`
  DELETE FROM favorites WHERE user_id = ${userId} AND preset_id NOT IN (
    SELECT preset_id FROM favorites WHERE user_id = ${userId}
    ORDER BY created_at DESC, preset_id LIMIT ${FAVORITES_MAX})`;

// the pairs of ids and the hashes of their secrets a browser kept (the DB keeps only the hashes)
const tokenPairs = (tokens: Record<string, string> = {}) => {
  const entries = Object.entries(tokens);
  return { ids: entries.map(([id]) => id.toLowerCase()), hashes: entries.map(([, token]) => sha256(token)) };
};

// The first sign-in of a browser, in one transaction: the account takes the presets and clips saved from it without an
// account (of no one, shown, the hash of their secret the one it kept; then edited by the session alone) and its
// Favorites (in their order, the last added first; none of a private preset of another). A preset of a name the
// account has (a private one of it) is renamed "Name (2)"… (its tags purged: its name is in the answers the CDN keeps);
// one of a sound or a clip of notes the account has already stays of no one (the hash is unique among the rows of an
// account), the browser's still: it keeps its secret (`left`). How many of each it took
const claim = async (req: Request, context: Context) => {
  const userId = await ownerOf(req, 'keep your presets');
  const {
    presetEditTokens,
    clipEditTokens,
    presetFavorites = [],
  } = await parseOwnBody(req, claimRequestSchema);
  const presets = tokenPairs(presetEditTokens);
  const clips = tokenPairs(clipEditTokens);
  const favoriteIds = lowerIds(presetFavorites);

  const { response, renamed } = await db().begin(async (sql) => {
    // the presets of no one whose secret the browser kept
    const claimable = () => sql`
      unnest(${presets.ids}::uuid[], ${presets.hashes}::text[]) AS t(id, hash)
      WHERE p.id = t.id AND p.edit_token_hash = t.hash AND p.owner_id IS NULL AND NOT p.hidden
        AND NOT EXISTS (SELECT 1 FROM presets q WHERE q.owner_id = ${userId} AND q.hash = p.hash)`;
    // those of a name of the account first, under a free name each
    const conflicting =
      presets.ids.length === 0
        ? []
        : await sql<{ id: string; name: string; packId: string | null }[]>`
            SELECT p.id, p.name, p.pack_id AS "packId" FROM presets p, ${claimable()}
              AND EXISTS (SELECT 1 FROM presets q WHERE q.owner_id = ${userId} AND lower(q.name) = lower(p.name))`;
    const renamed: { id: string; packId: string | null }[] = [];
    for (const { id, name, packId } of conflicting) {
      const free = await freeName(sql, name, { ownerId: userId });
      const taken = await sql`
        UPDATE presets SET owner_id = ${userId}, edit_token_hash = NULL, name = ${free}
        WHERE id = ${id} AND owner_id IS NULL RETURNING id`;
      if (taken.length > 0) renamed.push({ id, packId });
    }
    // the Favorites: the first of the list the newest (a millisecond apart), those the account has already keep their
    // place (a preset taken beside them is of no one before: public, a Favorite either way)
    const [claimed, claimedClips, favorites] = await Promise.all([
      presets.ids.length === 0
        ? []
        : sql<{ id: string }[]>`
            UPDATE presets p SET owner_id = ${userId}, edit_token_hash = NULL FROM ${claimable()} RETURNING p.id`,
      clips.ids.length === 0
        ? []
        : sql<{ id: string }[]>`
            UPDATE clips c SET owner_id = ${userId}, edit_token_hash = NULL
            FROM unnest(${clips.ids}::uuid[], ${clips.hashes}::text[]) AS t(id, hash)
            WHERE c.id = t.id AND c.edit_token_hash = t.hash AND c.owner_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM clips d WHERE d.owner_id = ${userId} AND d.hash = c.hash)
            RETURNING c.id`,
      favoriteIds.length === 0
        ? []
        : sql<{ presetId: string }[]>`
            INSERT INTO favorites (user_id, preset_id, created_at)
            SELECT ${userId}, p.id, now() - f.n * interval '1 millisecond'
            FROM unnest(${favoriteIds}::uuid[]) WITH ORDINALITY AS f(id, n)
              JOIN presets p ON p.id = f.id AND ${shownTo(sql, userId)}
            ON CONFLICT (user_id, preset_id) DO NOTHING
            RETURNING preset_id AS "presetId"`,
    ]);
    if (favorites.length > 0) await trimFavorites(sql, userId);
    // (those still of no one by the secret the browser kept: a sound or notes the account has; any other it forgets)
    const [leftPresets, leftClips] = await Promise.all([
      presets.ids.length === 0
        ? []
        : sql<{ id: string }[]>`
            SELECT p.id FROM presets p, unnest(${presets.ids}::uuid[], ${presets.hashes}::text[]) AS t(id, hash)
            WHERE p.id = t.id AND p.edit_token_hash = t.hash AND p.owner_id IS NULL AND NOT p.hidden`,
      clips.ids.length === 0
        ? []
        : sql<{ id: string }[]>`
            SELECT c.id FROM clips c, unnest(${clips.ids}::uuid[], ${clips.hashes}::text[]) AS t(id, hash)
            WHERE c.id = t.id AND c.edit_token_hash = t.hash AND c.owner_id IS NULL`,
    ]);
    const response: ClaimResponse = {
      presets: renamed.length + claimed.length,
      clips: claimedClips.length,
      favorites: favorites.length,
      ...((leftPresets.length > 0 || leftClips.length > 0) && {
        left: { presets: leftPresets.map(({ id }) => id), clips: leftClips.map(({ id }) => id) },
      }),
    };
    return { response, renamed };
  });
  context.waitUntil(purgeTags(renamed.flatMap(({ id, packId }) => presetTags(id, packId))));
  return json(response);
};

export default async (req: Request, context: Context) => {
  try {
    const url = new URL(req.url);
    const [id, action, ...rest] = url.pathname
      .replace(/^\/api\/presets\/?/, '')
      .split('/')
      .filter(Boolean);
    if (rest.length > 0) throw new HttpError(404, 'Not found');

    if (!id) {
      if (req.method === 'GET') return await listPresets(url, req);
      if (req.method === 'POST') return await savePreset(req, context);
    } else if (id === 'top' && !action) {
      if (req.method === 'GET') return await getTop();
    } else if (id === 'counts' && !action) {
      if (req.method === 'GET') return await getCounts();
    } else if (id === 'name-available' && !action) {
      if (req.method === 'GET') return await getNameAvailable(url, req);
    } else if (id === 'claim' && !action) {
      if (req.method === 'POST') return await claim(req, context);
    } else if (id === 'mine') {
      if (!action && req.method === 'GET') return await getMine(req);
      if (action === 'visibility' && req.method === 'POST') return await setVisibility(req, context);
      if (action === 'delete' && req.method === 'POST') return await deletePresets(req, context);
      if (action && action !== 'visibility' && action !== 'delete') throw new HttpError(404, 'Not found');
    } else if (!action) {
      if (req.method === 'GET') return await getPreset(id, req);
      if (req.method === 'PUT') return await updatePreset(id, req, context);
    } else if (action === 'report') {
      if (req.method === 'POST') return await reportPreset(id, req, context);
    } else if (action === 'opened') {
      if (req.method === 'POST') return await markOpened(id, req);
    } else if (action === 'info') {
      if (req.method === 'PUT') return await updatePresetInfo(id, req, context);
    } else if (action === 'favorite') {
      if (req.method === 'PUT') return await setFavorite(id, req, true);
      if (req.method === 'DELETE') return await setFavorite(id, req, false);
    } else throw new HttpError(404, 'Not found');
    throw new HttpError(405, 'Method not allowed');
  } catch (error) {
    return errorResponse(error, 'presets');
  }
};

export const config: Config = {
  path: ['/api/presets', '/api/presets/*'],
};
