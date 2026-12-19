import type { Config } from '@netlify/functions';
import type postgres from 'postgres';
import { PACK_ROLE_SLUGS, PACK_SLUG, PACK_SLUG_MAX_LENGTH, routedMacros } from '../../libs/preset-schema/src';
import type {
  Clip,
  Genre,
  Pack,
  PackCover,
  PackKind,
  PackListItem,
  PackPreset,
  PackRole,
} from '../../libs/preset-schema/src';
import { cachedHeaders, PACKS_TAG, packTag, PRESET_CDN_CACHE, SUMMARY_CACHE } from '../utils/cdn-cache';
import { db } from '../utils/db';
import { errorResponse, HttpError, json } from '../utils/http';
import { clipOfRow } from '../utils/queries';

const packNotFound = () => new HttpError(404, 'Pack not found');

// a pack as its row has it
interface PackRow {
  id: string;
  slug: string;
  name: string;
  kind: PackKind;
  genre: Genre;
  subgenre: string;
  description: string;
  descriptionEs: string;
  descriptionDe: string;
  // the titles of its pages (null: a pack written before them)
  title: string | null;
  titleEs: string | null;
  titleDe: string | null;
  coverColor: string | null;
  coverLines: string[] | null;
  coverImage: string | null;
  featured: boolean;
  createdAt: Date;
}

const packColumns = (sql: postgres.Sql) => sql`
  pk.id, pk.slug, pk.name, pk.kind, pk.genre, pk.subgenre, pk.description,
  pk.description_es AS "descriptionEs", pk.description_de AS "descriptionDe",
  pk.title, pk.title_es AS "titleEs", pk.title_de AS "titleDe",
  pk.cover_color AS "coverColor", pk.cover_lines AS "coverLines", pk.cover_image AS "coverImage", pk.featured,
  pk.created_at AS "createdAt"`;

const coverOf = ({ coverColor, coverLines, coverImage }: PackRow): PackCover =>
  coverImage !== null
    ? { image: coverImage }
    : { color: coverColor ?? '#000000', lines: [coverLines?.[0] ?? '', coverLines?.[1] ?? ''] };

// the titles of the pages of a pack, all three or none (a pack written before them: its pages have its name)
const titlesOf = ({ title, titleEs, titleDe }: PackRow) =>
  title !== null && titleEs !== null && titleDe !== null
    ? { titles: { en: title, es: titleEs, de: titleDe } }
    : {};

const packOf = (row: PackRow) => ({
  slug: row.slug,
  name: row.name,
  kind: row.kind,
  genre: row.genre,
  subgenre: row.subgenre,
  description: row.description,
  cover: coverOf(row),
  featured: row.featured,
  createdAt: new Date(row.createdAt).toISOString(),
});

// the roles of a pack in the order of the list (a role the list hasn't: none)
const rolesOf = (roles: (string | null)[]) => PACK_ROLE_SLUGS.filter((role) => roles.includes(role));

// the tempo of a pack of loops, its slowest clip and its fastest (sfx: none, their clips are no tempo)
const bpmOf = (kind: PackKind, tempos: (number | null)[]): [number, number] | null => {
  const known = tempos.filter((bpm): bpm is number => bpm !== null);
  return kind === 'loops' && known.length > 0 ? [Math.min(...known), Math.max(...known)] : null;
};

interface ListRow extends PackRow {
  count: number;
  presetCount: number;
  slowest: number | null;
  fastest: number | null;
  roles: (string | null)[];
  names: string[];
}

// the rows of packs of their presets to show (a row: a preset and the clip it plays; neither private: the script of
// the packs writes none such)
const shownRows = (sql: postgres.Sql) => sql`
  pack_items i JOIN presets p ON p.id = i.preset_id AND NOT p.hidden AND NOT p.private
    JOIN clips c ON c.id = i.clip_id AND NOT c.private`;

// every pack that has a row to show, whole: the browser filters, sorts and counts them itself (a few dozen). In the
// order of popular: the featured ones first, then by score (recompute-scores: the listeners of its presets who stayed);
// a pack not counted yet has the share of its kind (its presets are of the synth: factory), then the newer one
const listPacks = async () => {
  const sql = db();
  const rows = await sql<ListRow[]>`
    SELECT ${packColumns(sql)}, count(*)::int AS count, count(DISTINCT p.id)::int AS "presetCount",
      min((c.data->>'bpm')::float8) AS slowest, max((c.data->>'bpm')::float8) AS fastest,
      array_agg(DISTINCT i.role) AS roles,
      array_agg(COALESCE(i.title, p.name) ORDER BY i.position) AS names
    FROM packs pk JOIN ${shownRows(sql)} ON i.pack_id = pk.id
    WHERE NOT pk.hidden
    GROUP BY pk.id
    ORDER BY pk.featured::int + COALESCE(pk.score, (SELECT k.share FROM kind_shares k WHERE k.factory), 0) DESC,
      pk.created_at DESC, pk.slug`;
  const packs = rows.map((row): PackListItem => ({
    ...packOf(row),
    count: row.count,
    presetCount: row.presetCount,
    bpm: bpmOf(row.kind, [row.slowest, row.fastest]),
    roles: rolesOf(row.roles),
    names: row.names,
  }));
  // (kept 5 minutes by the CDN, as the popular presets: its order is their scores; under its tag: the script of the
  // packs purges it before the build of the site reads it)
  return json(packs, 200, { ...SUMMARY_CACHE, 'Netlify-Cache-Tag': PACKS_TAG });
};

// a row of a pack: its preset (of its data the routes and the macros alone: what the answer tells of them) and its clip
interface PresetRow {
  id: string;
  name: string;
  title: string | null;
  role: PackRole | null;
  section: string | null;
  loop: boolean;
  duration: number | null;
  mod: unknown;
  mac: unknown;
  clipId: string;
  clipName: string | null;
  clipData: Omit<Clip, 'name'>;
  previewKey: string | null;
  previewDuration: number | null;
  previewPeaks: number[] | null;
}

const presetOf = (kind: PackKind, row: PresetRow): PackPreset => ({
  id: row.id,
  name: row.name,
  title: row.title,
  role: row.role,
  section: row.section,
  loop: row.loop,
  clip: { id: row.clipId, clip: clipOfRow(row.clipName, row.clipData) },
  duration: kind === 'sfx' ? row.duration : null,
  macros: routedMacros({ mod: row.mod, mac: row.mac }),
  preview:
    row.previewKey !== null && row.previewDuration !== null
      ? { key: row.previewKey, duration: row.previewDuration, peaks: row.previewPeaks ?? [] }
      : null,
});

// a pack with its rows in its order, each a preset and its clip whole (a hidden preset is none). Kept by the CDN under
// its tag: a write that changes or hides one of its presets or changes a clip of its rows purges it, so does the script
// that writes it (`netlify api purgeCache`). A pack hidden, of no row to show or of no slug is a 404 never cached
const getPack = async (slug: string) => {
  if (slug.length > PACK_SLUG_MAX_LENGTH || !PACK_SLUG.test(slug)) throw packNotFound();
  const sql = db();
  const [pack] = await sql<PackRow[]>`
    SELECT ${packColumns(sql)} FROM packs pk WHERE pk.slug = ${slug} AND NOT pk.hidden`;
  if (!pack) throw packNotFound();
  const rows = await sql<PresetRow[]>`
    SELECT p.id, p.name, i.title, i.role, i.section, i.loop, i.duration, p.data->'mod' AS mod, p.data->'mac' AS mac,
      c.id AS "clipId", c.name AS "clipName", c.data AS "clipData",
      i.preview_key AS "previewKey", i.preview_duration AS "previewDuration", i.preview_peaks AS "previewPeaks"
    FROM ${shownRows(sql)}
    WHERE i.pack_id = ${pack.id}
    ORDER BY i.position`;
  if (rows.length === 0) throw packNotFound();
  const presets = rows.map((row) => presetOf(pack.kind, row));
  const response: Pack = {
    ...packOf(pack),
    // (the pages of the packs of the site in its other languages)
    descriptions: { es: pack.descriptionEs, de: pack.descriptionDe },
    ...titlesOf(pack),
    bpm: bpmOf(
      pack.kind,
      presets.map(({ clip }) => clip.clip.bpm)
    ),
    roles: rolesOf(rows.map(({ role }) => role)),
    presets,
  };
  return json(response, 200, cachedHeaders(PRESET_CDN_CACHE, [packTag(pack.id)]));
};

export default async (req: Request) => {
  try {
    const url = new URL(req.url);
    const [slug, ...rest] = url.pathname
      .replace(/^\/api\/packs\/?/, '')
      .split('/')
      .filter(Boolean);
    if (rest.length > 0) throw new HttpError(404, 'Not found');
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    return slug ? await getPack(slug) : await listPacks();
  } catch (error) {
    return errorResponse(error, 'packs');
  }
};

export const config: Config = {
  path: ['/api/packs', '/api/packs/*'],
};
