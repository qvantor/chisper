// The packs of presets (db/migrations/009_packs.sql) as the files of tmp/packs say them (<slug>.json beside the covers,
// not in git; checked by `packFileSchema` of libs/preset-schema): a pack made or changed by its slug, its rows (a preset
// and the clip it plays) given their place, title, role, section, loop mark, duration and preview, a row it had and the
// file hasn't any more out of it (a preset of none of its rows out of the pack). A preset of a pack is a visible preset
// of the synth (factory) of the name the file says (a file of another preset stops the run), of one pack: a preset of
// another pack stops the run unless that pack is written too. A row plays the clip the file names (one of the database)
// or the one its preset opens with, as long as its sound at least (PLAY ALL goes on to the next at the end of the clip:
// a shorter one would cut its tail). The preview of every row is made (previews.mjs: the core of the tree built first,
// ffmpeg: FFMPEG of the environment or the PATH; those made before kept in tmp/packs/previews, to listen to); one that
// fails its checks stops the run. A dry run unless `--apply` (DATABASE_URL of .env or of the environment), which, in
// this order: puts the mp3s the bucket of the previews hasn't (R2_PREVIEWS_BUCKET and the R2_* of .env), writes the
// packs and their previews in one transaction, purges what the CDN keeps of them (their list, each pack, its presets:
// a preset answers the name of its pack; NETLIFY_SITE_ID) and builds the site (its pages of the packs read the API at
// its build: NETLIFY_BUILD_HOOK). A database on this machine: no purge nor build.
//   node scripts/packs/pack.mjs <slug>… | --all [--apply]
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bucketEtags, readEnv, require, root, siteBucket } from '../bench-common.mjs';
import { loadApp } from '../bench-perf/util.mjs';
import { withPresetsDb } from '../presets/db.mjs';
import { isMain } from '../site/main.mjs';
import { purgeTags, triggerBuild } from './netlify.mjs';
import { CACHE_DIR, ffmpegVersion, loadRenderer, makePreview } from './previews.mjs';

// the files of the packs and their covers (cover.mjs), not in git
export const PACKS_DIR = path.join(root, 'tmp', 'packs');

export const loadSchema = (name = 'pack') =>
  loadApp({ contents: `export { CLIP_PPQ, packFileSchema } from './libs/preset-schema/src';`, name });

// a sound of a pack may be this much longer than its clip (s): the rounding of the seconds of its file
const LONGER = 0.001;

// the files of `slugs` (all: every file of the folder), each parsed or its errors
export const readPacks = (schema, slugs, dir = PACKS_DIR) => {
  const names = slugs ?? readdirSync(dir).filter((name) => name.endsWith('.json'));
  return names.map((name) => {
    const file = path.join(dir, name.endsWith('.json') ? name : `${name}.json`);
    const parsed = schema.packFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    const slug = path.basename(file, '.json');
    if (!parsed.success)
      return {
        slug,
        errors: parsed.error.issues.map(({ path: at, message }) => `${at.join('.')}: ${message}`),
      };
    if (parsed.data.slug !== slug) return { slug, errors: [`slug: ${parsed.data.slug}, not its file's`] };
    return { slug, pack: parsed.data };
  });
};

// what a run writes (pure: the test of the script). `packs`: the files read (readPacks); `presets`: the rows of the
// database of their presets and of the presets of their packs now ({id, name, hidden, private, factory, clipId,
// packSlug});
// `known`: the slugs of the packs of the database; `clips`: the clips the files name that the database has; `seconds`:
// the seconds of the clips the rows play, by their ids (one missing: not checked); `privateClips`: the ids of those of
// them that are private (its owner alone opens one: packs.mts shows no row of it, a deletion of its account none)
export const plan = (packs, presets, { known = [], clips = [], seconds = {}, privateClips = [] } = {}) => {
  const lines = [];
  const problems = [];
  const rows = new Map(presets.map((row) => [row.id.toLowerCase(), row]));
  const clipsKnown = new Set(clips.map((id) => id.toLowerCase()));
  const secondsOf = new Map(Object.entries(seconds).map(([id, s]) => [id.toLowerCase(), s]));
  const privateOf = new Set(privateClips.map((id) => id.toLowerCase()));
  const written = new Set(packs.map(({ slug }) => slug));
  const owner = new Map();
  const assignments = [];
  for (const { slug, pack, errors } of packs) {
    if (errors) {
      problems.push(...errors.map((error) => `${slug}: ${error}`));
      continue;
    }
    const sounds = new Set();
    pack.presets.forEach((preset, position) => {
      const id = preset.id.toLowerCase();
      const row = rows.get(id);
      const at = `${slug} #${position + 1} ${preset.title ?? preset.name}`;
      if (!row) return problems.push(`${at}: no preset ${id}`);
      if (row.name !== preset.name) problems.push(`${at}: the preset ${id} is “${row.name}”`);
      if (row.hidden) problems.push(`${at}: hidden`);
      // (its owner alone opens it: packs.mts shows no row of it)
      if (row.private) problems.push(`${at}: private`);
      if (!row.factory) problems.push(`${at}: not a preset of the synth (factory)`);
      const clip = preset.clip?.toLowerCase() ?? row.clipId?.toLowerCase() ?? null;
      if (!clip) problems.push(`${at}: no clip`);
      else if (preset.clip && !clipsKnown.has(clip)) problems.push(`${at}: no clip ${clip}`);
      else if (privateOf.has(clip)) problems.push(`${at}: its clip ${clip} is private`);
      else if (sounds.has(`${id} ${clip}`)) problems.push(`${at}: its clip ${clip} in another row`);
      const clipSeconds = clip ? secondsOf.get(clip) : undefined;
      // (a sound cut out of its clip from `from`: there to its end)
      const end = (preset.from ?? 0) + (preset.duration ?? 0);
      if (preset.duration !== undefined && clipSeconds !== undefined && end > clipSeconds + LONGER)
        problems.push(
          `${at}: its clip ${clip} plays ${clipSeconds} s, its sound ${preset.from ? `${preset.from} s + ` : ''}` +
            `${preset.duration} s`
        );
      sounds.add(`${id} ${clip}`);
      if (owner.has(id) && owner.get(id) !== slug) problems.push(`${at}: of ${owner.get(id)} too`);
      else if (row.packSlug && row.packSlug !== slug && !written.has(row.packSlug))
        problems.push(`${at}: of the pack ${row.packSlug}, which is not written`);
      owner.set(id, slug);
      assignments.push({
        id,
        slug,
        clip,
        position,
        title: preset.title ?? null,
        role: preset.role ?? null,
        section: preset.section ?? null,
        loop: preset.loop ?? false,
        duration: preset.duration ?? null,
        // (its preview alone: what it is called, how it is cut out of its render)
        name: preset.title ?? preset.name,
        kind: pack.kind,
        ...Object.fromEntries(
          ['from', 'fade', 'fadeIn'].flatMap((key) => (key in preset ? [[key, preset[key]]] : []))
        ),
      });
    });
  }
  // the presets of a pack written that its file has not
  const leaving = presets
    .filter(({ id, packSlug }) => packSlug && written.has(packSlug) && !owner.has(id.toLowerCase()))
    .map(({ id, packSlug }) => ({ id: id.toLowerCase(), slug: packSlug }));

  for (const { slug, pack } of packs) {
    if (!pack) continue;
    const own = assignments.filter((assignment) => assignment.slug === slug);
    const ownPresets = new Set(own.map(({ id }) => id)).size;
    const loops = own.filter(({ loop }) => loop).length;
    const out = leaving.filter((left) => left.slug === slug).length;
    lines.push(
      `${known.includes(slug) ? 'change' : 'make'} ${slug}: ${own.length} sounds of ${ownPresets} presets` +
        `${loops ? `, ${loops} loops` : ''}${out ? `, ${out} presets out of it` : ''}`
    );
  }
  lines.push(...problems.map((problem) => `  ${problem}`));
  return {
    packs: packs.flatMap(({ pack }) => (pack ? [pack] : [])),
    assignments,
    leaving,
    lines,
    blocked: problems.length > 0,
  };
};

// the columns of a pack as the database keeps them
export const packColumns = (pack) => ({
  slug: pack.slug,
  name: pack.name,
  kind: pack.kind,
  genre: pack.genre,
  subgenre: pack.subgenre,
  description: pack.description.en,
  description_es: pack.description.es,
  description_de: pack.description.de,
  title: pack.title.en,
  title_es: pack.title.es,
  title_de: pack.title.de,
  cover_color: 'color' in pack.cover ? pack.cover.color : null,
  cover_lines: 'lines' in pack.cover ? pack.cover.lines : null,
  cover_image: 'image' in pack.cover ? pack.cover.image : null,
  featured: pack.featured,
});

// a row by its sound: its preset and its clip
export const soundOf = ({ id, clip }) => `${id} ${clip}`;

// the plan in one transaction: the packs by their slugs (a day of `createdAt` its creation, none: as it was), the rows
// of the packs written their files have not any more, the presets that left them, then their rows by their sounds with
// their previews (`previews`: by soundOf; a row of none keeps its own) and their presets. The ids of the packs by slug
export const write = (sql, { packs, assignments, leaving }, previews = new Map()) =>
  sql.begin(async (transaction) => {
    const ids = new Map();
    for (const pack of packs) {
      const columns = packColumns(pack);
      const createdAt = pack.createdAt ? new Date(pack.createdAt) : null;
      const [{ id }] = await transaction`
        INSERT INTO packs ${transaction({ ...columns, created_at: createdAt ?? new Date() })}
        ON CONFLICT (slug) DO UPDATE SET ${transaction(columns, Object.keys(columns))}
          ${createdAt ? transaction`, created_at = ${createdAt}` : transaction``}
        RETURNING id`;
      ids.set(pack.slug, id);
    }
    for (const [slug, packId] of ids) {
      const sounds = assignments.filter((row) => row.slug === slug).map(({ id, clip }) => `${id} ${clip}`);
      await transaction`
        DELETE FROM pack_items
        WHERE pack_id = ${packId} AND preset_id::text || ' ' || clip_id::text <> ALL(${sounds}::text[])`;
    }
    if (leaving.length > 0)
      await transaction`UPDATE presets SET pack_id = NULL WHERE id = ANY(${leaving.map(({ id }) => id)}::uuid[])`;
    for (const assignment of assignments) {
      const { id, slug, clip, position, title, role, section, loop, duration } = assignment;
      const preview = previews.get(soundOf(assignment));
      const columns = {
        position,
        title,
        role,
        section,
        loop,
        duration,
        ...(preview
          ? { preview_key: preview.key, preview_duration: preview.duration, preview_peaks: preview.peaks }
          : {}),
      };
      await transaction`
        INSERT INTO pack_items ${transaction({ pack_id: ids.get(slug), preset_id: id, clip_id: clip, ...columns })}
        ON CONFLICT (pack_id, preset_id, clip_id) DO UPDATE SET ${transaction(columns, Object.keys(columns))}`;
    }
    for (const [id, slug] of new Map(assignments.map(({ id, slug }) => [id, slug])))
      await transaction`UPDATE presets SET pack_id = ${ids.get(slug)} WHERE id = ${id}`;
    return ids;
  });

// the tags of what the CDN keeps of the packs written (netlify/utils/cdn-cache.ts): their list, each pack, each preset
// of them and each that left them (a preset answers the name of its pack). `ids`: the ids of the packs by slug
export const cacheTags = ({ assignments, leaving }, ids) => [
  'packs',
  ...[...ids.values()].map((id) => `pack-${id}`),
  ...[...new Set([...assignments, ...leaving].map(({ id }) => id))].map((id) => `preset-${id}`),
];

// --apply in its order (the test of the script gives its steps): the mp3s, the database, the purge, the build (the
// pages of the site read the API as it builds: last). A step that fails stops those after it (an mp3 no row names
// harms nothing; a purge that failed leaves the CDN its answers of before, a day at most). A database on this machine:
// no purge nor build (none of production). A dry run: none of them (null)
export const applyPacks = async (
  { apply, result, previews, local },
  { upload, write: writeRows, purge, build }
) => {
  if (!apply) return null;
  await upload([...previews.values()]);
  const ids = await writeRows(result, previews);
  if (local) return { ids, tags: [] };
  const tags = cacheTags(result, ids);
  await purge(tags);
  await build(`packs: ${[...ids.keys()].join(', ')}`);
  return { ids, tags };
};

// a database of this machine (DATABASE_URL), not of production
export const isLocalDatabase = (url) =>
  ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(url).hostname);

// what --apply needs of .env (a database of this machine: the bucket alone)
export const applyEnv = (local) => [
  ...['R2_ACCOUNT_ID', 'R2_PREVIEWS_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'],
  ...(local ? [] : ['NETLIFY_SITE_ID', 'NETLIFY_BUILD_HOOK']),
];

// the mp3s of the previews the bucket hasn't, each under its key, kept by the browser for good (another sound is
// another key)
const uploadPreviews = async (previews) => {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const { client, Bucket } = siteBucket('R2_PREVIEWS_BUCKET');
  const remote = await bucketEtags(client, Bucket);
  const puts = [...new Map(previews.map((preview) => [preview.key, preview])).values()].filter(
    ({ key }) => !remote.has(key)
  );
  for (const { key, mp3 } of puts)
    await client.send(
      new PutObjectCommand({
        Bucket,
        Key: key,
        Body: mp3,
        ContentType: 'audio/mpeg',
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
  console.log(`bucket ${Bucket}: ${puts.length} previews put`);
};

// the previews of a run, row by row, to hear them (their files in the cache) and see where each goes
export const listingOf = (assignments, previews) =>
  assignments.flatMap((assignment) => {
    const preview = previews.get(soundOf(assignment));
    if (!preview) return [];
    const { slug, position, name, id, clip } = assignment;
    const { key, file, duration, peaks, lufs, truePeak } = preview;
    return [
      {
        slug,
        position,
        name,
        id,
        clip,
        key,
        file: path.relative(CACHE_DIR, file),
        duration,
        peaks,
        lufs,
        truePeak,
      },
    ];
  });

const decibels = (value) => (value === null || value === undefined ? '–' : value.toFixed(1));

// the preview of every row of the plan, by its sound (the preset and the clip as the database has them); the lines of
// a run and whether one failed
const previewsOf = async (sql, assignments) => {
  const ids = [...new Set(assignments.map(({ id }) => id))];
  const clipIds = [...new Set(assignments.map(({ clip }) => clip))];
  const data = new Map(
    (await sql`SELECT id, data FROM presets WHERE id = ANY(${ids}::uuid[])`).map((row) => [row.id, row.data])
  );
  const clips = new Map(
    (await sql`SELECT id, data FROM clips WHERE id = ANY(${clipIds}::uuid[])`).map((row) => [
      row.id,
      row.data,
    ])
  );
  const renderer = await loadRenderer();
  const previews = new Map();
  let failed = false;
  for (const assignment of assignments) {
    const at = `${assignment.slug} #${assignment.position + 1} ${assignment.name}`;
    try {
      const preview = await makePreview(renderer, {
        ...assignment,
        data: data.get(assignment.id),
        clip: clips.get(assignment.clip),
      });
      previews.set(soundOf(assignment), preview);
      console.log(
        `  ${at}: ${preview.duration} s, ${decibels(preview.lufs)} LUFS, ${decibels(preview.truePeak)} dBTP` +
          `${preview.cached ? '' : ' (new)'}${preview.problems.length ? `: ${preview.problems.join(', ')}` : ''}`
      );
      failed ||= preview.problems.length > 0;
    } catch (error) {
      console.log(`  ${at}: ${error.message}`);
      failed = true;
    }
  }
  return { previews, failed };
};

const main = async () => {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const slugs = argv.filter((arg) => !arg.startsWith('--'));
  if (!argv.includes('--all') && slugs.length === 0)
    throw new Error('the slugs of tmp/packs to write, or --all');
  readEnv();
  const local = isLocalDatabase(process.env.DATABASE_URL ?? 'postgres://localhost');
  const missing = apply ? applyEnv(local).filter((name) => !process.env[name]) : [];
  if (missing.length) throw new Error(`${missing.join(', ')} of .env: --apply`);
  ffmpegVersion();
  const schema = await loadSchema();
  const packs = readPacks(schema, argv.includes('--all') ? undefined : slugs);
  await withPresetsDb(async (sql) => {
    const ids = packs.flatMap(({ pack }) => (pack ? pack.presets.map(({ id }) => id.toLowerCase()) : []));
    const slugsWritten = packs.map(({ slug }) => slug);
    const presets = await sql`
      SELECT p.id, p.name, p.hidden, p.private, p.factory, p.clip_id AS "clipId", pk.slug AS "packSlug"
      FROM presets p LEFT JOIN packs pk ON pk.id = p.pack_id
      WHERE p.id = ANY(${ids}::uuid[]) OR pk.slug = ANY(${slugsWritten}::text[])`;
    const known = (await sql`SELECT slug FROM packs WHERE slug = ANY(${slugsWritten}::text[])`).map(
      ({ slug }) => slug
    );
    const named = packs.flatMap(({ pack }) =>
      pack ? pack.presets.flatMap(({ clip }) => (clip ? [clip.toLowerCase()] : [])) : []
    );
    const clips = (await sql`SELECT id FROM clips WHERE id = ANY(${named}::uuid[])`).map(({ id }) => id);
    // the seconds of every clip a row plays (the clips the files name and those the presets open with), whether it is
    // private
    const played = [...named, ...presets.flatMap(({ clipId }) => (clipId ? [clipId] : []))];
    const lengths = await sql`
      SELECT id, (data->>'length')::float AS length, (data->>'bpm')::float AS bpm, private
      FROM clips WHERE id = ANY(${played}::uuid[])`;
    const seconds = Object.fromEntries(
      lengths.map(({ id, length, bpm }) => [id, (length / schema.CLIP_PPQ) * (60 / bpm)])
    );
    const privateClips = lengths.flatMap(({ id, private: isPrivate }) => (isPrivate ? [id] : []));
    const result = plan(packs, presets, { known, clips, seconds, privateClips });
    result.lines.forEach((line) => console.log(line));
    if (result.blocked) {
      process.exitCode = 1;
      return;
    }
    // (the core the previews are rendered by: the one of the tree)
    execFileSync(process.execPath, [path.join(root, 'scripts', 'wasm.mjs'), '--only=prod'], {
      stdio: 'inherit',
    });
    const { previews, failed } = await previewsOf(sql, result.assignments);
    if (failed) {
      process.exitCode = 1;
      return;
    }
    writeFileSync(
      path.join(CACHE_DIR, 'listing.json'),
      `${JSON.stringify(listingOf(result.assignments, previews), null, 1)}\n`
    );
    const applied = await applyPacks(
      { apply, result, previews, local },
      {
        upload: uploadPreviews,
        write: (rows, previewsOfRows) => write(sql, rows, previewsOfRows),
        purge: purgeTags,
        build: triggerBuild,
      }
    );
    if (!applied) {
      console.log(
        `a dry run (the previews in ${path.relative(root, CACHE_DIR)}, listing.json names them): --apply writes them`
      );
      return;
    }
    const { ids: written, tags } = applied;
    console.log(
      `${written.size} packs written` +
        (local
          ? ' (a database of this machine: no purge, no build)'
          : `, ${tags.length} tags purged, the site builds`)
    );
  });
};

if (isMain(import.meta)) await main();
