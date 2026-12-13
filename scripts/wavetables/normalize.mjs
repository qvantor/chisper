// The tables of a folder (tmp/wavetables, as add.mjs writes them and upload.mjs puts them) normalized in place: the
// peak of each at 0 dBFS, one gain for the whole table (`normalized` of tags.mjs), its other chunks as they are. The
// With --each every frame at −0.1 dB by a gain of its own (`normalizedEach`: Normalize each of the editor). The
// tables of AS_IS (manifest.mjs) keep their level; a file the manifest doesn't name stops the run. A dry run unless
// --apply. A new level of a table is a new level of every preset that plays it.
//   node scripts/wavetables/normalize.mjs [--from=tmp/wavetables] [--each] [--apply]
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { startedAs } from '../presets/rehash.mjs';
import { AS_IS, readManifest, ROOT, TABLES_DIR, tableOrder } from './manifest.mjs';
import { framePeaks, gainDb, normalized, normalizedEach, tableFrames, tablePeak } from './tags.mjs';

// what a run does (pure: the test of the script). `order`: the keys of the manifest; `off`: key → whether its file
// here is not at its level yet
export const normalizePlan = ({ order, off, asIs = AS_IS }) => {
  const named = new Set(order);
  const kept = new Set(asIs);
  const keys = [...off.keys()];
  return {
    strangers: keys.filter((key) => !named.has(key)),
    skipped: keys.filter((key) => kept.has(key)),
    done: keys.filter((key) => !kept.has(key) && !off.get(key)),
    changes: keys.filter((key) => !kept.has(key) && off.get(key)),
  };
};

const main = () => {
  const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const [key, value] = arg.replace(/^--/, '').split('=');
      return [key, value ?? true];
    })
  );
  const from = typeof args.from === 'string' ? resolve(ROOT, args.from) : TABLES_DIR;

  const files = new Map();
  const walk = (dir) =>
    readdirSync(dir).forEach((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.wav')) files.set(relative(from, path).split('\\').join('/'), path);
    });
  if (existsSync(from)) walk(from);

  const each = args.each === true;
  const level = each ? normalizedEach : normalized;
  // what a table is off its level: the gain of the table, or of its frames from the least to the most
  const told = new Map();
  const off = new Map(
    [...files].map(([key, path]) => {
      const wav = readFileSync(path);
      tableFrames(wav);
      const peaks = each ? framePeaks(wav).filter((peak) => peak > 1e-9) : [tablePeak(wav)];
      told.set(key, each ? `${gainDb(Math.max(...peaks))}..${gainDb(Math.min(...peaks))}` : gainDb(peaks[0]));
      return [key, level(wav) !== wav];
    })
  );
  const { strangers, skipped, done, changes } = normalizePlan({ order: tableOrder(readManifest()), off });
  strangers.forEach((key) => console.log(`not in the manifest: ${key}`));
  skipped.forEach((key) => console.log(`as it is: ${key}`));
  changes.forEach((key) => console.log(`${told.get(key).padStart(each ? 20 : 9)} ${key}`));
  console.log(
    `${files.size} tables: ${changes.length} to normalize, ${done.length} at their level already, ${skipped.length} kept`
  );
  if (strangers.length) {
    process.exitCode = 1;
    return;
  }
  if (args.apply !== true) {
    console.log('a dry run: --apply writes them');
    return;
  }
  for (const key of changes) writeFileSync(files.get(key), level(readFileSync(files.get(key))));
  console.log('done: node scripts/wavetables/upload.mjs');
};

if (startedAs(import.meta.url, process.argv[1])) main();
