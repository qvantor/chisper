import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { LISTING_ENV } from './src/packs/dry-run.ts';

// `astro dev` as the site on Netlify: the files of the buckets through /files/* (the rewrites of netlify.toml: a
// redirect to the bucket here), the previews of the last dry run of scripts/packs/pack.mjs from its folder (a key of
// its listing: one not in the bucket yet plays too), and the pages of the packs with them (LISTING_ENV of
// src/packs/dry-run.ts). Never in a build.

const PREVIEWS = path.join(import.meta.dirname, '../../tmp/packs/previews');
const LISTING = path.join(PREVIEWS, 'listing.json');
const BUCKETS = {
  '/files/packs/': 'https://packs.chisper.qvantor.org/',
  '/files/previews/': 'https://previews.chisper.qvantor.org/',
};

// the file of a preview of the dry run by its key (none: not of the dry run)
const previewFile = (key) => {
  if (!existsSync(LISTING)) return null;
  const row = JSON.parse(readFileSync(LISTING, 'utf8')).find((row) => row.key === key);
  const file = row && path.join(PREVIEWS, row.file);
  return file && existsSync(file) ? file : null;
};

// a file as a server of audio gives it: whole, or the part of a Range (a seek of the player)
const send = (req, res, file) => {
  const size = statSync(file).size;
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Accept-Ranges', 'bytes');
  if (!range || (range[1] === '' && range[2] === '')) {
    res.setHeader('Content-Length', size);
    createReadStream(file).pipe(res);
    return;
  }
  const start = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
  const end = range[1] === '' || range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
  if (start > end) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    res.end();
    return;
  }
  res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  createReadStream(file, { start, end }).pipe(res);
};

export const devFiles = () => ({
  name: 'chisper-dev-files',
  apply: 'serve',
  configureServer(server) {
    process.env[LISTING_ENV] = LISTING;
    server.middlewares.use((req, res, next) => {
      const url = (req.url ?? '').split('?')[0];
      const prefix = Object.keys(BUCKETS).find((folder) => url.startsWith(folder));
      if (!prefix) return next();
      const key = url.slice(prefix.length);
      const file = prefix === '/files/previews/' ? previewFile(decodeURIComponent(key)) : null;
      if (file) return send(req, res, file);
      res.writeHead(302, { Location: `${BUCKETS[prefix]}${key}` });
      res.end();
    });
  },
});
