// The packs of presets (db/migrations/009_packs.sql) as the files of tmp/packs say them (<slug>.json beside the covers,
// not in git; checked by `packFileSchema` of libs/preset-schema): a pack made or changed by its slug, its rows (a preset and the clip it
// plays) given their place, title, role, section, loop mark and duration, a row it had and the file hasn't any more out
// of it (a preset of none of its rows out of the pack). A preset of a pack is a visible preset of the synth (factory)
// of the name the file says (a file of another preset stops the run), of one pack: a preset of another pack stops the
// run unless that pack is written too. A row plays the clip the file names (one of the database) or the one its preset
// opens with, as long as its sound at least (PLAY ALL goes on to the next at the end of the clip: a shorter one
// would cut its tail); a row of a sound kept keeps its preview. Written in one transaction; a dry run unless `--apply`
// (DATABASE_URL of .env or of the environment); then `netlify api purgeCache` (the presets of a pack answer its name, a
// pack is kept a day by the CDN).
//   node scripts/packs/pack.mjs <slug>… | --all [--apply]
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from '../bench-common.mjs';
import { loadApp } from '../bench-perf/util.mjs';
import { withPresetsDb } from '../presets/db.mjs';
import { isMain } from '../site/main.mjs';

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
// database of their presets and of the presets of their packs now ({id, name, hidden, factory, clipId, packSlug});
// `known`: the slugs of the packs of the database; `clips`: the clips the files name that the database has; `seconds`:
// the seconds of the clips the rows play, by their ids (one missing: not checked)
export const plan = (packs, presets, { known = [], clips = [], seconds = {} } = {}) => {
  const lines = [];
  const problems = [];
  const rows = new Map(presets.map((row) => [row.id.toLowerCase(), row]));
  const clipsKnown = new Set(clips.map((id) => id.toLowerCase()));
  const secondsOf = new Map(Object.entries(seconds).map(([id, s]) => [id.toLowerCase(), s]));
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
      if (!row.factory) problems.push(`${at}: not a preset of the synth (factory)`);
      const clip = preset.clip?.toLowerCase() ?? row.clipId?.toLowerCase() ?? null;
      if (!clip) problems.push(`${at}: no clip`);
      else if (preset.clip && !clipsKnown.has(clip)) problems.push(`${at}: no clip ${clip}`);
      else if (sounds.has(`${id} ${clip}`)) problems.push(`${at}: its clip ${clip} in another row`);
      const clipSeconds = clip ? secondsOf.get(clip) : undefined;
      if (
        preset.duration !== undefined &&
        clipSeconds !== undefined &&
        preset.duration > clipSeconds + LONGER
      )
        problems.push(`${at}: its clip ${clip} plays ${clipSeconds} s, its sound ${preset.duration} s`);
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
  cover_color: 'color' in pack.cover ? pack.cover.color : null,
  cover_lines: 'lines' in pack.cover ? pack.cover.lines : null,
  cover_image: 'image' in pack.cover ? pack.cover.image : null,
  featured: pack.featured,
});

// the plan in one transaction: the packs by their slugs (a day of `createdAt` its creation, none: as it was), the rows
// of the packs written their files have not any more, the presets that left them, then their rows by their sounds (a
// sound kept keeps its preview) and their presets
const write = (sql, { packs, assignments, leaving }) =>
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
    for (const { id, slug, clip, position, title, role, section, loop, duration } of assignments) {
      const columns = { position, title, role, section, loop, duration };
      await transaction`
        INSERT INTO pack_items ${transaction({ pack_id: ids.get(slug), preset_id: id, clip_id: clip, ...columns })}
        ON CONFLICT (pack_id, preset_id, clip_id) DO UPDATE SET ${transaction(columns, Object.keys(columns))}`;
    }
    for (const [id, slug] of new Map(assignments.map(({ id, slug }) => [id, slug])))
      await transaction`UPDATE presets SET pack_id = ${ids.get(slug)} WHERE id = ${id}`;
    return ids;
  });

const main = async () => {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const slugs = argv.filter((arg) => !arg.startsWith('--'));
  if (!argv.includes('--all') && slugs.length === 0)
    throw new Error('the slugs of tmp/packs to write, or --all');
  const schema = await loadSchema();
  const packs = readPacks(schema, argv.includes('--all') ? undefined : slugs);
  await withPresetsDb(async (sql) => {
    const ids = packs.flatMap(({ pack }) => (pack ? pack.presets.map(({ id }) => id.toLowerCase()) : []));
    const slugsWritten = packs.map(({ slug }) => slug);
    const presets = await sql`
      SELECT p.id, p.name, p.hidden, p.factory, p.clip_id AS "clipId", pk.slug AS "packSlug"
      FROM presets p LEFT JOIN packs pk ON pk.id = p.pack_id
      WHERE p.id = ANY(${ids}::uuid[]) OR pk.slug = ANY(${slugsWritten}::text[])`;
    const known = (await sql`SELECT slug FROM packs WHERE slug = ANY(${slugsWritten}::text[])`).map(
      ({ slug }) => slug
    );
    const named = packs.flatMap(({ pack }) =>
      pack ? pack.presets.flatMap(({ clip }) => (clip ? [clip.toLowerCase()] : [])) : []
    );
    const clips = (await sql`SELECT id FROM clips WHERE id = ANY(${named}::uuid[])`).map(({ id }) => id);
    // the seconds of every clip a row plays: the clips the files name and those the presets open with
    const played = [...named, ...presets.flatMap(({ clipId }) => (clipId ? [clipId] : []))];
    const lengths = await sql`
      SELECT id, (data->>'length')::float AS length, (data->>'bpm')::float AS bpm
      FROM clips WHERE id = ANY(${played}::uuid[])`;
    const seconds = Object.fromEntries(
      lengths.map(({ id, length, bpm }) => [id, (length / schema.CLIP_PPQ) * (60 / bpm)])
    );
    const result = plan(packs, presets, { known, clips, seconds });
    result.lines.forEach((line) => console.log(line));
    if (result.blocked) {
      process.exitCode = 1;
      return;
    }
    if (!apply) {
      console.log('a dry run: --apply writes them');
      return;
    }
    const written = await write(sql, result);
    console.log(`${written.size} packs written: netlify api purgeCache`);
  });
};

if (isMain(import.meta)) await main();
