import type postgres from 'postgres';
import type { Clip } from '../../libs/preset-schema/src';
import { db } from './db';

// a Postgres error of SQLSTATE `code` on `constraint`
const violation = (code: string) => (error: unknown, constraint: string) => {
  const { code: errorCode, constraint_name } = error as { code?: string; constraint_name?: string };
  return errorCode === code && constraint_name === constraint;
};
export const isUniqueViolation = violation('23505');
export const isForeignKeyViolation = violation('23503');

// a clip as it is stored: its name apart from its data (the same notes under another name are the same clip)
export const clipOfRow = (name: string | null, data: Omit<Clip, 'name'>): Clip => ({
  ...data,
  ...(name !== null && { name }),
});

// the ids of rows that name one, each once (null: none)
export const distinctIds = (ids: (string | null)[]) => [
  ...new Set(ids.filter((id): id is string => id !== null)),
];

// a clip `c` of `ownerId` that may be private: no public preset opens with it, nor a preset of another (private too:
// its owner opens it), nor a row of a pack plays it (presets.mts makes its clips follow them, clips.mts a save asks it)
export const opensPrivately = (sql: postgres.ISql, ownerId: string) => sql`
  NOT EXISTS (
    SELECT 1 FROM presets p WHERE p.clip_id = c.id AND (NOT p.private OR p.owner_id IS DISTINCT FROM ${ownerId}))
  AND NOT EXISTS (SELECT 1 FROM pack_items i WHERE i.clip_id = c.id)`;

// the rows of a sound or of notes (their hash) a request of `userId` meets (null: none signed in): its own (private
// or public; the hash is unique among the rows of an account) and the public one (unique among those; of a preset,
// hidden too); a private one of another is not there for it
export const ownAndShared = <T extends { ownerId: string | null; private: boolean }>(
  rows: readonly T[],
  userId: string | null
) => ({
  own: userId === null ? undefined : rows.find(({ ownerId }) => ownerId === userId),
  shared: rows.find((row) => !row.private),
});

// the row a save of a sound or of notes saved before answers with (none: a new one): of a private save the own one
// (another's public one: a row of its own), of a public save the own one where it is public, else the public one, else
// the own private one (a clip made public where it can: clips.mts; a preset as it is)
export const savedBefore = <T extends { private: boolean }>(
  { own, shared }: { own?: T; shared?: T },
  isPrivate: boolean
) => (isPrivate ? own : own && !own.private ? own : (shared ?? own));

// a row of the sound or the notes is there, one a request may not meet too (a private one of another): until
// 013_private_unique.sql the unique hash of the whole table holds them against any other row
export const isHashHeld = async (table: 'presets' | 'clips', hash: string) => {
  const sql = db();
  const [row] = await sql<{ held: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM ${sql(table)} WHERE hash = ${hash}) AS held`;
  return row?.held === true;
};

// the rows an IP made in the last hour (its limits)
export const countLastHour = async (table: 'presets' | 'reports' | 'clips', ipHash: string) => {
  const sql = db();
  const [{ count }] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM ${sql(table)}
    WHERE ip_hash = ${ipHash} AND created_at > now() - interval '1 hour'`;
  return count;
};
