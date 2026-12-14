// The cover of a pack (a picture: `cover.image` of its file in tmp/packs; of sound effects always, of loops instead of
// one drawn) into tmp/packs/<slug>.webp, 600×600 (the synth shows it in a square of 250 px and less, twice as sharp; a picture of another shape is cut by
// the square there: make it square); upload.mjs puts it into the bucket. With cwebp (`brew install webp`). The covers
// of the sfx packs of qvantor.itch.io are their itch covers recomposed into a square, without the facts of the download.
//   node scripts/packs/cover.mjs <picture> <slug>
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { root } from '../bench-common.mjs';
import { isMain } from '../site/main.mjs';
import { PACKS_DIR } from './pack.mjs';

export const COVER_SIZE = [600, 600];

// the arguments of cwebp for a picture of a cover
export const cwebpArgs = (picture, out) => [
  '-quiet',
  '-q',
  '82',
  '-resize',
  String(COVER_SIZE[0]),
  String(COVER_SIZE[1]),
  picture,
  '-o',
  out,
];

const main = () => {
  const [picture, slug] = process.argv.slice(2);
  if (!picture || !slug) throw new Error('node scripts/packs/cover.mjs <picture> <slug>');
  mkdirSync(PACKS_DIR, { recursive: true });
  const out = path.join(PACKS_DIR, `${slug}.webp`);
  execFileSync('cwebp', cwebpArgs(picture, out), { stdio: 'inherit' });
  console.log(path.relative(root, out));
};

if (isMain(import.meta)) main();
