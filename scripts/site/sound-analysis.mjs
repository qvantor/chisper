// What the covers of the articles draw of a sound (article-covers.mjs): where it starts and ends, the peaks of its
// wave, its spectrum over time, the pitch of each moment and the shares of its harmonics. Mono at RATE.
import { ffmpeg } from './common.mjs';

export const RATE = 48000;

// a file decoded as the browser plays it, mono
export const decode = (file) => {
  const bytes = ffmpeg('-i', file, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-');
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
};

const peakOf = (x) => x.reduce((top, v) => Math.max(top, Math.abs(v)), 0);

// the sound from its first sample to its last over `db` under its peak
export const extent = (x, db = -60) => {
  const floor = peakOf(x) * 10 ** (db / 20);
  let from = 0;
  while (from < x.length && Math.abs(x[from]) <= floor) from++;
  let to = x.length;
  while (to > from && Math.abs(x[to - 1]) <= floor) to--;
  return { from, to };
};

// in place, radix 2
const fft = (re, im) => {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(step * k);
        const wi = Math.sin(step * k);
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
  }
};

// the magnitudes of `frames` windows of `size` (Hann) spread evenly from `from` to `to`, each zero-padded to `n`, and
// the RMS of each window
const frameSpectra = (x, { frames, from, to, size, n }) => {
  const window = Float64Array.from(
    { length: size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)
  );
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  return Array.from({ length: frames }, (_, c) => {
    const start = Math.round(from + ((to - from) * (c + 0.5)) / frames - size / 2);
    let energy = 0;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < size; i++) {
      const v = x[start + i] ?? 0;
      energy += v * v;
      re[i] = v * window[i];
    }
    fft(re, im);
    return {
      mag: Float64Array.from({ length: n / 2 }, (_, b) => Math.hypot(re[b], im[b])),
      rms: Math.sqrt(energy / size),
    };
  });
};

// a level 0..1 of a magnitude: `range` dB under the loudest .. it
const levelOf = (v, top, range) => Math.max(0, 1 + (20 * Math.log10(v / top + 1e-12)) / range);

// the spectrum over time: `cols` × `rows` levels (72 dB under the loudest cell .. it), the rows on a log scale of the
// frequency from `low` up to `high`
export const spectrogram = (x, { cols, rows, low, high, from = 0, to = x.length, size = 2048 }) => {
  const spectra = frameSpectra(x, { frames: cols, from, to, size, n: size });
  const cells = spectra.map(({ mag }) =>
    Array.from({ length: rows }, (_, r) => {
      const b0 = (low * (high / low) ** (r / rows) * size) / RATE;
      const b1 = (low * (high / low) ** ((r + 1) / rows) * size) / RATE;
      // a row narrower than a bin reads between two, a wider one its loudest bin
      if (b1 - b0 < 1) {
        const i = Math.floor((b0 + b1) / 2);
        const t = (b0 + b1) / 2 - i;
        return mag[i] * (1 - t) + (mag[i + 1] ?? 0) * t;
      }
      let v = 0;
      for (let b = Math.floor(b0); b <= Math.ceil(b1) && b < mag.length; b++) v = Math.max(v, mag[b]);
      return v;
    })
  );
  const top = Math.max(1e-12, ...cells.flat());
  return cells.map((col) => col.map((v) => levelOf(v, top, 72)));
};

// the pitch of `frames` moments from `from` to `to`, the level of each (0..1: 54 dB under the loudest .. it) and the
// shares of its first `partials` harmonics (of the loudest of them). The pitch of a moment is the one whose first
// `count` harmonics are loudest together, its own frequency three times (a pitch with nothing at its frequency is a
// harmonic of a lower one). A note is a run of moments between silences of 60 ms (under a tenth of the level): from
// its loudest moment, the best of all, each moment of it takes the best within a third of an octave of the one beside
// it (a moment of a silence: the pitch of the note before it, else after it); then a mean of `smooth` moments in
// octaves (fewer at the ends), none across a jump of more than a fifth
export const harmonics = (
  x,
  {
    frames,
    from = 0,
    to = x.length,
    low = 60,
    high = 4000,
    size = 1024,
    n = 8192,
    count = 4,
    partials = 6,
    smooth = 15,
  }
) => {
  const spectra = frameSpectra(x, { frames, from, to, size, n });
  const loud = Math.max(1e-12, ...spectra.map(({ rms }) => rms));
  const level = spectra.map(({ rms }) => levelOf(rms, loud, 54));
  const perFrame = Math.max(1, to - from) / frames / RATE;
  // the magnitude at a frequency (between two bins), the loudest within a 48th of an octave of it
  const at = (mag, f) => {
    const i = (f * n) / RATE;
    const j = Math.floor(i);
    return j + 1 < mag.length ? mag[j] * (j + 1 - i) + mag[j + 1] * (i - j) : 0;
  };
  const near = (mag, f) => Math.max(...[-2, -1, 0, 1, 2].map((d) => at(mag, f * 2 ** (d / 96))));
  const score = (mag, f) => {
    let sum = 2 * Math.log(1e-9 + near(mag, f));
    for (let h = 1; h <= count; h++) sum += Math.log(1e-9 + near(mag, f * h));
    return sum;
  };
  // the best pitch from f0 to f1: on a grid of a 48th of an octave, then to a 384th
  const best = (mag, f0, f1) => {
    let top = -Infinity;
    let pitch = f0;
    for (let f = f0; f <= f1; f *= 2 ** (1 / 48)) {
      const s = score(mag, f);
      if (s > top) [top, pitch] = [s, f];
    }
    for (const f of Array.from({ length: 9 }, (_, d) => pitch * 2 ** ((d - 4) / 384))) {
      const s = score(mag, f);
      if (s > top) [top, pitch] = [s, f];
    }
    return pitch;
  };
  // the notes: [first, last] moments over a tenth of the level, apart by a silence of `gap` moments at least
  const gap = Math.max(2, Math.ceil(0.06 / perFrame));
  const notes = [];
  for (let c = 0; c < frames; c++) {
    if (level[c] < 0.1) continue;
    const note = notes.at(-1);
    if (note && c - note[1] <= gap) note[1] = c;
    else notes.push([c, c]);
  }
  const pitch = new Array(frames);
  for (const [first, last] of notes) {
    let top = first;
    for (let c = first; c <= last; c++) if (level[c] > level[top]) top = c;
    pitch[top] = best(spectra[top].mag, low, high);
    const along = (c, prev) =>
      (pitch[c] = best(
        spectra[c].mag,
        Math.max(low, pitch[prev] * 2 ** -0.34),
        Math.min(high, pitch[prev] * 2 ** 0.34)
      ));
    for (let c = top + 1; c <= last; c++) along(c, c - 1);
    for (let c = top - 1; c >= first; c--) along(c, c + 1);
  }
  for (let c = 1; c < frames; c++) pitch[c] ??= pitch[c - 1];
  for (let c = frames - 2; c >= 0; c--) pitch[c] ??= pitch[c + 1];
  return pitch.map((f = low, c) => {
    // as many moments on either side: at an end a sweep's mean would lag
    const half = Math.min(Math.floor(smooth / 2), c, frames - 1 - c);
    const around = pitch.slice(c - half, c + half + 1).filter((g) => g && Math.abs(Math.log2(g / f)) < 0.58);
    const f0 = around.length ? 2 ** (around.reduce((sum, g) => sum + Math.log2(g), 0) / around.length) : f;
    const amps = Array.from({ length: partials }, (_, h) => near(spectra[c].mag, f0 * (h + 1)));
    const top = Math.max(1e-12, ...amps);
    return { f0, level: level[c], amps: amps.map((v) => v / top) };
  });
};

// the largest |sample| of each of `count` bins from `from` to `to`, scaled to the largest
export const peaks = (x, count, from = 0, to = x.length) => {
  const bins = Array.from({ length: count }, (_, i) => {
    let top = 0;
    const end = from + Math.floor(((i + 1) * (to - from)) / count);
    for (let j = from + Math.floor((i * (to - from)) / count); j < end; j++)
      top = Math.max(top, Math.abs(x[j]));
    return top;
  });
  const top = Math.max(...bins) || 1;
  return bins.map((v) => v / top);
};
