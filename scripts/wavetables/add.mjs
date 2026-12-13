// A new table of the library: the file (mono 32-bit float WAV, frames of 2048 samples, 256 at most, a `clm ` chunk
// for a morph mark) checked, its name against the rules (README.md) and the names of the library, normalized (its
// peak at 0 dBFS, one gain for the table; `--as-is`: its level kept) and written with its tags to tmp/wavetables/<label>/<name>.wav and named in assets/wavetables/manifest.json; then upload.mjs.
// `--taken=<folder>`: the .wav files of others whose names (by their letters) a table never takes.
//   node scripts/wavetables/add.mjs <file.wav> --category=<slug> --name="<Name>" [--taken=<folder>] [--as-is]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { manifestErrors, readManifest, TABLES_DIR, tableKey, writeManifest } from './manifest.mjs';
import { gainDb, normalized, tableFrames, tablePeak, tagged } from './tags.mjs';

const [file, ...rest] = process.argv.slice(2);
const args = Object.fromEntries(
  rest.map((arg) => {
    const [key, ...value] = arg.replace(/^--/, '').split('=');
    return [key, value.join('=') || true];
  })
);
if (!file || typeof args.category !== 'string' || typeof args.name !== 'string')
  throw new Error('node scripts/wavetables/add.mjs <file.wav> --category=<slug> --name="<Name>"');

const manifest = readManifest();
const category = manifest.categories.find(({ slug }) => slug === args.category);
if (!category)
  throw new Error(`no category ${args.category}: ${manifest.categories.map(({ slug }) => slug).join(', ')}`);

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(join(dir, entry.name))
      : entry.name.endsWith('.wav')
        ? [basename(entry.name, '.wav')]
        : []
  );
const taken = typeof args.taken === 'string' ? walk(args.taken) : [];

category.tables.push(args.name);
const errors = manifestErrors(manifest, taken);
if (errors.length) throw new Error(errors.join('\n'));

const wav = readFileSync(file);
const frames = tableFrames(wav);
const key = tableKey(category, args.name);
const to = join(TABLES_DIR, key);
if (existsSync(to)) throw new Error(`${key} is there already`);
mkdirSync(dirname(to), { recursive: true });
const asIs = args['as-is'] === true;
writeFileSync(to, tagged(asIs ? wav : normalized(wav), { name: args.name }));
writeManifest(manifest);
console.log(
  `${key}: ${frames} frames, ${asIs ? 'as it is' : gainDb(tablePeak(wav))}; node scripts/wavetables/upload.mjs`
);
