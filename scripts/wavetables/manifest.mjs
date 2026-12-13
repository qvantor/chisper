// assets/wavetables/manifest.json: the library of the wavetables, its categories in their order and the tables of
// each by name. A category is a folder of the bucket, a table the file `<label>/<name>.wav` there: the key a preset
// keeps (`osc1.p`), so a renamed table or label is a migration of the presets (scripts/presets/retable.mjs). A slug
// never changes and the list only grows: a new category goes last.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MANIFEST = join(ROOT, 'assets/wavetables/manifest.json');
// the tables as the bucket holds them, tagged (add.mjs writes them, upload.mjs puts them)
export const TABLES_DIR = join(ROOT, 'tmp/wavetables');
// the order of the tables in the synth, in the bucket with them (netlify/utils/bucket-tree.ts reads it)
export const ORDER_FILE = 'order.json';

// the tables never normalized (normalize.mjs): Basic Shapes plays in most presets, bit for bit as it always did
export const AS_IS = ['Basic/Basic Shapes.wav'];

export const readManifest = () => JSON.parse(readFileSync(MANIFEST, 'utf8'));

// by code unit, as the bucket lists its keys
const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const tableKey = (category, name) => `${category.label}/${name}.wav`;

// the keys of the tables in the order of the synth: the categories as the manifest has them, the tables of each by
// key
export const tableOrder = (manifest) =>
  manifest.categories.flatMap((category) =>
    category.tables.map((name) => tableKey(category, name)).sort(byKey)
  );

// the tables of a category in the order of their keys
export const writeManifest = (manifest) =>
  writeFileSync(
    MANIFEST,
    JSON.stringify(
      {
        ...manifest,
        categories: manifest.categories.map((category) => ({
          ...category,
          tables: [...category.tables].sort((a, b) => byKey(tableKey(category, a), tableKey(category, b))),
        })),
      },
      null,
      2
    ) + '\n'
  );

// a name: Title Case of letters, digits, spaces, ' and -, 28 characters at most
const NAME = /^[A-Z0-9][A-Za-z0-9' -]*[A-Za-z0-9]$/;
export const NAME_MAX = 28;
// words a name never has: makers, models, products
const BANNED =
  /\b(Serum|Moog|Juno|Jupiter|JP ?800|Korg|Prophet|SH ?101|ARP|MS ?20|303|808|909|Rhodes|Wurli|Fairlight|Sylenth|Gibson|Roland|Yamaha|Nord|Massive|Vital|Xfer|FM8|Megatron|Roboto|Chisper)\b/i;
const SLUG = /^[a-z][a-z0-9-]*$/;
// a name by its letters alone (digits and [tags] left out): what it is compared by with the names of others
export const letters = (name) =>
  name
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[^a-z]/g, '');

// what is wrong with one name (none: an empty list)
export const nameErrors = (name) => [
  ...(NAME.test(name) && name.length <= NAME_MAX
    ? []
    : [
        `${name}: a name of letters, digits, spaces, ' and -, ${NAME_MAX} at most, a capital or a digit first`,
      ]),
  ...(BANNED.test(name) ? [`${name}: a name of a maker or a product`] : []),
];

// what is wrong with a manifest (none: an empty list): a slug or a label twice, a name against the rules or twice in
// the whole library (in any case), a name of the same letters as one of `taken` (the names of the tables of others:
// add.mjs --taken=<folder>)
export const manifestErrors = (manifest, taken = []) => {
  const errors = [];
  const slugs = new Set();
  const labels = new Set();
  const names = new Map();
  const others = new Map(taken.map((name) => [letters(name), name]));
  for (const category of manifest.categories) {
    if (!SLUG.test(category.slug ?? ''))
      errors.push(`${category.slug}: a slug of lower case letters, digits and -`);
    if (slugs.has(category.slug)) errors.push(`${category.slug}: a slug twice`);
    slugs.add(category.slug);
    if (!category.label || category.label.includes('/')) errors.push(`${category.slug}: a label, no /`);
    if (labels.has(category.label?.toLowerCase())) errors.push(`${category.label}: a label twice`);
    labels.add(category.label?.toLowerCase());
    for (const name of category.tables ?? []) {
      errors.push(...nameErrors(name));
      const lower = name.toLowerCase();
      if (names.has(lower)) errors.push(`${name}: twice (${names.get(lower)}, ${category.label})`);
      names.set(lower, category.label);
      const other = others.get(letters(name));
      if (other !== undefined) errors.push(`${name}: the name of ${other}`);
    }
  }
  return errors;
};
