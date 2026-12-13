// The tags of a table of the library: what it is and where it comes from, as the export of a clip writes them
// (apps/chisper/src/app/synth/services/wav-metadata.ts: the same chunks, LIST/INFO in ASCII and `id3 ` of ID3v2.3
// with the cover of the export, its PNG read out of wav-cover.ts). They go after fmt and clm, before data, as the export
// puts them: the reader of the synth (synth/services/wav.ts) walks the chunks up to data and skips what it doesn't
// know. fmt, clm and data stay byte for byte.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './manifest.mjs';

const COVER_TS = join(ROOT, 'apps/chisper/src/app/synth/services/wav-cover.ts');

// the synth, as the export of a clip links it from production (synthUrl of presets/services/url.ts)
export const SYNTH_URL = 'https://chisper.qvantor.org/';
const CHISPER = 'Chisper';
const ALBUM = 'Chisper Wavetables';
export const COMMENT = `A wavetable from Chisper, the wavetable synth in the browser: ${SYNTH_URL}`;

// the icon of Chisper, a PNG of 64×64: the cover of an exported clip
const cover = () => {
  const ts = readFileSync(COVER_TS, 'utf8');
  const list = ts.slice(ts.indexOf('const COVER = ['), ts.indexOf('].join('));
  const png = Buffer.from([...list.matchAll(/'([A-Za-z0-9+/=]+)'/g)].map((m) => m[1]).join(''), 'base64');
  if (png.toString('latin1', 1, 4) !== 'PNG') throw new Error(`no PNG in ${COVER_TS}`);
  return png;
};
const COVER = cover();

const latin1 = (value) => Buffer.from(value, 'latin1');
// ASCII, printable: the marks of a letter dropped, any other character as ? (asciiText of wav-metadata.ts)
const ascii = (value) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x20-\x7e]/gu, '?');

// a chunk of RIFF: its id, its size (little endian), its body, a pad byte after an odd one
const chunk = (id, body) => {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
};

// LIST/INFO: each its id and its text in ASCII, ended by a NUL counted in its size
const infoChunk = (entries) =>
  chunk(
    'LIST',
    Buffer.concat([
      latin1('INFO'),
      ...entries.map(([id, value]) => chunk(id, Buffer.concat([latin1(ascii(value)), Buffer.alloc(1)]))),
    ])
  );

// a frame of ID3v2.3: its id, the size of its body (32 bits big endian), no flags
const frame = (id, body) => {
  const head = Buffer.alloc(10);
  head.write(id, 0, 'latin1');
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
};

// ID3v2.3 in a chunk `id3 `: text frames in ISO-8859-1 (the names are ASCII), a comment in English, the webpage of
// the source, the front cover; no padding, no unsynchronisation
const id3Chunk = ({ text, comment, url, picture }) => {
  const body = Buffer.concat([
    ...text.map(([id, value]) => frame(id, Buffer.concat([Buffer.of(0), latin1(value)]))),
    frame('COMM', Buffer.concat([Buffer.of(0), latin1('eng'), Buffer.of(0), latin1(comment)])),
    frame('WOAS', latin1(url)),
    frame('APIC', Buffer.concat([Buffer.of(0), latin1('image/png'), Buffer.of(0), Buffer.of(3, 0), picture])),
  ]);
  const size = body.length;
  const head = Buffer.of(
    0x49,
    0x44,
    0x33,
    3,
    0,
    0,
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f
  );
  return chunk('id3 ', Buffer.concat([head, body]));
};

// the chunks of a file: [id, its whole bytes (head, body, pad)]
export const chunksOf = (wav) => {
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE')
    throw new Error('not a WAV');
  const chunks = [];
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString('latin1', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const end = at + 8 + size + (size & 1);
    if (end > wav.length + (size & 1)) throw new Error(`chunk ${id} past the end`);
    chunks.push([id, wav.subarray(at, Math.min(end, wav.length))]);
    at = end;
  }
  return chunks;
};

// the frames of a table file (FRAME samples each), or why it is none: mono 32-bit float, whole frames, 256 at most
export const FRAME = 2048;
export const MAX_FRAMES = 256;
export const tableFrames = (wav) => {
  const chunks = new Map(chunksOf(wav));
  const fmt = chunks.get('fmt ');
  const data = chunks.get('data');
  if (!fmt || !data) throw new Error('no fmt or data chunk');
  if (fmt.readUInt16LE(8) !== 3 || fmt.readUInt16LE(10) !== 1 || fmt.readUInt16LE(22) !== 32)
    throw new Error('not mono 32-bit float');
  const frames = data.readUInt32LE(4) / (FRAME * 4);
  if (!Number.isInteger(frames) || frames < 1 || frames > MAX_FRAMES)
    throw new Error(`${frames} frames of ${FRAME} samples: 1 to ${MAX_FRAMES} whole ones`);
  return frames;
};

// the samples of a table (float32, checked by tableFrames) in the file: where they start and how many
const samplesOf = (wav) => {
  const data = chunksOf(wav).find(([id]) => id === 'data')?.[1];
  if (!data) throw new Error('no data chunk');
  return { at: data.byteOffset - wav.byteOffset + 8, count: Math.floor((data.length - 8) / 4) };
};

// the peak of a table: the largest sample of all its frames
export const tablePeak = (wav) => {
  const { at, count } = samplesOf(wav);
  let peak = 0;
  for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(wav.readFloatLE(at + i * 4)));
  return peak;
};

// the table at a peak of 0 dBFS, as the tables of a factory library are: one gain for the whole table (its loudest
// frame at 1, the frames keep their levels to each other), every other byte of the file as it is. Each sample is
// divided by the peak (the peak itself is 1 exactly: a table normalized again is the same file)
export const normalized = (wav) => {
  const peak = tablePeak(wav);
  if (!(peak > 0) || !Number.isFinite(peak)) throw new Error(`a peak of ${peak}: nothing to normalize`);
  if (peak === 1) return wav;
  const { at, count } = samplesOf(wav);
  const out = Buffer.from(wav);
  for (let i = 0; i < count; i++) out.writeFloatLE(wav.readFloatLE(at + i * 4) / peak, at + i * 4);
  return out;
};

// the level of Normalize of the editor of the synth (NORMALIZE_PEAK of wave-table-editor/table/frame.ts): −0.1 dB
export const EACH_PEAK = 10 ** (-0.1 / 20);
// a frame under this is silent and stays (scaleTo of the editor)
const SILENT = 1e-9;
// a frame this near the level is there already (its samples are float32: a table normalized again is the same file)
const NEAR = 1e-6;

// the peak of each frame of a table
export const framePeaks = (wav) => {
  const { at, count } = samplesOf(wav);
  return Array.from({ length: Math.floor(count / FRAME) }, (_, frame) => {
    let peak = 0;
    for (let i = 0; i < FRAME; i++)
      peak = Math.max(peak, Math.abs(wav.readFloatLE(at + (frame * FRAME + i) * 4)));
    return peak;
  });
};

// the table with every frame at −0.1 dB, each by a gain of its own: Normalize each of the editor of the synth (a
// silent frame as it is). The levels of the frames to each other are gone: a fade along the table is none
export const normalizedEach = (wav) => {
  const { at } = samplesOf(wav);
  const peaks = framePeaks(wav);
  const off = (peak) => peak > SILENT && Math.abs(peak / EACH_PEAK - 1) > NEAR;
  if (!peaks.some(off)) return wav;
  const out = Buffer.from(wav);
  peaks.forEach((peak, frame) => {
    if (!off(peak)) return;
    const gain = EACH_PEAK / peak;
    for (let i = 0; i < FRAME; i++) {
      const place = at + (frame * FRAME + i) * 4;
      out.writeFloatLE(wav.readFloatLE(place) * gain, place);
    }
  });
  return out;
};

// the gain of a normalization in dB, as the scripts print it
export const gainDb = (peak) => `${peak > 1 ? '' : '+'}${(-20 * Math.log10(peak)).toFixed(2)} dB`;

// the file with the tags of the table `name`: its own tags of before (LIST, id3) dropped, the others as they are
export const tagged = (wav, { name }) => {
  const kept = chunksOf(wav).filter(([id]) => id !== 'LIST' && id !== 'id3 ' && id !== 'ID3 ');
  const at = kept.findIndex(([id]) => id === 'data');
  if (at < 0) throw new Error('no data chunk');
  const tags = [
    infoChunk([
      ['INAM', name],
      ['IART', CHISPER],
      ['IPRD', ALBUM],
      ['ICMT', COMMENT],
      ['ISFT', CHISPER],
    ]),
    id3Chunk({
      text: [
        ['TIT2', name],
        ['TPE1', CHISPER],
        ['TALB', ALBUM],
        ['TSSE', CHISPER],
      ],
      comment: COMMENT,
      url: SYNTH_URL,
      picture: COVER,
    }),
  ];
  const body = Buffer.concat([
    latin1('WAVE'),
    ...kept.slice(0, at).map(([, bytes]) => bytes),
    ...tags,
    ...kept.slice(at).map(([, bytes]) => bytes),
  ]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
