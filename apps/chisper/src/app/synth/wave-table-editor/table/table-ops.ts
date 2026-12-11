import { MAX_FRAMES } from '../../common/wavetable/wavetable-mipmap';
import { createHarmonics, fitFrame, FRAME_SIZE, Frame, frameOf, harmonicsOf, Harmonics } from './frame';

// what the strip and its menu do to the frames of a table: the frames are never changed, a copy of one is the same
// array (an edit of it later makes a new one), so these move references; the blends of Resize and Fill are new
// arrays. Each gives the frames, the selected ones after it (sorted) and the frame shown

export interface TableEdit {
  frames: Frame[];
  selected: number[];
  current: number;
}

// the indexes a..b
export const span = (a: number, b: number) => {
  const out: number[] = [];
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.push(i);
  return out;
};

// the place of the current frame in a block (0 when it is not in it)
const placeIn = (block: readonly number[], current: number) => Math.max(0, block.indexOf(current));

// copies of the frames of `block` into the gap before frame `slot` (slot = frames.length: at the end); null over
// MAX_FRAMES
export const copyFrames = (
  frames: readonly Frame[],
  block: readonly number[],
  slot: number,
  current: number
): TableEdit | null => {
  if (frames.length + block.length > MAX_FRAMES) return null;
  const out = frames.slice();
  out.splice(slot, 0, ...block.map((i) => frames[i]));
  return {
    frames: out,
    selected: span(slot, slot + block.length - 1),
    current: slot + placeIn(block, current),
  };
};

// whether `block` dropped into the gap before `slot` stays where it is: one run of frames and the gap at it
export const stays = (block: readonly number[], slot: number) => {
  const first = block[0];
  const last = block[block.length - 1];
  return last - first + 1 === block.length && slot >= first && slot <= last + 1;
};

// the place a block dropped before `slot` takes (where its first frame goes)
export const dropPlace = (block: readonly number[], slot: number, copy: boolean) =>
  copy ? slot : slot - block.filter((i) => i < slot).length;

// the frames of `block` moved into the gap before frame `slot`, one after the other in their order
export const moveFrames = (
  frames: readonly Frame[],
  block: readonly number[],
  slot: number,
  current: number
): TableEdit => {
  const moved = new Set(block);
  const rest = frames.filter((_, i) => !moved.has(i));
  const at = dropPlace(block, slot, false);
  const out = [...rest.slice(0, at), ...block.map((i) => frames[i]), ...rest.slice(at)];
  return { frames: out, selected: span(at, at + block.length - 1), current: at + placeIn(block, current) };
};

// the frames of `block` out; null for all of them (a table keeps one frame)
export const deleteFrames = (frames: readonly Frame[], block: readonly number[]): TableEdit | null => {
  if (block.length >= frames.length) return null;
  const gone = new Set(block);
  const out = frames.filter((_, i) => !gone.has(i));
  const current = Math.min(block[0], out.length - 1);
  return { frames: out, selected: [current], current };
};

// the order of the frames of `block` the other way round (each place keeps being selected)
export const reverseFrames = (
  frames: readonly Frame[],
  block: readonly number[],
  current: number
): TableEdit => {
  const out = frames.slice();
  const reversed = block.map((i) => frames[i]).reverse();
  block.forEach((i, j) => (out[i] = reversed[j]));
  const at = block.indexOf(current);
  return {
    frames: out,
    selected: block.slice(),
    current: at === -1 ? current : block[block.length - 1 - at],
  };
};

// a blend of two spectra into `out`: the levels in a line, the phases by the shortest arc (Fill, Resize)
export const blendHarmonics = (a: Harmonics, b: Harmonics, t: number, out: Harmonics) => {
  const top = Math.min(a.amp.length, b.amp.length, out.amp.length);
  for (let k = 0; k < top; k++) {
    out.amp[k] = a.amp[k] * (1 - t) + b.amp[k] * t;
    let turn = b.phase[k] - a.phase[k];
    turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
    out.phase[k] = a.phase[k] + turn * t;
  }
  return out;
};

// the spectra of the frames of a table read in their order (Resize reads most frames twice), each worked out once:
// the last two kept, their arrays reused
const spectra = () => {
  const kept: { index: number; harmonics: Harmonics }[] = [
    { index: -1, harmonics: createHarmonics() },
    { index: -1, harmonics: createHarmonics() },
  ];
  return (frames: readonly Frame[], i: number) => {
    const found = kept.find((entry) => entry.index === i);
    if (found) return found.harmonics;
    // the older of the two goes
    const entry = kept[0].index < kept[1].index ? kept[0] : kept[1];
    entry.index = i;
    harmonicsOf(frames[i], entry.harmonics);
    return entry.harmonics;
  };
};

// `count` frames at even places through the table, the first and the last where they were; one between two old ones
// their spectral blend; the current one the frame nearest the place of the one before
export const resizeTable = (frames: readonly Frame[], count: number, current: number): TableEdit => {
  const length = frames.length;
  const spectrumAt = spectra();
  const blend = createHarmonics();
  const out: Frame[] = [];
  for (let j = 0; j < count; j++) {
    const place = count > 1 ? (j * (length - 1)) / (count - 1) : 0;
    const i = Math.min(length - 1, Math.floor(place + 1e-9));
    const t = place - i;
    if (t < 1e-6 || i >= length - 1) out.push(frames[i]);
    else
      out.push(frameOf(blendHarmonics(spectrumAt(frames, i), spectrumAt(frames, i + 1), t, blend), Infinity));
  }
  const at = Math.min(count - 1, Math.round((current * (count - 1)) / Math.max(1, length - 1)));
  return { frames: out, selected: [at], current: at };
};

export type FillMode = 'spectral' | 'cross' | 'copies';

// `count` frames after the current one: Spectral and Crossfade between it and the next (its harmonics, its samples
// in a line: their levels between those of the two), Copies of it (the same array, as copyFrames); a blend over 0 dB
// back to −0.1 dB (`fitted`: whether one was); the new frames with the ends of the run selected. Null where it can't
// (no frame after it but for Copies, over MAX_FRAMES)
export const fillFrames = (
  frames: readonly Frame[],
  current: number,
  count: number,
  mode: FillMode
): (TableEdit & { fitted: boolean }) | null => {
  const a = frames[current];
  const b = frames[current + 1];
  const copies = mode === 'copies';
  if ((!b && !copies) || frames.length + count > MAX_FRAMES) return null;
  const added: Float32Array[] = [];
  if (copies) {
    const out = [
      ...frames.slice(0, current + 1),
      ...new Array<Frame>(count).fill(a),
      ...frames.slice(current + 1),
    ];
    return { frames: out, selected: span(current, current + count), current, fitted: false };
  }
  if (mode === 'cross') {
    for (let i = 1; i <= count; i++) {
      const t = i / (count + 1);
      const out = new Float32Array(FRAME_SIZE);
      for (let n = 0; n < FRAME_SIZE; n++) out[n] = a[n] * (1 - t) + b[n] * t;
      added.push(out);
    }
  } else {
    const from = harmonicsOf(a, createHarmonics());
    const to = harmonicsOf(b, createHarmonics());
    const blend = createHarmonics();
    for (let i = 1; i <= count; i++) added.push(frameOf(blendHarmonics(from, to, i / (count + 1), blend)));
  }
  // (each fitted: no `some`, which would stop at the first)
  const fitted = added.reduce((any, frame) => fitFrame(frame) || any, false);
  const out = [...frames.slice(0, current + 1), ...added, ...frames.slice(current + 1)];
  return { frames: out, selected: span(current, current + count + 1), current, fitted };
};
