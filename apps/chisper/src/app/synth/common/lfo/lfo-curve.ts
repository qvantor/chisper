import { curveShape } from '../envelope/envelope-curve';

// the LFOs LFO 1–4 as the voices, the chain and the main thread work them out, shared by them and the specs:
// no imports but the curve of the envelopes. The Rust voice (dsp/wavetable-osc/src/lfo.rs) does the same
// operations in the same order: a level of the TS at the points of the voice is the one of the core.
//
// An LFO is a cycle of its shape (a table of LFO_TABLE_SIZE + 1 levels 0..1, the last one the first: the levels
// are read linearly) repeated every period. Its clock (one per LFO, the anchors of the main thread: at `time`
// the cycle is at `phase` and lasts `period` from there) gives the phase every note shares; a note runs it from
// its start (the start of its envelopes): during Delay its level is the left point of the shape (the level at
// the start of the cycle), then Rise morphs the left point into the shape in its time (linear), and Smooth lags
// the result (one pole, its time constant in seconds). Retrig: the cycle starts at the end of the Delay of the
// note; free: the phase of the clock. Phase shifts the cycle (0..1, every mode). Env: one pass of the shape from
// the end of the Delay, from Phase to the end of the cycle, then its level at the end (the last level of its table)
// held as the pass left it, smoothed or not, a Rise not over yet as far as it went (nothing of it runs any more: so
// does the Audio Unit, lfo-env.json), or with a loopback point the part of the cycle from it to the end again and
// again; its Phase a place on the pass, not on a circle (a new one glides there in a line, a route moves it within
// 0..1: movedPhase). A note switched into Env from another mode reads its pass from its Delay as if it had played it
// all along (over: its end at once); the whole cycles between two points far apart are counted at the period of each
// anchor between them. S&H (the shape `random`, the laws of the reference: lfo-sh.spec): no table but a level a cycle,
// each a hash of the stream of the note (`lfoStream` of its seed, the main thread's) and of the number of the step
// (`stepValue`: the same bits everywhere, none drawn: the voice, the chain and the marks give the same), Smooth a
// glide to it of the raised cosine over a share of the cycle (the share of its travel), its table the left point (0)
// of Delay and Rise. Retrig counts its steps from the end of the Delay (Env plays as Retrig: a shape of Env crossfades
// with it on its pass, held as it was), on the clock (free, without a note) the whole cycles of the clock (`turns` of
// its anchor: a voice, the chain and the marks the same step whenever each began; free a retrigger leaves its steps and
// its stream as they go); its Phase unwrapped (across 0 its steps go on). Times in seconds of the context, the frames
// of the voices at their rate

export const LFO_TABLE_SIZE = 2048;
// seconds: a new Phase glides there by the shortest arc (of Env in a line), a new shape crossfades in
export const LFO_GLIDE = 0.01;
// seconds: a change of the knobs takes over this long after now (its message reaches the audio thread before)
export const LFO_LEAD = 0.01;
// seconds: the states of the LFOs go out at most this often (the first change at once, the last one after the
// pause): a shape dragged on the chart posts its table (8 KB) to five threads 50 times a second at most, and a new
// shape comes once the one before has crossfaded in (LFO_LEAD + LFO_GLIDE: none waits for it)
export const LFO_STATE_INTERVAL = LFO_LEAD + LFO_GLIDE;
// samples between the points an LFO is worked out at (the voice interpolates its routes between them)
export const LFO_SEGMENT = 32;
// the points a runner steps through to a later frame at most (0.34 s at 48 kHz): a tab hidden for minutes asks once
// for a frame far after its last point, the points before are skipped (its smoothing and the phase of a route of
// Rate from there)
const MAX_STEPS = 512;

export const RETRIG = 0;
export const FREE = 1;
export const ENV = 2;
// S&H: what its steps are counted on (none yet, the cycle from tD, on the clock its turns)
const NO_STEPS = 0;
const CYCLE = 1;
const TURNS = 2;
// the loopback point of Env (a share of the cycle) when there is none
export const NO_LOOPBACK = 1;

export type LfoShapeName = 'sine' | 'triangle' | 'saw-up' | 'saw-down' | 'square' | 'random';
// x (share of the cycle, from 0 up), y (level 0..1), k (the curve of the segment to the next point: curveShape)
export type LfoPoints = readonly (readonly [number, number, number])[];

// at `time` (seconds) the cycle is at `phase` (0..1) and lasts `period` seconds from there on; the whole cycles of the
// clock before it (none: 0; S&H without a note counts its steps by them)
export interface LfoAnchor {
  time: number;
  phase: number;
  period: number;
  turns?: number;
}

// an LFO as the main thread sends it to the engine node: its knobs, the newest anchor of its
// clock and its shape (only when it changed)
export interface LfoWire {
  // RETRIG, FREE or ENV
  mode: number;
  delay: number;
  rise: number;
  smooth: number;
  phase: number;
  // Env: the share of the cycle its pass goes back to at the end (absent or NO_LOOPBACK: none, it holds)
  loopback?: number;
  // S&H: its levels are steps of the stream of a note, its table (all 0, sent with it) the left point
  random?: boolean;
  anchor: LfoAnchor;
  table?: Float32Array;
}

// the LFOs from `at` (seconds of the context) on; `instantly`: there at once, no glide and no crossfade (a node
// made again)
export interface LfosState {
  at: number;
  instantly?: boolean;
  lfos: LfoWire[];
}

// the values of an LFO in the buffers of both halves of the core (LFO_STATE of chain-params.ts, STATE of lfo.rs): its
// knobs, its anchor, whether a new table comes with it, the loopback point of Env, whether it is S&H, the turns of the
// anchor
export const lfoStateValues = ({
  mode,
  delay,
  rise,
  smooth,
  phase,
  loopback = NO_LOOPBACK,
  random = false,
  anchor,
  table,
}: LfoWire) => [
  mode,
  delay,
  rise,
  smooth,
  phase,
  anchor.time,
  anchor.phase,
  anchor.period,
  table ? 1 : 0,
  loopback,
  random ? 1 : 0,
  anchor.turns ?? 0,
];

// S&H: the seconds of Smooth at its top (LFO_SMOOTH_MAX of the schema, which a worklet doesn't import): the share of
// the cycle its glide takes is the share of the travel of the knob (pow: smooth = top · share⁴)
export const LFO_SMOOTH_TOP = 0.5;
// the stream of the LFOs of no note (the fx and the marks without one)
export const NOTELESS_SEED = 0x2545f491;
const GOLDEN = 0x9e3779b9;
// (another odd constant: the stream of LFO 1 is not the next seed)
const STREAMS = 0x85ebca6b;
const STEP_LEVELS = 16777216;

// a hash of 32 bits (lowbias32: each bit of the input flips half of the output), in the u32 of the core (mix_bits of
// lfo.rs)
export const mixBits = (value: number) => {
  let x = value;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
};

// the seed of the LFOs of the n-th note of a synth (its numbers from 1) of the seed of a render (`seed`: none, 0, the
// same notes alike on every page; mixBits(0) is 0), of a note that starts its LFOs again after `seed`, and the stream
// of LFO `lfo` (0..3) of a seed
export const noteSeed = (n: number, seed = 0) => mixBits((Math.imul(n, GOLDEN) ^ mixBits(seed >>> 0)) >>> 0);
export const nextSeed = (seed: number) => mixBits((seed + GOLDEN) >>> 0);
export const lfoStream = (seed: number, lfo: number) => mixBits((seed + Math.imul(STREAMS, lfo + 1)) >>> 0);

// S&H: a step of a runner: its levels from and to, the share of the cycle of its glide, its number k and its stream
// (what a history of the steps tells one from another by)
export interface LfoStep {
  from: number;
  to: number;
  share: number;
  k: number;
  stream: number;
}

// S&H: the step of a runner before the end of its Delay (its level 0; k NaN: no step)
export const NO_STEP: LfoStep = Object.freeze({ from: 0, to: 0, share: 0, k: NaN, stream: 0 });

// S&H: the level of step k (a whole number, any sign, as ToInt32 takes it) of a stream: 24 bits of its hash, within
// 0..1 (exact in f32)
export const stepValue = (stream: number, k: number) => (mixBits(stream ^ mixBits(k)) >>> 8) / STEP_LEVELS;

// S&H: the share of the cycle the glide of Smooth takes (`smooth` its seconds: the share of its travel)
export const stepShare = (smooth: number) => Math.min(1, Math.sqrt(Math.sqrt(smooth / LFO_SMOOTH_TOP)));

// S&H: the level at the share x of a step from `from` to `to`: the raised cosine over `share` of it, then `to`
export const stepLevel = (from: number, to: number, x: number, share: number) =>
  x < share ? from + (to - from) * ((1 - Math.cos((Math.PI * x) / share)) / 2) : to;

// the LFOs as a state leaves them after `before` (null: none yet): the table of each kept from the states before
// (a node made later takes them all at once)
export const mergeLfos = (before: LfoWire[] | null, { lfos }: LfosState): LfoWire[] =>
  lfos.map((wire, i) => ({ ...wire, table: wire.table ?? before?.[i]?.table }));

// the LFOs a consumer takes (the engine node: its voices, its chain): every state merged (the table of each kept),
// sent on only while the consumer reads an LFO (`use`): a state is a message every audio thread deserializes (a
// table of 8 KB allocated there) and takes in, one that reads none gets none. Once it reads one it gets the LFOs as
// they are at once (instantly, before the message that gives it the route), then every state; a node made later
// starts with `initial`
export const createLfoFeed = (send: (state: LfosState) => void) => {
  let lfos: LfoWire[] | null = null;
  let used = false;
  const initial = (): LfosState | null => lfos && { at: 0, instantly: true, lfos };
  return {
    take: (state: LfosState) => {
      lfos = mergeLfos(lfos, state);
      if (used) send(state);
    },
    use: (reads: boolean) => {
      if (reads && !used) {
        const state = initial();
        if (state) send(state);
      }
      used = reads;
    },
    initial,
  };
};

// a state as an audio thread at `now` (seconds of the context: its next block) takes it: one that comes after its
// `at` (the thread renders ahead of currentTime by a device buffer, longer than LFO_LEAD on Windows and Android)
// from now on, so its Phase still glides and its shape still crossfades. Its anchors keep their times: the clock
// stays the one of the main thread (the voices, the fx and the marks in phase), a new period applies from its
// anchor on
export const lateState = (state: LfosState, now: number): LfosState =>
  state.instantly || state.at >= now ? state : { ...state, at: now };

// the knobs of an LFO moved by the routes of a note (the envelopes, the velocity), each in its units: Rate a
// frequency (Hz), the times seconds, Phase a share of the cycle; absent: the knob
export interface LfoMods {
  rate?: number;
  delay?: number;
  rise?: number;
  smooth?: number;
  phase?: number;
}

export const frac = (x: number) => x - Math.floor(x);

// within 0..1 (not a number: 0)
const clamp = (value: number) => (value > 1 ? 1 : value >= 0 ? value : 0);

// how a route moves the Phase of an LFO (phaseLaw of a global): around the cycle; a place on the pass of Env (within
// 0..1); as it goes, not wrapped (S&H while it has a share: its steps go on across 0, every runner the same step at the
// same sources, whatever points it saw)
export const AROUND = 0;
export const ON_PASS = 1;
export const UNWRAPPED = 2;
export type PhaseLaw = typeof AROUND | typeof ON_PASS | typeof UNWRAPPED;

// the Phase a route moved to (`value`: the knob and the sum of the routes) by a law: around the cycle, a place on the
// pass within 0..1 (ON_PASS: Env), past its end the pass over, or as it is (UNWRAPPED: S&H) (moved_phase of lfo.rs)
export const movedPhase = (law: PhaseLaw, value: number) =>
  law === UNWRAPPED ? value : law !== ON_PASS ? frac(value) : clamp(value);

// a level of `table` at the share x of the cycle (0..1), linear between its points
export const tableLevel = (table: Float32Array, x: number) => {
  const position = x * LFO_TABLE_SIZE;
  const i = Math.min(Math.floor(position), LFO_TABLE_SIZE - 1);
  const f = position - i;
  return table[i] + (table[i + 1] - table[i]) * f;
};

const shapeLevel = (shape: LfoShapeName, x: number) => {
  // (S&H: its steps are not of the table, the table is its left point)
  if (shape === 'random') return 0;
  if (shape === 'triangle') return 1 - Math.abs(1 - 2 * x);
  if (shape === 'saw-up') return x;
  if (shape === 'saw-down') return 1 - x;
  if (shape === 'square') return x < 0.5 ? 1 : 0;
  return (1 - Math.cos(2 * Math.PI * x)) / 2;
};

// the segment of points x is in: the one of the last point at or before it (the editor reads it too)
export const segmentAt = (points: LfoPoints, x: number) => {
  let j = 0;
  for (let i = 1; i < points.length; i++) if (points[i][0] <= x) j = i;
  return j;
};

// the end of segment j: the next point, of the last one the first one over the end of the cycle (at x 1)
export const segmentEnd = (points: LfoPoints, j: number): readonly [number, number, number?] =>
  j + 1 < points.length ? points[j + 1] : [1, points[0][1]];

// the level of points at x: its segment to the end of it, curved by its k (the editor reads it too: the level a
// point is added at)
export const pointsLevel = (points: LfoPoints, x: number) => {
  const j = segmentAt(points, x);
  const [x0, y0, k] = points[j];
  const [x1, y1] = segmentEnd(points, j);
  if (x1 <= x0) return y1;
  return y0 + (y1 - y0) * curveShape(k, (x - x0) / (x1 - x0));
};

// the share of the cycle the pass of Env goes back to: the x of its loopback point, an index of `points` (none, or
// a point at the end: NO_LOOPBACK)
export const loopbackX = (points: LfoPoints | undefined, loop: number | undefined) =>
  points && loop !== undefined && points[loop] ? Math.min(points[loop][0], NO_LOOPBACK) : NO_LOOPBACK;

// the level of a shape at the end of its cycle (as x comes to 1): of points the last one where it is at 1, else the
// first one (the last segment goes to it over the end of the cycle)
export const endLevel = (shape: LfoShapeName, points?: LfoPoints) => {
  if (!points || points.length < 2) return clamp(shapeLevel(shape, 1));
  const last = points[points.length - 1];
  return clamp(last[0] >= 1 ? last[1] : points[0][1]);
};

// the table of a shape, of points of its own when there are (before the shape): `size` levels of the cycle and the
// first one again, or in Env (`env`) the level at its end (the chart takes fewer: every 8th level of the table, the
// same values)
export const lfoTable = (shape: LfoShapeName, points?: LfoPoints, size = LFO_TABLE_SIZE, env = false) => {
  const table = new Float32Array(size + 1);
  for (let i = 0; i < size; i++) {
    const x = i / size;
    table[i] = clamp(points && points.length >= 2 ? pointsLevel(points, x) : shapeLevel(shape, x));
  }
  table[size] = env ? endLevel(shape, points) : table[0];
  return table;
};

// a cycle of any length (a frame of a wave…) as a table: read linearly around the cycle, within 0..1 (not a
// number: 0)
export const lfoTableFrom = (samples: ArrayLike<number>) => {
  const table = new Float32Array(LFO_TABLE_SIZE + 1);
  const n = samples.length;
  if (n === 0) return table;
  const level = (j: number) => (Number.isNaN(samples[j]) ? 0 : clamp(samples[j]));
  for (let i = 0; i < LFO_TABLE_SIZE; i++) {
    const position = (i * n) / LFO_TABLE_SIZE;
    const j = Math.floor(position);
    const f = position - j;
    const a = level(j);
    table[i] = a + (level((j + 1) % n) - a) * f;
  }
  table[LFO_TABLE_SIZE] = table[0];
  return table;
};

// the index of the anchor of the clock at t: the last one at or before it (the oldest one before them all)
const anchorIndex = (anchors: readonly LfoAnchor[], t: number) => {
  let k = 0;
  for (let i = 1; i < anchors.length; i++) if (anchors[i].time <= t) k = i;
  return k;
};

const anchorAt = (anchors: readonly LfoAnchor[], t: number) => anchors[anchorIndex(anchors, t)];

// the cycles of the clock from `from` to t (from ≤ t), each anchor's time at its period, as phaseAt reads them: the
// wraps of a gap between two points of a runner, where a Rate or a tempo may have changed (cycles of lfo.rs)
const cyclesBetween = (anchors: readonly LfoAnchor[], from: number, t: number) => {
  let s = from;
  let sum = 0;
  for (;;) {
    const k = anchorIndex(anchors, s);
    // (the anchors after the one at s start after it: the next to take over is the first of them)
    let end = t;
    for (let i = k + 1; i < anchors.length; i++) end = Math.min(end, anchors[i].time);
    sum += (end - s) / anchors[k].period;
    if (end >= t) return sum;
    s = end;
  }
};

// the phase of the clock at t (seconds)
export const phaseAt = (anchors: readonly LfoAnchor[], t: number) => {
  const { time, phase, period } = anchorAt(anchors, t);
  return frac(phase + (t - time) / period);
};

// the whole cycles of the clock at t: the turns of its anchor and those since (turns of lfo.rs)
export const turnsAt = (anchors: readonly LfoAnchor[], t: number) => {
  const { time, phase, period, turns = 0 } = anchorAt(anchors, t);
  return turns + Math.floor(phase + (t - time) / period);
};

export const periodAt = (anchors: readonly LfoAnchor[], t: number) => anchorAt(anchors, t).period;

// a new period from t on: the anchor that keeps the phase there (no step) and the turns
export const nextAnchor = (anchors: readonly LfoAnchor[], t: number, period: number): LfoAnchor => ({
  time: t,
  phase: phaseAt(anchors, t),
  period,
  turns: turnsAt(anchors, t),
});

// the loopback point of a state: within 0..1, not a number or 1 and over: none (loopback_of of the core)
const loopbackOf = (value: number) => (value >= 0 && value < 1 ? value : value < 0 ? 0 : NO_LOOPBACK);

// the anchors a clock keeps (the newest may be in the future)
export const LFO_ANCHORS = 4;
// the clock before any anchor: from 0 at the default period
export const FIRST_ANCHOR: LfoAnchor = { time: 0, phase: 0, period: 0.5, turns: 0 };

// the knobs of an LFO from `at` on: Phase glides from `from` to `to` by the shortest arc in LFO_GLIDE (Env in a
// line: across 0 the arc went through the end of its pass and ended it; S&H too while it has a share: its knob never
// wraps, its steps are the knob's)
interface Knobs {
  // (S&H plays Env as Retrig: its steps from tD, its Phase around the cycle; a shape of Env it crossfades with on its
  // pass)
  mode: number;
  // S&H
  random: boolean;
  delay: number;
  rise: number;
  smooth: number;
  loopback: number;
  from: number;
  to: number;
  arc: number;
  at: number;
}

const knobsPhase = ({ from, to, arc, at }: Knobs, t: number) => {
  if (t >= at + LFO_GLIDE) return to;
  if (t <= at) return from;
  return frac(from + arc * ((t - at) / LFO_GLIDE));
};

// its Phase is a place on the pass of Env (a route moves it within 0..1: movedPhase), not around the cycle (on_pass of
// lfo.rs)
export const onPass = ({ mode, random }: Pick<Knobs, 'mode' | 'random'>) => mode === ENV && !random;

const sineTable = () => lfoTable('sine');

// a shape of an LFO crossfaded in: from `at` on, `previous` (the shape it played at `at`) goes into `table` in
// LFO_GLIDE; the share of S&H in each (1: S&H, between them a mix)
interface Fade {
  previous: Float32Array;
  table: Float32Array;
  previousRandom: number;
  random: number;
  at: number;
}

const weightOf = ({ at }: Fade, t: number) => (t >= at + LFO_GLIDE ? 1 : t <= at ? 0 : (t - at) / LFO_GLIDE);

// an LFO the voices of a node (or the chain, or the main thread) share: its clock, its knobs (those of a
// state from its `at` on, the ones before until then) and its shape (crossfaded into a new one in LFO_GLIDE from
// `at`: the shape at `at` and the new one; until `at` the crossfade before goes on, so a shape to come waits
// (`pending`); a third one meanwhile takes the one waiting as played from now on). The tables come from the
// states (never written), the mixes a crossfade starts from are baked into two buffers of its own: nothing is
// allocated by a state (the audio threads take them)
export const createLfoGlobal = () => {
  const anchors: LfoAnchor[] = [FIRST_ANCHOR];
  let current: Knobs = {
    mode: RETRIG,
    random: false,
    delay: 0,
    rise: 0,
    smooth: 0,
    loopback: NO_LOOPBACK,
    from: 0,
    to: 0,
    arc: 0,
    at: -Infinity,
  };
  let next: Knobs | null = null;
  const sine = sineTable();
  let fade: Fade = { previous: sine, table: sine, previousRandom: 0, random: 0, at: -Infinity };
  let pending: Fade | null = null;
  const buffers = [new Float32Array(LFO_TABLE_SIZE + 1), new Float32Array(LFO_TABLE_SIZE + 1)];
  let flat = false;
  // the time from which on S&H has no share (Infinity: the newest shape is S&H; -Infinity: none ever): its steps are
  // worked out only before it
  let randomUntil = -Infinity;

  const knobs = (t: number) => (next && t >= next.at ? next : current);
  // the crossfade playing at t
  const fadeAt = (t: number) => (pending && t >= pending.at ? pending : fade);
  const shape = (x: number, t: number) => {
    const playing = fadeAt(t);
    const w = weightOf(playing, t);
    if (w === 1) return tableLevel(playing.table, x);
    const a = tableLevel(playing.previous, x);
    return a + (tableLevel(playing.table, x) - a) * w;
  };
  // the share of S&H at t
  const random = (t: number) => {
    const playing = fadeAt(t);
    const w = weightOf(playing, t);
    if (w === 1) return playing.random;
    return playing.previousRandom + (playing.random - playing.previousRandom) * w;
  };
  // the shape at `at` (the mix of the crossfade playing then), into a buffer no crossfade reads
  const mixAt = (at: number): Float32Array => {
    const w = weightOf(fade, at);
    if (w === 1) return fade.table;
    const mix = buffers[0] === fade.previous ? buffers[1] : buffers[0];
    for (let i = 0; i < mix.length; i++) mix[i] = fade.previous[i] + (fade.table[i] - fade.previous[i]) * w;
    return mix;
  };

  return {
    // the state of the LFO from `at` on
    set: (at: number, wire: LfoWire, instantly = false) => {
      const { anchor } = wire;
      const newest = anchors[anchors.length - 1];
      if (
        anchor.time !== newest.time ||
        anchor.phase !== newest.phase ||
        anchor.period !== newest.period ||
        (anchor.turns ?? 0) !== (newest.turns ?? 0)
      ) {
        if (anchors.length === LFO_ANCHORS) anchors.shift();
        anchors.push({ ...anchor });
      }
      // (within 0..1 as the cores take it: Phase at its top, 1, is 0; Env played no pass at 1)
      const phase = frac(wire.phase);
      const from = instantly ? phase : knobsPhase(knobs(at), at);
      const isRandom = wire.random === true;
      const { mode } = wire;
      const set: Knobs = {
        mode,
        random: isRandom,
        delay: wire.delay,
        rise: wire.rise,
        smooth: wire.smooth,
        loopback: loopbackOf(wire.loopback ?? NO_LOOPBACK),
        from,
        to: phase,
        // (S&H, or one that has a share at `at` or later: in a line, its steps the knob's)
        arc: mode === ENV || isRandom || randomUntil > at ? phase - from : frac(phase - from + 0.5) - 0.5,
        at,
      };
      if (instantly) {
        current = set;
        next = null;
      } else {
        if (next && next.at <= at) current = next;
        next = set;
      }
      const { table } = wire;
      if (table) {
        const share = isRandom ? 1 : 0;
        if (instantly) {
          fade = { previous: table, table, previousRandom: share, random: share, at: -Infinity };
          pending = null;
        } else {
          if (pending) fade = pending;
          pending = { previous: mixAt(at), table, previousRandom: random(at), random: share, at };
        }
        // (S&H moves on a table of one level)
        flat = !isRandom && table.every((value) => value === table[0]);
        // (a crossfade with a share of S&H in it: until its end; the newest shape S&H: for ever)
        if ((pending ?? fade).random !== 0) randomUntil = Infinity;
        else {
          randomUntil = -Infinity;
          for (const slot of [fade, pending])
            if (slot && (slot.random !== 0 || slot.previousRandom !== 0))
              randomUntil = Math.max(randomUntil, slot.at + LFO_GLIDE);
        }
      }
    },
    knobs,
    // the Phase knob at t
    phase: (t: number) => knobsPhase(knobs(t), t),
    clock: (t: number) => phaseAt(anchors, t),
    // the whole cycles of the clock at t (S&H without a note)
    turns: (t: number) => turnsAt(anchors, t),
    period: (t: number) => periodAt(anchors, t),
    cycles: (from: number, t: number) => cyclesBetween(anchors, from, t),
    shape,
    random,
    // how a route moves its Phase at t (movedPhase): as it goes while S&H plays (its knobs, or a share of it in a
    // crossfade: no wrap where it fades out), else a place on the pass of Env or around the cycle (phase_law)
    phaseLaw: (t: number): PhaseLaw => {
      const set = knobs(t);
      if (set.random || (randomUntil > t && random(t) > 0)) return UNWRAPPED;
      return onPass(set) ? ON_PASS : AROUND;
    },
    // a new shape crossfades in at t, or will after it
    fading: (t: number) => t < fade.at + LFO_GLIDE || (pending !== null && t < pending.at + LFO_GLIDE),
    // every level of its newest shape is the same
    get flat() {
      return flat;
    },
    get randomUntil() {
      return randomUntil;
    },
    get pending() {
      return next;
    },
    // the time the newest shape crossfades in from
    get fadeAt() {
      return pending ? pending.at : fade.at;
    },
    get anchors(): readonly LfoAnchor[] {
      return anchors;
    },
  };
};
export type LfoGlobal = ReturnType<typeof createLfoGlobal>;

// a note runs an LFO: from `start` (seconds of the context: the start of its envelopes), its level worked out at
// points (frames at `sampleRate`) as the voice does: the end of the Delay (tD, at the first point past it: the
// end itself, or the point before it when a route moved it there), the phase of the clock there (Retrig starts
// there), the phase the routes of Rate add (δ: ∫ the frequency they move it to - the knob's, from tD), the
// smoothed level; Env its pass (its cycles from tD counted at its points as the phase of the clock from there
// wraps, the pass over, then held; after a point of another mode counted from tD again). retrigger() starts it again at a frame (mono: the envelopes start again there):
// the Delay and Rise again, Retrig its phase too, Env its pass, the smoothing goes on. A runner without a note
// (free()) runs on the clock, its Delay and Rise passed, the pass of Env too. S&H: the steps of its stream (seed()),
// counted as the pass of Env is (from tD), on the clock (free, without a note) its turns, the stream a retrigger brings
// from there in Retrig
export const createLfoRunner = (sampleRate: number) => {
  let start = 0;
  let restart = Infinity;
  let tD = Infinity;
  let phaseD = 0;
  let delta = 0;
  let out = NaN;
  // the frame of the last point (NaN: none yet)
  let last = NaN;
  let noteless = false;
  // Env: the whole cycles since tD, the phase of the clock from tD at the last point, the pass over
  let turns = 0;
  let wrap = 0;
  let ended = false;
  // Env: the share of the pass at the last point that counted it (not bounded by 0; NaN: none since tD) and the time
  // the pass ended, its Rise frozen there (the point that tells may come a gap, a first point late, a switch after it)
  let share = NaN;
  let end = NaN;
  // Env: the time of the last point that counted the pass (-Infinity: none since tD; the points of a hold count
  // nothing, a loopback after them counts the cycles from there) and whether it read the loop (a hold after it, its
  // loopback taken away, starts at the level of the end, as a runner from tD holds it)
  let passAt = -Infinity;
  let looping = false;
  // Env at the last point (or none yet): its pass counted up to it
  let counted = true;
  // the share of the cycle of the last point (the left point before tD)
  let position = 0;
  // S&H: the stream of the note, the one a retrigger brings; what its steps are counted on (NO_STEPS: from tD again at
  // the next point, CYCLE: the cycle from tD, TURNS: on the clock its turns), the whole cycles counted, the phase at
  // the last point that counted them and its time; the last step, its levels from and to, the share of its glide
  let stream = 0;
  let nextStream = 0;
  let counting = NO_STEPS;
  let stepTurns = 0;
  let stepWrap = 0;
  let stepAt = 0;
  let stepK = NaN;
  let stepFrom = 0;
  let stepTo = 0;
  let glide = 0;

  // S&H: its steps from tD again, of a stream (a note; a retrigger in Retrig)
  const restep = (next: number) => {
    stream = next;
    nextStream = next;
    counting = NO_STEPS;
    stepK = NaN;
  };

  // Env: its pass from tD again (a note, a retrigger, Env after a point of another mode)
  const again = () => {
    turns = 0;
    wrap = 0;
    ended = false;
    share = NaN;
    end = NaN;
    passAt = -Infinity;
    looping = false;
  };

  // Env of a note whose pass is over without a loopback: its level held as the pass left it, nothing of it runs (one
  // whose loopback is taken away on its loop: from the point that leaves the loop); not while S&H has a share
  // (`random`: its steps go on)
  const held = (knobs: Knobs, random: number) =>
    knobs.mode === ENV && ended && !looping && knobs.loopback >= 1 && !noteless && random === 0;
  // Env: the share of the cycle read at t (past tD; its cycles from the last point that counted them, tD at the first:
  // the points of a hold count none): from Phase on to the end of the cycle once, then the end (1), or from the
  // loopback point to the end again and again; without a note the loop by the phase of the clock alone, a whole number
  // of loops a cycle of the clock, the nearest to as many as a note plays (pass of lfo.rs)
  const pass = (lfo: LfoGlobal, t: number, clock: number, phase: number, loopback: number) => {
    if (ended && loopback >= 1) {
      looping = false;
      return 1;
    }
    const length = 1 - loopback;
    if (noteless) {
      const loops = Math.max(1, Math.round(1 / length));
      return loopback + length * frac(loops * (clock + delta + phase));
    }
    const w = frac(clock - phaseD);
    // the wraps since the last point that counted them (or tD): the cycles between them less what the phase moved, a
    // whole number (points a period apart or more: after a hidden tab `at` skips points, a first point late, a
    // loopback after a hold; at the period of each anchor between them)
    const from = passAt >= tD ? passAt : tD;
    turns += Math.round(lfo.cycles(from, t) - w + wrap);
    wrap = w;
    passAt = t;
    const s = turns + w + delta + phase;
    const p = Math.max(0, s);
    if (p >= 1 && !ended) {
      ended = true;
      // its time: between the point before (tD at the first, the share of its Phase there) and this one by the
      // shares of the pass (one period and one Rate between them: exact)
      const before = Number.isNaN(share) ? phase : share;
      end = before < 1 ? from + (t - from) * ((1 - before) / (s - before)) : from;
    }
    share = s;
    if (!ended) return p;
    if (loopback >= 1) return 1;
    looping = true;
    const q = p - 1;
    return Math.max(loopback, loopback + (q - length * Math.floor(q / length)));
  };

  // S&H: its level at t (past tD), the share x of its step its position: Retrig (Env as it) the whole cycles counted
  // at the points as the pass of Env counts them, from tD, from the last point that counted them (a point of another
  // shape leaves them as they are: they go on from there); on the clock (free, without a note: `onClock`) the turns of
  // the clock (its anchor's: every runner the same step whenever it began, a voice from its note, the chain from a
  // start again of it, the marks); the phase a route of Rate adds and Phase as its routes move it (UNWRAPPED: across
  // 0 neither a step back nor one more, the same step in every runner at the same sources, whatever points it saw);
  // the levels of the step and of the one before (one hash a step), the glide of Smooth between them (step of lfo.rs)
  const step = (
    lfo: LfoGlobal,
    t: number,
    clock: number,
    phase: number,
    onClock: boolean,
    smooth: number
  ) => {
    const kind = onClock ? TURNS : CYCLE;
    const w = onClock ? clock : frac(clock - phaseD);
    if (counting !== kind) {
      counting = kind;
      stepTurns = 0;
      stepAt = tD;
      stepWrap = 0;
    }
    if (onClock) stepTurns = lfo.turns(t);
    else {
      stepTurns += Math.round(lfo.cycles(stepAt, t) - w + stepWrap);
      stepWrap = w;
      stepAt = t;
    }
    const u = stepTurns + w + delta + phase;
    const k = Math.floor(u);
    if (k !== stepK) {
      stepFrom = k === stepK + 1 ? stepTo : stepValue(stream, k - 1);
      stepTo = stepValue(stream, k);
      stepK = k;
    }
    const x = u - k;
    position = x;
    glide = stepShare(smooth);
    return stepLevel(stepFrom, stepTo, x, glide);
  };

  // the level at frame `f`
  const point = (f: number, lfo: LfoGlobal, mods?: LfoMods | null) => {
    const t = f / sampleRate;
    const knobs = lfo.knobs(t);
    if (t >= restart) {
      start = restart;
      restart = Infinity;
      tD = Infinity;
      if (knobs.mode !== FREE) {
        delta = 0;
        restep(nextStream);
      }
      again();
    }
    // (Env after a point of another mode, a state that switched it on a note: its pass from tD again, as if it had
    // played it all along)
    const env = knobs.mode === ENV;
    const recount = env && !counted && !noteless;
    counted = env;
    if (recount) again();
    const delay = mods?.delay ?? knobs.delay;
    const previous = last / sampleRate;
    if (tD === Infinity && t - start >= delay) {
      tD = Math.max(start + delay, previous >= start ? previous : start);
      phaseD = lfo.clock(tD);
    }
    // (from the point before, not before tD; at the first point from tD: a runner that starts late runs as if it
    // had all along, at the frequency of then. A free runner has no tD, -Infinity: its first point has no point
    // before it either, it adds nothing)
    if (tD !== Infinity && mods?.rate !== undefined) {
      const from = previous > tD ? previous : tD;
      if (Number.isFinite(from)) delta += (mods.rate - 1 / lfo.period(t)) * (t - from);
    }
    // the share of S&H (none out of a crossfade with it), whether it had one at the point before (a hold of Env it
    // leaves takes the level of its end at the first point without it)
    const since = previous < t ? previous : t;
    const random = lfo.randomUntil > since ? lfo.random(t) : 0;
    const left = lfo.randomUntil > since && lfo.random(previous) > 0;
    // (held: the phase a route of Rate adds goes on, as a loopback or another mode later reads it)
    if (held(knobs, random) && !left) {
      last = f;
      return out;
    }
    const rise = mods?.rise ?? knobs.rise;
    const smooth = mods?.smooth ?? knobs.smooth;
    const phase = mods?.phase ?? lfo.phase(t);
    // (while S&H plays a route moves Phase as it goes, its steps read it so: the shapes and the pass of Env read it
    // where the law of its knobs puts it; else it is there already)
    const placed = knobs.random || random > 0 ? movedPhase(onPass(knobs) ? ON_PASS : AROUND, phase) : phase;
    const clock = lfo.clock(t);
    const onClock = noteless || knobs.mode === FREE;
    const theta = onClock ? clock + delta : clock - phaseD + delta;
    const c = lfo.shape(0, t);
    let x = c;
    position = 0;
    // Env out of its loop into its hold at this point (its loopback taken away)
    let settled = false;
    if (t >= tD) {
      const wasLooping = looping;
      position = env ? pass(lfo, t, clock, placed, knobs.loopback) : frac(theta + placed);
      // (the time its Rise is read at: of Env whose pass ended into its hold at this point, the end of the pass; of a
      // shape that crossfades with S&H too, its Rise as far as it went)
      const hold = held(knobs, 0);
      settled = hold && (wasLooping || left) && random === 0;
      const u = hold ? end : t;
      const r = rise > 0 ? Math.min(1, (u - tD) / rise) : 1;
      if (random > 0) {
        // (S&H alone reads no table: its table is 0; its Rise from tD, as Retrig plays it)
        const y = random === 1 ? 0 : lfo.shape(position, t);
        const level = step(lfo, t, clock, phase, onClock, smooth);
        const rising = rise > 0 ? Math.min(1, (t - tD) / rise) : 1;
        x = c + (y - c) * r + random * level * rising;
      } else {
        const y = lfo.shape(position, t);
        x = c + (y - c) * r;
      }
    }
    // (Env whose pass is over at its first point, a point late, or at the point a switch into Env counts it from:
    // from where the pass ends, not from the left point or the level of the other mode, which its smoothing would
    // hold for ever; how far behind the smoothing of the pass was there is not known here. So out of its loop into
    // its hold: the level of the end, wherever the loop was)
    if (Number.isNaN(out) || (recount && ended) || settled) out = env && ended ? x : c;
    // (S&H has no lag: in a crossfade with it the lag of the other shape lets go as its share comes in, and takes hold
    // as it goes, no jump)
    if (smooth > 0 && random < 1) {
      const frames = Number.isNaN(last) ? 0 : f - last;
      let k = 1 - Math.exp(-(frames / (sampleRate * smooth)));
      if (random > 0) k += (1 - k) * random;
      out += (x - out) * k;
    } else out = x;
    last = f;
    return out;
  };

  return {
    // a note from frame `frame` (its envelopes), of the stream it has (seed())
    start: (frame: number) => {
      start = frame / sampleRate;
      restart = Infinity;
      tD = Infinity;
      delta = 0;
      out = NaN;
      last = NaN;
      noteless = false;
      again();
      counted = true;
      restep(stream);
    },
    // S&H: the stream of its steps from now on (a note, the last one at the same start: their steps are counted
    // alike). The stream a retrigger brought already is no other one (free keeps its own after it, retrig takes it at
    // its time: a release of that note, sent with its seed again, changes neither)
    seed: (next: number) => {
      if (next === nextStream) return;
      stream = next;
      nextStream = next;
      stepK = NaN;
    },
    // no note: on the clock, Delay and Rise passed (the fx without a note), S&H on `stream` (lfoStream of
    // NOTELESS_SEED)
    free: (stream: number) => {
      restep(stream);
      start = -Infinity;
      restart = Infinity;
      tD = -Infinity;
      phaseD = 0;
      delta = 0;
      out = NaN;
      last = NaN;
      noteless = true;
      again();
      ended = true;
      counted = true;
    },
    // S&H: Retrig takes `next` (the stream of the note again) there
    retrigger: (frame: number, next = nextStream) => {
      restart = frame / sampleRate;
      nextStream = next;
    },
    point,
    // the level at frame `frame` (fractional: the main thread), worked out from the last point on in steps of
    // LFO_SEGMENT at most; a frame before the last point gives the level there
    at: (frame: number, lfo: LfoGlobal, mods?: (t: number) => LfoMods | null) => {
      if (!Number.isNaN(last)) {
        if (frame <= last) return out;
        const from = Math.max(last + LFO_SEGMENT, frame - MAX_STEPS * LFO_SEGMENT);
        for (let f = from; f < frame; f += LFO_SEGMENT) point(f, lfo, mods?.(f / sampleRate));
      }
      return point(frame, lfo, mods?.(frame / sampleRate));
    },
    get started() {
      return !Number.isNaN(last);
    },
    get position() {
      return position;
    },
    // S&H: the step of the last point (its levels from and to, the share of the cycle of its glide, its number and
    // stream); before the end of its Delay (a note, a start again) none: the level is 0 there, not the step of the note
    // before
    get step(): LfoStep {
      return last / sampleRate >= tD
        ? { from: stepFrom, to: stepTo, share: glide, k: stepK, stream }
        : NO_STEP;
    },
  };
};
