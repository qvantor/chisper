// what the drawing tools do to the working copy of a frame (in place, at every move of the pointer): no allocation,
// a scratch of the module for Smooth

// the samples i0..i1 on the line from (i0, y0) to (i1, y1) (Pencil between two moves, Line)
export const lineInto = (frame: Float32Array, i0: number, y0: number, i1: number, y1: number) => {
  if (i0 > i1) [i0, i1, y0, y1] = [i1, i0, y1, y0];
  for (let i = i0; i <= i1; i++) frame[i] = i1 === i0 ? y1 : y0 + ((y1 - y0) * (i - i0)) / (i1 - i0);
};

// a value on the nearest of `rows` rows across -1..1 (an even count: 0 is one of their lines)
export const levelOf = (value: number, rows: number) => Math.round((value * rows) / 2) / (rows / 2);

// Pencil on the grid: the nodes k0..k1 of `columns` (node k at sample k · size / columns; node `columns` is node 0
// again) on the line from (k0, v0) to (k1, v1), and the segments on either side of them straight between their nodes
export const nodesInto = (
  frame: Float32Array,
  k0: number,
  v0: number,
  k1: number,
  v1: number,
  columns: number
) => {
  const size = frame.length;
  const at = (k: number) => Math.round((((k % columns) + columns) % columns) * (size / columns));
  if (k0 > k1) [k0, k1, v0, v1] = [k1, k0, v1, v0];
  for (let k = k0; k <= k1; k++) frame[at(k)] = k1 === k0 ? v1 : v0 + ((v1 - v0) * (k - k0)) / (k1 - k0);
  for (let k = k0 - 1; k <= k1; k++) {
    const a = at(k);
    // (the segment of the last node ends at the end of the frame, at the value of node 0)
    const b = at(k + 1) || size;
    const ya = frame[a];
    const yb = frame[b % size];
    for (let i = a + 1; i < b; i++) frame[i] = ya + ((yb - ya) * (i - a)) / (b - a);
  }
};

// the samples Smooth reaches either side of its centre at a Brush of `brush` % of the cycle
export const brushRadius = (brush: number, size: number) =>
  Math.max(2, Math.round(((brush / 100) * size) / 2));

// columns c0..c1 of `cells` across the frame at `level` (Steps)
export const fillColumns = (frame: Float32Array, c0: number, c1: number, cells: number, level: number) => {
  const size = frame.length / cells;
  for (let c = Math.min(c0, c1); c <= Math.max(c0, c1); c++)
    frame.fill(level, Math.round(c * size), Math.round((c + 1) * size));
};

let smoothScratch = new Float32Array(0);

// Smooth: the samples within `radius` of `centre` toward the mean of the 5 around each, most at the centre (a raised
// cosine), twice; around the cycle. A pass reads the samples within radius + 2 as they were before it: those alone
// are kept (a stroke calls it many times a move)
export const smoothAt = (frame: Float32Array, centre: number, radius: number) => {
  const size = frame.length;
  if (smoothScratch.length !== size) smoothScratch = new Float32Array(size);
  const before = smoothScratch;
  const middle = Math.round(centre);
  const at = (n: number) => before[((n % size) + size) % size];
  const reach = Math.min(radius + 2, size);
  for (let pass = 0; pass < 2; pass++) {
    for (let d = -reach; d <= reach; d++) {
      const n = (((middle + d) % size) + size) % size;
      before[n] = frame[n];
    }
    for (let d = -radius; d <= radius; d++) {
      const n = (((middle + d) % size) + size) % size;
      const mean = (at(n - 2) + at(n - 1) + at(n) + at(n + 1) + at(n + 2)) / 5;
      frame[n] = before[n] + 0.7 * 0.5 * (1 + Math.cos((Math.PI * d) / radius)) * (mean - before[n]);
    }
  }
};

export type Symmetry = 'off' | 'half' | 'mirror';

// the other half of the cycle from the half the pointer is in (`x` 0..1): ½ wave the half upside down (odd harmonics
// only), Mirror the half the other way round and upside down
export const symmetrize = (frame: Float32Array, x: number, symmetry: Symmetry) => {
  const size = frame.length;
  const half = size / 2;
  if (symmetry === 'half') {
    if (x < 0.5) for (let n = 0; n < half; n++) frame[n + half] = -frame[n];
    else for (let n = half; n < size; n++) frame[n - half] = -frame[n];
  } else if (symmetry === 'mirror') {
    if (x < 0.5) for (let n = 1; n < half; n++) frame[size - n] = -frame[n];
    else for (let n = 1; n < half; n++) frame[n] = -frame[size - n];
    frame[0] = 0;
    frame[half] = 0;
  }
};
