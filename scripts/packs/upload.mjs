// The covers of the packs (tmp/packs/<image>, cover.mjs) into the bucket of the covers (R2_PACKS_BUCKET and the R2_* of
// .env; the synth shows them from there, PACKS_ORIGIN): a cover a file of tmp/packs names that the bucket hasn't or
// has other bytes of (its md5 against the ETag) is put, its key its name. A cover named that is neither here nor in the
// bucket stops the run, so does a picture here no file names. A dry run unless --apply: it writes to the bucket the
// site shows them from.
//   node scripts/packs/upload.mjs [--apply]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { bucketEtags, md5, siteBucket } from '../bench-common.mjs';
import { isMain } from '../site/main.mjs';
import { loadSchema, PACKS_DIR, readPacks } from './pack.mjs';

const CONTENT_TYPES = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg' };

// the pictures among the files of the folder (the files of the packs are beside them)
export const coverFiles = (names) =>
  names.filter((name) => !name.startsWith('.') && Object.hasOwn(CONTENT_TYPES, name.split('.').at(-1)));

// what a run puts (pure: the test of the script). `named`: the pictures the files name; `local`: picture → the md5 of
// its file here; `remote`: key → its ETag in the bucket
export const coverPlan = ({ named, local, remote }) => {
  const names = new Set(named);
  return {
    puts: named.filter((name) => local.has(name) && remote.get(name) !== local.get(name)),
    missing: named.filter((name) => !local.has(name) && !remote.has(name)),
    strangers: [...local.keys()].filter((name) => !names.has(name)),
  };
};

const main = async () => {
  const require = createRequire(import.meta.url);
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const apply = process.argv.includes('--apply');

  const packs = readPacks(await loadSchema('pack-upload'));
  const broken = packs.filter(({ errors }) => errors);
  if (broken.length)
    throw new Error(broken.map(({ slug, errors }) => `${slug}: ${errors.join(', ')}`).join('\n'));
  const named = packs.flatMap(({ pack }) => ('image' in pack.cover ? [pack.cover.image] : []));
  const files = existsSync(PACKS_DIR) ? coverFiles(readdirSync(PACKS_DIR)) : [];
  const local = new Map(files.map((name) => [name, md5(readFileSync(path.join(PACKS_DIR, name)))]));

  const { client, Bucket } = siteBucket('R2_PACKS_BUCKET');
  const remote = await bucketEtags(client, Bucket);

  const { puts, missing, strangers } = coverPlan({ named, local, remote });
  strangers.forEach((name) => console.log(`no pack names it: ${name}`));
  missing.forEach((name) => console.log(`neither here nor in the bucket: ${name} (cover.mjs)`));
  puts.forEach((name) => console.log(`${remote.has(name) ? 'update' : 'put'} ${name}`));
  console.log(`bucket ${Bucket}: ${named.length} covers named, ${local.size} here: ${puts.length} to put`);
  if (strangers.length || missing.length) {
    process.exitCode = 1;
    return;
  }
  if (!apply) {
    console.log('a dry run: --apply writes them');
    return;
  }
  for (const name of puts)
    await client.send(
      new PutObjectCommand({
        Bucket,
        Key: name,
        Body: readFileSync(path.join(PACKS_DIR, name)),
        ContentType: CONTENT_TYPES[name.split('.').at(-1)],
        // the browser keeps a cover a day
        CacheControl: 'public, max-age=86400',
      })
    );
  console.log('done');
};

if (isMain(import.meta)) await main();
