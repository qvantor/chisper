// The presets of the database moved onto another library of tables: the key of the table of each oscillator
// (`osc1.p`, `osc2.p`: its last element) through a map of the keys of before to those of now, its path the folder
// of the new key and the key (`['Basic', 'Basic/Basic Shapes.wav']`), then brought to the schema as rehash.mjs does
// (the path is in the data: the hash of every preset moved changes). A dry run unless `--apply` (DATABASE_URL of
// .env or of the environment). The map is a JSON file `{ "<old key>": "<new key>" }` given by its path, never a
// file of the repository. A table of ours (its file `Chisper …`) the map hasn't stays as it is, its presets listed;
// any other key that is neither in the map nor a key of now (one the map moves to, a table of the library:
// assets/wavetables/manifest.json) stops the run; so do presets that become one sound (two keys of before that are
// one table now, where the hash is unique: among the public presets, among those of an account; one of them has to
// go first) and a preset the schema rejects whose table the map moves (it is left as it is: on a table of before,
// which the bucket hasn't).
//   node scripts/presets/retable.mjs --map=<file> [--apply]
import { readFileSync } from 'node:fs';
import { loadApp } from '../bench-perf/util.mjs';
import { withPresetsDb, writeChanges } from './db.mjs';
import { readManifest, tableOrder } from '../wavetables/manifest.mjs';
import { startedAs } from './rehash.mjs';

const OSCILLATORS = ['osc1', 'osc2'];
const OWN = /^Chisper /;
const fileOf = (key) => key.split('/').at(-1);

// the rows with their tables moved by `map` (`ids`: whose), the tables of ours left ([id, key]) and the keys no one
// knows: neither of the map nor of `library`, the keys of the tables of now
export const moved = (rows, map, library = []) => {
  const now = new Set([...Object.values(map), ...library]);
  const own = [];
  const unknown = new Set();
  const ids = new Set();
  let count = 0;
  const out = rows.map((row) => {
    let data = row.data;
    for (const osc of OSCILLATORS) {
      const path = data?.[osc]?.p;
      if (!Array.isArray(path) || path.length === 0) continue;
      const key = String(path.at(-1));
      const to = Object.hasOwn(map, key) ? map[key] : undefined;
      if (to !== undefined) {
        data = { ...data, [osc]: { ...data[osc], p: [to.split('/')[0], to] } };
        count++;
        ids.add(row.id);
      } else if (OWN.test(fileOf(key))) own.push([row.id, key]);
      else if (!now.has(key)) unknown.add(key);
    }
    return data === row.data ? row : { ...row, data };
  });
  return { rows: out, own, unknown: [...unknown].sort(), count, ids };
};

// the changes of `rows` as a report and the rows to write (pure: the test of the script)
export const plan = (rows, map, rehashPresets, library = []) => {
  const { rows: next, own, unknown, count, ids } = moved(rows, map, library);
  const { changes, invalid, collisions } = rehashPresets(next);
  // rejected, so never written: its table would stay one of before
  const stuck = invalid.filter(({ id }) => ids.has(id));
  const lines = [
    `${rows.length} presets, ${count} tables moved, ${changes.length} to rewrite, ${invalid.length} the schema rejects`,
    ...invalid.map(({ id, error }) => `  rejected ${id}: ${error.split('\n')[0]}`),
    ...stuck.map(({ id }) => `  rejected, its table of before stays: ${id}`),
    ...own.map(([id, key]) => `  a table of ours, left: ${id} ${key}`),
    ...unknown.map((key) => `  not in the map: ${key}`),
    ...collisions.map((ids) => `  the same sound: ${ids.join(', ')}`),
  ];
  return {
    changes,
    lines,
    unknown: unknown.length > 0,
    collided: collisions.length > 0,
    stuck: stuck.length > 0,
  };
};

const main = async () => {
  const apply = process.argv.includes('--apply');
  const file = process.argv.find((arg) => arg.startsWith('--map='))?.slice('--map='.length);
  if (!file) throw new Error('--map=<file>: the keys of before to those of now');
  const map = JSON.parse(readFileSync(file, 'utf8'));
  const { rehashPresets } = await loadApp({
    contents: `export { rehashPresets } from './netlify/utils/rehash';`,
    name: 'retable',
  });
  await withPresetsDb(async (sql) => {
    const rows =
      await sql`SELECT id, hash, data, private, owner_id AS "ownerId" FROM presets ORDER BY created_at, id`;
    const { changes, lines, unknown, collided, stuck } = plan(
      rows,
      map,
      rehashPresets,
      tableOrder(readManifest())
    );
    lines.forEach((line) => console.log(line));
    if (unknown) console.log('keys the map has not: add them to it or change their presets first');
    if (collided) console.log('presets of one sound: remove or change all but one of each group first');
    if (stuck) console.log('presets the schema rejects keep a table of before: fix or remove them first');
    if (unknown || collided || stuck) {
      process.exitCode = 1;
      return;
    }
    if (!apply) {
      console.log('a dry run: --apply writes them');
      return;
    }
    await writeChanges(
      sql,
      changes,
      (transaction, { id, hash, data }) =>
        transaction`UPDATE presets SET data = ${transaction.json(data)}, hash = ${hash} WHERE id = ${id}`
    );
  });
};

if (startedAs(import.meta.url, process.argv[1])) await main();
