// The library into the bucket of the tables (R2_BUCKET and the R2_* of .env; netlify/functions/get-wavetables-list
// lists it, its folders the categories): the tables of tmp/wavetables (add.mjs) the bucket hasn't or has other bytes
// of (their md5 against the ETag) and order.json of the manifest (the order of the synth). The manifest is the
// library: a file here it doesn't name stops the run, a table of it that is neither here nor in the bucket too;
// with --delete a key of the bucket it doesn't name is removed. A dry run unless --apply: it writes to the bucket
// the site plays from.
//   node scripts/wavetables/upload.mjs [--from=tmp/wavetables] [--delete] [--apply]
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { siteBucket } from '../bench-common.mjs';
import { startedAs } from '../presets/rehash.mjs';
import { manifestErrors, ORDER_FILE, readManifest, ROOT, TABLES_DIR, tableOrder } from './manifest.mjs';

const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');

// what a run does (pure: the test of the script). `order`: the keys of the manifest; `local`: key → the md5 of its
// file here; `remote`: key → its ETag in the bucket; `orderMd5`: of the order.json to put
export const uploadPlan = ({ order, local, remote, orderMd5, remove = false }) => {
  const named = new Set(order);
  const strangers = [...local.keys()].filter((key) => !named.has(key));
  const missing = order.filter((key) => !local.has(key) && !remote.has(key));
  const puts = [
    ...order.filter((key) => local.has(key) && remote.get(key) !== local.get(key)),
    ...(remote.get(ORDER_FILE) === orderMd5 ? [] : [ORDER_FILE]),
  ];
  const gone = [...remote.keys()].filter(
    (key) => !named.has(key) && key !== ORDER_FILE && !key.endsWith('/')
  );
  return { puts, deletes: remove ? gone : [], gone, strangers, missing };
};

const main = async () => {
  const require = createRequire(import.meta.url);
  const { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand } = require('@aws-sdk/client-s3');
  const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const [key, value] = arg.replace(/^--/, '').split('=');
      return [key, value ?? true];
    })
  );
  const from = typeof args.from === 'string' ? resolve(ROOT, args.from) : TABLES_DIR;

  const manifest = readManifest();
  const errors = manifestErrors(manifest);
  if (errors.length) throw new Error(errors.join('\n'));
  const order = tableOrder(manifest);
  const orderJson = JSON.stringify(order, null, 1) + '\n';

  // the tables here: their key and their file
  const files = new Map();
  const walk = (dir) =>
    readdirSync(dir).forEach((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.wav')) files.set(relative(from, path).split('\\').join('/'), path);
    });
  if (existsSync(from)) walk(from);
  const local = new Map([...files].map(([key, path]) => [key, md5(readFileSync(path))]));

  // the bucket: its keys and their ETags (the md5 of a file put whole)
  const { client, Bucket } = siteBucket();
  const remote = new Map();
  let token;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket, ContinuationToken: token }));
    (page.Contents ?? []).forEach(({ Key, ETag }) => remote.set(Key, ETag?.replace(/"/g, '')));
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);

  const { puts, deletes, gone, strangers, missing } = uploadPlan({
    order,
    local,
    remote,
    orderMd5: md5(orderJson),
    remove: args.delete === true,
  });
  strangers.forEach((key) => console.log(`not in the manifest: ${key}`));
  missing.forEach((key) => console.log(`neither here nor in the bucket: ${key}`));
  puts.forEach((key) => console.log(`${remote.has(key) ? 'update' : 'put'} ${key}`));
  deletes.forEach((key) => console.log(`delete ${key}`));
  if (args.delete !== true && gone.length)
    console.log(`${gone.length} keys of the bucket the manifest hasn't (--delete removes them)`);
  console.log(
    `bucket ${Bucket}: ${order.length} tables in the manifest, ${local.size} here, ${remote.size} keys there: ${puts.length} to put, ${deletes.length} to delete`
  );
  if (strangers.length || missing.length) {
    process.exitCode = 1;
    return;
  }
  if (args.apply !== true) {
    console.log('a dry run: --apply writes them');
    return;
  }
  for (const key of puts)
    await client.send(
      new PutObjectCommand({
        Bucket,
        Key: key,
        Body: key === ORDER_FILE ? orderJson : readFileSync(files.get(key)),
        ContentType: key === ORDER_FILE ? 'application/json' : 'audio/wav',
      })
    );
  for (let i = 0; i < deletes.length; i += 1000)
    await client.send(
      new DeleteObjectsCommand({
        Bucket,
        Delete: { Objects: deletes.slice(i, i + 1000).map((Key) => ({ Key })) },
      })
    );
  // the CDN keeps the list of the function a day (netlify/utils/index.ts)
  console.log('done: the synth lists them after a deploy or within a day');
};

if (startedAs(import.meta.url, process.argv[1])) await main();
