// the axis of the bars of Harmonics: 1–32, 1–64, 1–128 a bar each in a line, All every harmonic of the frame on an
// octave axis (every octave as wide: harmonic k from ln k to ln (k + 1) of ln (H + 1)), in px of a panel `width` wide

export type HarmonicRange = 32 | 64 | 128 | 'all';

export interface HarmonicAxis {
  // the harmonics on it
  count: number;
  // the edges of the bar of harmonic k (1..count)
  x0: (k: number) => number;
  x1: (k: number) => number;
  // the harmonic at px x
  at: (x: number) => number;
}

export const harmonicAxis = (range: HarmonicRange, harmonics: number, width: number): HarmonicAxis => {
  if (range === 'all') {
    const count = Math.max(1, harmonics);
    const span = Math.log(count + 1);
    return {
      count,
      x0: (k) => (width * Math.log(k)) / span,
      x1: (k) => (width * Math.log(k + 1)) / span,
      at: (x) => Math.min(count, Math.max(1, Math.floor(Math.exp((x / width) * span)))),
    };
  }
  const count = Math.min(range, Math.max(1, harmonics));
  const bar = width / range;
  return {
    count,
    x0: (k) => (k - 1) * bar,
    x1: (k) => k * bar,
    at: (x) => Math.min(count, Math.max(1, 1 + Math.floor(x / bar))),
  };
};

// the harmonics a press at px x sets: the bar under it; on All where a pixel holds several, every one of that pixel
export const harmonicsAt = (axis: HarmonicAxis, x: number): [number, number] => {
  const first = axis.at(x);
  const column = Math.floor(x);
  let last = first;
  while (last < axis.count && Math.floor(axis.x0(last + 1)) <= column) last++;
  return [first, last];
};

// the labels under the bars: 1 and the eighths of the range, of All 1, 2, 4 … and the last harmonic
export const axisLabels = (range: HarmonicRange, axis: HarmonicAxis) => {
  const labels: number[] = [1];
  if (range === 'all') {
    for (let k = 2; k < axis.count; k *= 2) labels.push(k);
    if (axis.count > 1) labels.push(axis.count);
  } else for (let k = range / 8; k <= range; k += range / 8) labels.push(k);
  return labels;
};

// the bars of the axis to draw into `levels` (one value a px column of `width`, -1 where none): each harmonic's
// value over its own columns, where several share a column the loudest (O(harmonics + width))
export const barColumns = (axis: HarmonicAxis, value: (k: number) => number, levels: Float32Array) => {
  levels.fill(-1);
  const width = levels.length;
  for (let k = 1; k <= axis.count; k++) {
    const from = Math.max(0, Math.floor(axis.x0(k)));
    const to = Math.min(width, Math.max(from + 1, Math.floor(axis.x1(k))));
    const v = value(k);
    for (let x = from; x < to; x++) if (v > levels[x]) levels[x] = v;
  }
  return levels;
};
