// The covers of the articles of Sound design (apps/site/src/content/sounds/covers/<id>.webp, 1600×900, its frontmatter
// names it): each drawn from the sounds the article opens (its presets, src/content/sounds/articles.ts), their
// previews as the pages of the packs play them (the packs of the API of the site, the mp3 of the bucket of the
// previews, kept in tmp/article-covers), by a design of cover-designs.mjs. An article that has none here has no
// cover. Run it when an article gets a cover or its presets change (needs the network and ffmpeg, as peaks.mjs):
//   npx -y -p playwright@1.50.1 node scripts/site/article-covers.mjs [--only=<id>]
import fs from 'node:fs';
import path from 'node:path';
import { loadPlaywright, parseArgs, root } from '../bench-common.mjs';
import { drawCover } from './cover-designs.mjs';
import { RATE, decode, extent, harmonics, peaks, spectrogram } from './sound-analysis.mjs';

const { SOUND_ARTICLES } = await import('../../apps/site/src/content/sounds/articles.ts');
const { SITE } = await import('../../apps/site/src/i18n/locales.ts');

// the bucket of the previews (PREVIEWS_ORIGIN of apps/site/src/packs/view.ts, which Node can't import: its schema)
const PREVIEWS_ORIGIN = 'https://previews.chisper.qvantor.org';
const OUT = path.join(root, 'apps/site/src/content/sounds/covers');
const CACHE = path.join(root, 'tmp/article-covers');
const WIDTH = 1600;
const HEIGHT = 900;

// what each cover reads of the sounds of its article (by their names), in their order there
const COVERS = {
  // the pitch and the harmonics of each sweep across the whole width: of each the seconds that move (of the charge-up
  // its rise before the key lets go, not the low hum of its first 0.1 s), the steady beam faint under them; the rapid
  // fire is left out (its shots fall 30 semitones in 60 ms: faster than a window reads a pitch)
  'how-to-make-a-laser-sound': {
    design: 'beams',
    low: 140,
    high: 8000,
    sounds: {
      'Laser Zing Shot': { seconds: 0.42 },
      'Blaster Shot': { seconds: 0.26 },
      'Weapon Charge Up': { skip: 0.1, seconds: 1.48 },
      'Laser Beam Continuous': { seconds: 0.5, gain: 0.4 },
    },
  },
  // all eight, each its spectrum in big pixels
  'how-to-make-8-bit-sound-effects': { design: 'pixels', cols: 22, rows: 26, low: 150, high: 12000 },
  // the ambience (the loop) under the events, each to 40 dB under its peak
  'sound-effects-for-games': { design: 'session' },
  // the life of a sword in five sounds of light, the seconds of each row (by its title in the pack, from where it
  // starts) one after another: it lights up, swings fast, swings heavy, clashes and goes out
  'how-to-make-a-lightsaber-sound': {
    design: 'blade',
    low: 80,
    high: 5000,
    bands: 300,
    perSecond: 100,
    parts: [
      { title: 'Energy Sword Ignite', from: 0, to: 1 },
      { title: 'Energy Sword Swing Fast', from: 0.1, to: 0.75 },
      { title: 'Energy Sword Swing Heavy', from: 0.1, to: 1.15 },
      { title: 'Energy Sword Clash', from: 0.1, to: 1.3 },
      { title: 'Energy Sword Retract', from: 0, to: 0.9 },
    ],
  },
  // five whooshes, one after another: a swish, a fast one, a fluttering one, a long fly-by, then a
  // downlifter
  'how-to-make-a-whoosh-sound': {
    design: 'gusts',
    low: 60,
    high: 16000,
    bands: 96,
    perSecond: 120,
    parts: [
      { title: 'Swish' },
      { title: 'Whoosh Fast' },
      { title: 'Whoosh Flutter' },
      { title: 'Whoosh Fly-by' },
      { title: 'Downlifter' },
    ],
  },
};

// the rows of the packs of the site (each with its preview)
const packRows = async () => {
  const get = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.json();
  };
  const packs = await Promise.all(
    (await get(`${SITE}/api/packs`)).map(({ slug }) => get(`${SITE}/api/packs/${slug}`))
  );
  return packs.flatMap((pack) => pack.presets);
};

// the mp3 of a preview, downloaded once
const fileOf = async ({ key }) => {
  const file = path.join(CACHE, key);
  if (!fs.existsSync(file)) {
    const response = await fetch(`${PREVIEWS_ORIGIN}/${encodeURIComponent(key)}`);
    if (!response.ok) throw new Error(`the preview ${key} answered ${response.status}`);
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  return file;
};

// what a design reads of a sound
const READS = {
  beams: (x, plan, { name }) => {
    const { skip = 0, seconds, gain = 1 } = plan.sounds[name];
    const { from: start, to } = extent(x, -40);
    const from = start + Math.round(skip * RATE);
    return {
      gain,
      frames: harmonics(x, { frames: 480, from, to: Math.min(to, from + Math.round(seconds * RATE)) }),
    };
  },
  pixels: (x, plan) => ({ cells: spectrogram(x, { ...plan, ...extent(x) }) }),
  blade: (x, plan, { name, title }) => {
    const { from, to } = plan.parts.find((row) => row.title === (title ?? name));
    const start = extent(x, -40).from;
    return {
      cells: spectrogram(x, {
        cols: Math.round((to - from) * plan.perSecond),
        rows: plan.bands,
        low: plan.low,
        high: plan.high,
        from: start + Math.round(from * RATE),
        to: start + Math.round(to * RATE),
      }),
    };
  },
  gusts: (x, { bands: rows, perSecond, low, high }) => {
    const { from, to } = extent(x, -34);
    return {
      cells: spectrogram(x, {
        cols: Math.round(((to - from) / RATE) * perSecond),
        rows,
        low,
        high,
        from,
        to,
        size: 1024,
      }),
    };
  },
  session: (x, _, { loop }) => {
    const { from, to } = loop ? { from: 0, to: Math.min(x.length, 20 * RATE) } : extent(x, -40);
    return { duration: (to - from) / RATE, peaks: peaks(x, 600, from, to) };
  },
};

const main = async () => {
  const { only } = parseArgs(process.argv.slice(2));
  const articles = SOUND_ARTICLES.filter(({ id }) => COVERS[id] && (!only || id === only));
  if (only && !articles.length)
    throw new Error(`no cover of ${only} (COVERS of scripts/site/article-covers.mjs)`);
  const rows = await packRows();
  // a sound of a preset: its row (the last one of a preset of several), or a row by its title (`parts` of a plan)
  const sounds = new Map(rows.map((row) => [row.id, row]));
  const titled = new Map(rows.map((row) => [row.title ?? row.name, row]));
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
  await page.setContent(`<!doctype html><canvas width="${WIDTH}" height="${HEIGHT}"></canvas>`);
  await page.addScriptTag({ content: `window.drawCover = ${drawCover};` });
  fs.mkdirSync(OUT, { recursive: true });
  for (const { id, presets } of articles) {
    const plan = COVERS[id];
    const chosen = plan.parts
      ? plan.parts.map(({ title }) => {
          const row = titled.get(title);
          if (!row?.preview || !presets.some(({ presetId }) => presetId === row.id))
            throw new Error(`${title} (${id}) is no row of a preset of the article on ${SITE}`);
          return row;
        })
      : presets
          .map(({ presetId, name }) => {
            const sound = sounds.get(presetId);
            if (!sound?.preview) throw new Error(`${name} (${id}) has no preview on ${SITE}`);
            return sound;
          })
          .filter(({ name }) => plan.design !== 'beams' || plan.sounds[name]);
    // a session plays over its loops
    const ordered = [...chosen.filter(({ loop }) => loop), ...chosen.filter(({ loop }) => !loop)];
    const read = await Promise.all(
      ordered.map(async (sound) => READS[plan.design](decode(await fileOf(sound.preview)), plan, sound))
    );
    const webp = await page.evaluate(
      ([design, data, options]) => {
        const canvas = document.querySelector('canvas');
        window.drawCover(canvas, design, data, options);
        return canvas.toDataURL('image/webp', 0.9);
      },
      [plan.design, read, plan]
    );
    const file = path.join(OUT, `${id}.webp`);
    fs.writeFileSync(file, Buffer.from(webp.slice(webp.indexOf(',') + 1), 'base64'));
    console.log(`${path.relative(root, file)} (${Math.round(fs.statSync(file).size / 1024)} KB)`);
  }
  await browser.close();
};

await main();
