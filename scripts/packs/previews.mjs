// The previews of the packs (the mp3 a page of a pack plays, pack_items.preview_*): each row, a preset and the clip it
// plays, rendered as the synth's Export WAV renders it (renderClip on the core of the tree, tmp/wasm/engine.wasm,
// through the limiter of the master; the preset and the clip as the database has them, its tables and its noise from
// the buckets of the site; one seed: the same file every run), at 48 kHz:
// - a loop of a pack of loops: one pass of its clip, seamless (span `loop`: the tails of the pass before at its start);
// - a sound effect: its clip and its tail, the sound cut out of it: from `from` (s of the clip; none: where it first
//   sounds, SOUND_DB under its peak, less LEAD), `duration` long, its end faded out over `fade` (none: a fifth of it,
//   10 to 60 ms), faded in over `fadeIn` (a cut that starts while it sounds);
// - a sound effect that loops: its round, `duration` from `from`, its first `fade` seconds crossfaded with what follows
//   the round (the gains by how alike the two are: equal power where unlike, a line where alike), so that its end runs
//   into its start, then turned to start at its quietest sample (a player that plays it once starts on no click).
// One gain to TARGET_LUFS, less where the true peak would pass CEILING_DBTP (no limiter: a short sound reaches its
// ceiling first), an mp3 of LAME V2 (as the clips of the promo page), decoded again: its rate, its true peak and its
// loudness checked (its peak over the ceiling: the gain lowered and encoded again). Its key in the bucket of the
// previews `<preset id>-<16 hex of the sha256 of its bytes>.mp3`: another sound, another key; a key never changes its
// bytes, the browser keeps it for good. Kept in CACHE_DIR by a hash of what made it (the preset, the clip, the row, the
// core, the bundle, ffmpeg): a run renders only what changed.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { require, root } from '../bench-common.mjs';
import { loadApp, out } from '../bench-perf/util.mjs';
import { peaksOf } from '../site/peaks.mjs';
import { loudness } from './loudness.mjs';

export const RATE = 48000;
// what the notes of a render draw at random (the phases, S&H): the same file every run, the same key
export const SEED = 1;
export const TARGET_LUFS = -16;
export const CEILING_DBTP = -1;
// what the decoded mp3 may be over the target loudness (the coding)
const LOUDNESS_TOLERANCE = 0.5;
// a sound starts at its first sample this far under its peak, LEAD before it
const SOUND_DB = -50;
const LEAD = 0.001;
// the end of a sound effect not faded on purpose (no `fade`): the render past it under its peak at least this far
const CUT_DB = -40;
// the crossfade of a loop of sound effects that names none (s, a quarter of its round at most)
const LOOP_FADE = 0.5;
// the seam of a loop: its jump (the second difference across it) over the largest around it (SEAM_AROUND s each side)
const SEAM_AROUND = 0.02;
const SEAM_RATIO = 1.5;
// the bins of the wave a page draws
export const PEAK_BINS = 200;
// a change of how a preview is made that changes its file (a new version renders them all again)
const VERSION = 1;
export const CACHE_DIR = path.join(root, 'tmp', 'packs', 'previews');

const db = (gain) => 20 * Math.log10(gain);
const undb = (value) => 10 ** (value / 20);

// --- the sound of a row out of its render (pure: the tests) ---

const peakOf = (channels, from = 0, to = channels[0].length) => {
  let peak = 0;
  for (const x of channels) for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(x[i]));
  return peak;
};

// the first frame over `limit` in a channel
const firstOver = (channels, limit) => {
  for (let i = 0; i < channels[0].length; i++) if (channels.some((x) => Math.abs(x[i]) > limit)) return i;
  return -1;
};

const slice = (channels, from, to) => channels.map((x) => x.slice(from, to));

// a raised cosine over `frames` frames: in from 0 (its first frame silent), out to 0 (its last frame silent)
const fadeIn = (channels, frames) => {
  for (let i = 0; i < frames; i++) {
    const gain = 0.5 - 0.5 * Math.cos((Math.PI * i) / frames);
    for (const x of channels) x[i] *= gain;
  }
};
const fadeOut = (channels, frames) => {
  const length = channels[0].length;
  for (let i = 0; i < frames; i++) {
    const gain = 0.5 + 0.5 * Math.cos((Math.PI * (i + 1)) / frames);
    for (const x of channels) x[length - frames + i] *= gain;
  }
};

// the correlation of a and b (both channels) in frames of 2048, smoothed over three, at each frame of the fade
const correlations = (a, b, frames) => {
  const hop = 2048;
  const count = Math.max(1, Math.floor(frames / hop));
  const raw = [];
  for (let k = 0; k < count; k++) {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let c = 0; c < a.length; c++)
      for (let i = k * hop; i < Math.min(frames, (k + 1) * hop); i++) {
        ab += a[c][i] * b[c][i];
        aa += a[c][i] * a[c][i];
        bb += b[c][i] * b[c][i];
      }
    raw.push(ab / (Math.sqrt(aa * bb) + 1e-20));
  }
  const smooth = raw.map((_, k) => (raw[Math.max(0, k - 1)] + raw[k] + raw[Math.min(count - 1, k + 1)]) / 3);
  const r = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    const at = i / hop - 0.5;
    const k = Math.max(0, Math.min(count - 1, Math.floor(at)));
    const next = Math.min(count - 1, k + 1);
    const share = Math.max(0, Math.min(1, at - k));
    r[i] = Math.max(-0.5, Math.min(1, smooth[k] + (smooth[next] - smooth[k]) * share));
  }
  return r;
};

// the round of a loop from `start`, `frames` long, its first `fade` frames crossfaded with the fade after it, turned to
// start at its quietest frame (of both channels and their slopes)
const loopOf = (channels, start, frames, fade) => {
  if (start + frames + fade > channels[0].length)
    throw new Error(
      `its render is ${(channels[0].length / RATE).toFixed(2)} s, its loop needs ${((start + frames + fade) / RATE).toFixed(2)}`
    );
  const head = slice(channels, start, start + fade);
  const after = slice(channels, start + frames, start + frames + fade);
  const r = correlations(head, after, fade);
  const round = slice(channels, start, start + frames);
  for (let i = 0; i < fade; i++) {
    const u = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    const ga = Math.cos((u * Math.PI) / 2);
    const gb = Math.sin((u * Math.PI) / 2);
    const norm = Math.sqrt(ga * ga + gb * gb + 2 * r[i] * ga * gb);
    for (let c = 0; c < round.length; c++) round[c][i] = (ga * after[c][i] + gb * head[c][i]) / norm;
  }
  let quietest = 0;
  let least = Infinity;
  for (let i = 0; i < frames; i++) {
    const next = (i + 1) % frames;
    const score = round.reduce((sum, x) => sum + Math.abs(x[i]) + 0.5 * Math.abs(x[next] - x[i]), 0);
    if (score < least) [least, quietest] = [score, i];
  }
  return round.map((x) => {
    const turned = new Float32Array(frames);
    turned.set(x.subarray(quietest));
    turned.set(x.subarray(0, quietest), frames - quietest);
    return turned;
  });
};

// the sound of a row out of the channels of its render: { channels, cyclic, cut } (`cut`: the level of the render at
// the end of a sound effect, dB under its peak, where nothing fades it on purpose)
export const cutPreview = (channels, { kind, loop, from, fade, fadeIn: fadingIn, duration }) => {
  if (kind === 'loops') return { channels, cyclic: true, cut: null };
  const peak = peakOf(channels);
  if (peak === 0) throw new Error('its render is silent');
  const onset = firstOver(channels, peak * undb(SOUND_DB));
  const start = from !== undefined ? Math.round(from * RATE) : Math.max(0, onset - Math.round(LEAD * RATE));
  const frames = Math.round(duration * RATE);
  if (loop) {
    const crossfade = Math.round(Math.min(fade ?? LOOP_FADE, duration / 4) * RATE);
    return { channels: loopOf(channels, start, frames, crossfade), cyclic: true, cut: null };
  }
  const end = Math.min(channels[0].length, start + frames);
  const sound = slice(channels, start, start + frames).map((x) => {
    // (a render shorter than the sound: silence after it)
    if (x.length === frames) return x;
    const padded = new Float32Array(frames);
    padded.set(x);
    return padded;
  });
  if (fadingIn) fadeIn(sound, Math.min(frames, Math.round(fadingIn * RATE)));
  fadeOut(
    sound,
    Math.min(frames, Math.round((fade ?? Math.min(0.06, Math.max(0.01, 0.2 * duration))) * RATE))
  );
  // (what still sounds around its end, unfaded: up to 10 ms before it and 200 ms after)
  const around = peakOf(
    channels,
    Math.max(start, end - Math.round(0.01 * RATE)),
    Math.min(channels[0].length, end + Math.round(0.2 * RATE))
  );
  return {
    channels: sound,
    cyclic: false,
    cut: fade === undefined ? db(Math.max(around, 1e-10) / peak) : null,
  };
};

// the jump at the seam of a loop over the largest around it (second differences: a sample that steps off the line of
// those before it); 1: as any other
export const seamRatio = (channels) => {
  const length = channels[0].length;
  const around = Math.round(SEAM_AROUND * RATE);
  const at = (x, i) => x[((i % length) + length) % length];
  const d2 = (x, i) => Math.abs(at(x, i + 1) - 2 * at(x, i) + at(x, i - 1));
  let seam = 0;
  let near = 0;
  for (const x of channels) {
    seam = Math.max(seam, d2(x, 0), d2(x, -1));
    for (let i = 2; i <= around; i++) near = Math.max(near, d2(x, i - 1), d2(x, -i));
  }
  return near === 0 ? (seam === 0 ? 1 : Infinity) : seam / near;
};

// the gain of a sound to the target loudness, less where its true peak (`peak`, linear) would pass the ceiling
// (`lufs` null: too short to be measured, its peak alone)
export const levelGain = (lufs, peak) =>
  Math.min(lufs === null ? Infinity : undb(TARGET_LUFS - lufs), undb(CEILING_DBTP) / peak);

// what of a preview is wrong (none: it may be written)
export const previewProblems = ({ rate, frames, expected, truePeak, lufs, seam, cut }) => [
  ...(rate !== RATE ? [`${rate} Hz`] : []),
  ...(Math.abs(frames - expected) > 1 ? [`${frames} frames, not ${expected}`] : []),
  ...(truePeak > CEILING_DBTP + 0.05 ? [`its true peak ${truePeak.toFixed(2)} dBTP`] : []),
  ...(lufs !== null && lufs > TARGET_LUFS + LOUDNESS_TOLERANCE ? [`${lufs.toFixed(1)} LUFS`] : []),
  ...(seam !== null && seam > SEAM_RATIO ? [`a jump at its seam ${seam.toFixed(1)}× those around it`] : []),
  ...(cut !== null && cut > CUT_DB
    ? [`still sounding at its end, ${cut.toFixed(0)} dB under its peak: a fade?`]
    : []),
];

// the key of the mp3 of a preset in the bucket: by its bytes
export const previewKey = (presetId, mp3) =>
  `${presetId.toLowerCase()}-${createHash('sha256').update(mp3).digest('hex').slice(0, 16)}.mp3`;

// --- ffmpeg ---

const FFMPEG = () => process.env.FFMPEG ?? 'ffmpeg';

const ffmpeg = (args, input) =>
  execFileSync(FFMPEG(), ['-hide_banner', '-loglevel', 'error', ...args], { input, maxBuffer: 1 << 30 });

export const ffmpegVersion = () => {
  try {
    return execFileSync(FFMPEG(), ['-version']).toString().split('\n')[0];
  } catch {
    throw new Error('ffmpeg with libmp3lame: on the PATH or FFMPEG of the environment');
  }
};

const interleaved = ([left, right], gain) => {
  const samples = new Float32Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    samples[2 * i] = left[i] * gain;
    samples[2 * i + 1] = right[i] * gain;
  }
  return Buffer.from(samples.buffer);
};

// LAME V2 at 48 kHz, nothing of the encoder or the time in its bytes (the same sound, the same file). Into a file: its
// muxer goes back to its start to write the delay and the padding of the encoder in its LAME header (into a pipe it
// can't, the file would be longer than the sound by them), which a browser and ffmpeg take off as they decode it
const encode = (channels, gain, file) => {
  ffmpeg(
    [
      ...['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0'],
      ...['-c:a', 'libmp3lame', '-q:a', '2', '-map_metadata', '-1'],
      ...['-fflags', '+bitexact', '-flags:a', '+bitexact', '-y', file],
    ],
    interleaved(channels, gain)
  );
  return readFileSync(file);
};

// the mp3 as a browser plays it: its rate (as ffmpeg tells its stream), its frames interleaved (from its file: through
// a pipe ffmpeg leaves the padding at its end)
const decode = (file) => {
  const { stderr } = spawnSync(FFMPEG(), ['-hide_banner', '-i', file, '-f', 'null', '-']);
  const rate = Number(stderr.toString().match(/Audio: mp3[^,]*, (\d+) Hz/)?.[1] ?? NaN);
  const bytes = ffmpeg(['-i', file, '-f', 'f32le', '-ac', '2', 'pipe:1']);
  return { rate, samples: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4) };
};

const split = (samples) => {
  const frames = samples.length / 2;
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; i++) {
    channels[0][i] = samples[2 * i];
    channels[1][i] = samples[2 * i + 1];
  }
  return channels;
};

// --- the render ---

// what a render in Node lacks of a page: the snapshot of the app reads the location as it loads, the wavetable engine
// makes its builder in a worker where there is one (inProcessBuilder in its place)
const installPage = () => {
  const { JSDOM } = require('jsdom');
  const { window } = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://chisper.qvantor.org/',
  });
  for (const key of [
    'window',
    'document',
    'localStorage',
    'sessionStorage',
    'location',
    'navigator',
    'HTMLElement',
    'Element',
    'Node',
    'getComputedStyle',
    'matchMedia',
  ])
    if (!(key in globalThis))
      Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true });
  globalThis.Worker ??= class {};
};

const RENDERER = `
export { renderClip } from './apps/chisper/src/app/synth/track/export/render-clip';
export { presetSound } from './apps/chisper/src/app/synth/track/export/preset-sound';
export { truePeak } from './apps/chisper/src/app/synth/track/export/true-peak';
export { instantiateCore } from './apps/chisper/src/app/synth/common/wasm/wasm-core';
export { inProcessBuilder } from './apps/chisper/src/test-utils/in-process-builder';
`;
const BUNDLE = 'pack-previews';
// ms a row may take to load and render
const RENDER_TIMEOUT = 120_000;
const WASM = path.join(root, 'tmp', 'wasm', 'engine.wasm');

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

// the renderer of the rows: the code of the app bundled, the core of the tree (`npm run wasm` before)
export const loadRenderer = async () => {
  if (!existsSync(WASM)) throw new Error(`${path.relative(root, WASM)}: npm run wasm`);
  installPage();
  const app = await loadApp({ contents: RENDERER, name: BUNDLE });
  const wasm = readFileSync(WASM);
  const module = new WebAssembly.Module(wasm);
  // what makes a file besides its row: the core, the code, the encoder
  const maker = sha(
    JSON.stringify([
      VERSION,
      sha(wasm),
      sha(readFileSync(path.join(out, 'node', `${BUNDLE}.mjs`))),
      ffmpegVersion(),
    ])
  );
  // the channels of the render of a row: one pass of its clip seamless (loops), else the clip and its tail
  const render = async ({ data, clip, kind }) => {
    // (a load or a render that hangs fails the row)
    const signal = AbortSignal.timeout(RENDER_TIMEOUT);
    const sound = await app.presetSound(data, clip.bpm, 1, 'limiter', signal);
    const { dependencies } = app.inProcessBuilder({ auto: true });
    const parts = [];
    const { frames } = await app.renderClip({
      exports: app.instantiateCore(module),
      sound,
      clip,
      sampleRate: RATE,
      span: kind === 'loops' ? 'loop' : 'tail',
      level: 'played',
      seed: SEED,
      signal,
      wavetables: dependencies,
      pause: () => new Promise((resolve) => setImmediate(resolve)),
      write: (left, right) => parts.push([left.slice(), right.slice()]),
    });
    return [0, 1].map((c) => {
      const x = new Float32Array(frames);
      let at = 0;
      for (const part of parts) {
        if (at >= frames) break;
        x.set(part[c].subarray(0, frames - at), at);
        at += part[c].length;
      }
      return x;
    });
  };
  const truePeak = (channels, cyclic) =>
    Math.max(...channels.map((x) => app.truePeak(x, 0, x.length, cyclic)));
  return { render, truePeak, maker };
};

// --- a preview ---

// the row as its preview is made of it
const rowOf = ({ kind, loop, from, fade, fadeIn: fadingIn, duration }) => ({
  kind,
  loop: Boolean(loop),
  from,
  fade,
  fadeIn: fadingIn,
  duration: kind === 'loops' ? null : duration,
});

// the preview of a row: { key, duration, peaks, lufs, truePeak, problems, mp3, cached }. `row`: what the pack says of
// it (its kind, loop, from, fade, fadeIn, duration) with the preset (`id`, `data`) and its clip (`clip`: bpm, length,
// notes, auto)
export const makePreview = async (renderer, row, cacheDir = CACHE_DIR) => {
  const made = rowOf(row);
  const clip = { bpm: row.clip.bpm, length: row.clip.length, notes: row.clip.notes, auto: row.clip.auto };
  const hash = sha(JSON.stringify([renderer.maker, row.data, clip, made]));
  const file = path.join(cacheDir, hash);
  if (existsSync(`${file}.json`) && existsSync(`${file}.mp3`)) {
    const mp3 = readFileSync(`${file}.mp3`);
    const preview = JSON.parse(readFileSync(`${file}.json`, 'utf8'));
    return { ...preview, key: previewKey(row.id, mp3), mp3, cached: true, file: `${file}.mp3` };
  }
  const rendered = await renderer.render({ data: row.data, clip, kind: row.kind });
  const { channels, cyclic, cut } = cutPreview(rendered, made);
  const seam = cyclic ? seamRatio(channels) : null;
  const before = loudness(channels, RATE);
  const peak = renderer.truePeak(channels, cyclic);
  if (peak === 0) throw new Error('its render is silent');
  let gain = levelGain(before, peak);
  let mp3;
  let decoded;
  let truePeak;
  // (the coding may lift the true peak over the ceiling: lowered by as much, encoded again)
  mkdirSync(cacheDir, { recursive: true });
  const encoded = `${file}.encoding.mp3`;
  for (let attempt = 0; attempt < 4; attempt++) {
    mp3 = encode(channels, gain, encoded);
    decoded = decode(encoded);
    truePeak = db(renderer.truePeak(split(decoded.samples), cyclic));
    if (truePeak <= CEILING_DBTP) break;
    gain *= undb(CEILING_DBTP - truePeak - 0.05);
  }
  const lufs = loudness(split(decoded.samples), decoded.rate);
  const frames = decoded.samples.length / 2;
  const preview = {
    duration: Math.round((channels[0].length / RATE) * 1000) / 1000,
    peaks: peaksOf(decoded.samples, PEAK_BINS),
    lufs,
    truePeak,
    gain: db(gain),
    seam,
    cut,
    problems: previewProblems({
      rate: decoded.rate,
      frames,
      expected: channels[0].length,
      truePeak,
      lufs,
      seam,
      cut,
    }),
  };
  renameSync(encoded, `${file}.mp3`);
  writeFileSync(`${file}.json`, JSON.stringify(preview));
  return { ...preview, key: previewKey(row.id, mp3), mp3, cached: false, file: `${file}.mp3` };
};
