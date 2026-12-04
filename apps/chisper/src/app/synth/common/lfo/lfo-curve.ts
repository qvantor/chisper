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
// anchor between them. Times in seconds of the context, the frames of the voices at their rate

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
// the loopback point of Env (a share of the cycle) when there is none
export const NO_LOOPBACK = 1;

export type LfoShapeName = 'sine' | 'triangle' | 'saw-up' | 'saw-down' | 'square';
// x (share of the cycle, from 0 up), y (level 0..1), k (the curve of the segment to the next point: curveShape)
export type LfoPoints = readonly (readonly [number, number, number])[];

// at `time` (seconds) the cycle is at `phase` (0..1) and lasts `period` seconds from there on
export interface LfoAnchor {
  time: number;
  phase: number;
  period: number;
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
// knobs, its anchor, whether a new table comes with it, the loopback point of Env
export const lfoStateValues = ({
  mode,
  delay,
  rise,
  smooth,
  phase,
  loopback = NO_LOOPBACK,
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
];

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

// the Phase a route moved to (`value`: the knob and the sum of the routes): around the cycle, or (`onPass`: Env) a
// place on the pass within 0..1, past its end the pass over (moved_phase of lfo.rs)
export const movedPhase = (onPass: boolean, value: number) => (onPass ? clamp(value) : frac(value));

// a level of `table` at the share x of the cycle (0..1), linear between its points
export const tableLevel = (table: Float32Array, x: number) => {
  const position = x * LFO_TABLE_SIZE;
  const i = Math.min(Math.floor(position), LFO_TABLE_SIZE - 1);
  const f = position - i;
  return table[i] + (table[i + 1] - table[i]) * f;
};

const shapeLevel = (shape: LfoShapeName, x: number) => {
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

export const periodAt = (anchors: readonly LfoAnchor[], t: number) => anchorAt(anchors, t).period;

// a new period from t on: the anchor that keeps the phase there (no step)
export const nextAnchor = (anchors: readonly LfoAnchor[], t: number, period: number): LfoAnchor => ({
  time: t,
  phase: phaseAt(anchors, t),
  period,
});

// the loopback point of a state: within 0..1, not a number or 1 and over: none (loopback_of of the core)
const loopbackOf = (value: number) => (value >= 0 && value < 1 ? value : value < 0 ? 0 : NO_LOOPBACK);

// the anchors a clock keeps (the newest may be in the future)
export const LFO_ANCHORS = 4;
// the clock before any anchor: from 0 at the default period
export const FIRST_ANCHOR: LfoAnchor = { time: 0, phase: 0, period: 0.5 };

// the knobs of an LFO from `at` on: Phase glides from `from` to `to` by the shortest arc in LFO_GLIDE (Env in a
// line: across 0 the arc went through the end of its pass and ended it)
interface Knobs {
  mode: number;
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

const sineTable = () => lfoTable('sine');

// a shape of an LFO crossfaded in: from `at` on, `previous` (the shape it played at `at`) goes into `table` in
// LFO_GLIDE
interface Fade {
  previous: Float32Array;
  table: Float32Array;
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
  let fade: Fade = { previous: sine, table: sine, at: -Infinity };
  let pending: Fade | null = null;
  const buffers = [new Float32Array(LFO_TABLE_SIZE + 1), new Float32Array(LFO_TABLE_SIZE + 1)];
  let flat = false;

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
      if (anchor.time !== newest.time || anchor.phase !== newest.phase || anchor.period !== newest.period) {
        if (anchors.length === LFO_ANCHORS) anchors.shift();
        anchors.push({ ...anchor });
      }
      // (within 0..1 as the cores take it: Phase at its top, 1, is 0; Env played no pass at 1)
      const phase = frac(wire.phase);
      const from = instantly ? phase : knobsPhase(knobs(at), at);
      const set: Knobs = {
        mode: wire.mode,
        delay: wire.delay,
        rise: wire.rise,
        smooth: wire.smooth,
        loopback: loopbackOf(wire.loopback ?? NO_LOOPBACK),
        from,
        to: phase,
        arc: wire.mode === ENV ? phase - from : frac(phase - from + 0.5) - 0.5,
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
        if (instantly) {
          fade = { previous: table, table, at: -Infinity };
          pending = null;
        } else {
          if (pending) fade = pending;
          pending = { previous: mixAt(at), table, at };
        }
        flat = table.every((value) => value === table[0]);
      }
    },
    knobs,
    // the Phase knob at t
    phase: (t: number) => knobsPhase(knobs(t), t),
    clock: (t: number) => phaseAt(anchors, t),
    period: (t: number) => periodAt(anchors, t),
    cycles: (from: number, t: number) => cyclesBetween(anchors, from, t),
    shape,
    // a new shape crossfades in at t, or will after it
    fading: (t: number) => t < fade.at + LFO_GLIDE || (pending !== null && t < pending.at + LFO_GLIDE),
    // every level of its newest shape is the same
    get flat() {
      return flat;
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
// (free()) runs on the clock, its Delay and Rise passed, the pass of Env too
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
  // whose loopback is taken away on its loop: from the point that leaves the loop)
  const held = (knobs: Knobs) => knobs.mode === ENV && ended && !looping && knobs.loopback >= 1 && !noteless;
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

  // the level at frame `f`
  const point = (f: number, lfo: LfoGlobal, mods?: LfoMods | null) => {
    const t = f / sampleRate;
    const knobs = lfo.knobs(t);
    if (t >= restart) {
      start = restart;
      restart = Infinity;
      tD = Infinity;
      if (knobs.mode !== FREE) delta = 0;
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
    // (held: the phase a route of Rate adds goes on, as a loopback or another mode later reads it)
    if (held(knobs)) {
      last = f;
      return out;
    }
    const rise = mods?.rise ?? knobs.rise;
    const smooth = mods?.smooth ?? knobs.smooth;
    const phase = mods?.phase ?? lfo.phase(t);
    const clock = lfo.clock(t);
    const theta = noteless || knobs.mode === FREE ? clock + delta : clock - phaseD + delta;
    const c = lfo.shape(0, t);
    let x = c;
    position = 0;
    // Env out of its loop into its hold at this point (its loopback taken away)
    let settled = false;
    if (t >= tD) {
      const wasLooping = looping;
      position = env ? pass(lfo, t, clock, phase, knobs.loopback) : frac(theta + phase);
      const y = lfo.shape(position, t);
      // (the time its Rise is read at: of Env whose pass ended into its hold at this point, the end of the pass)
      const hold = held(knobs);
      settled = hold && wasLooping;
      const u = hold ? end : t;
      const r = rise > 0 ? Math.min(1, (u - tD) / rise) : 1;
      x = c + (y - c) * r;
    }
    // (Env whose pass is over at its first point, a point late, or at the point a switch into Env counts it from:
    // from where the pass ends, not from the left point or the level of the other mode, which its smoothing would
    // hold for ever; how far behind the smoothing of the pass was there is not known here. So out of its loop into
    // its hold: the level of the end, wherever the loop was)
    if (Number.isNaN(out) || (recount && ended) || settled) out = env && ended ? x : c;
    if (smooth > 0) {
      const frames = Number.isNaN(last) ? 0 : f - last;
      out += (x - out) * (1 - Math.exp(-(frames / (sampleRate * smooth))));
    } else out = x;
    last = f;
    return out;
  };

  return {
    // a note from frame `frame` (its envelopes)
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
    },
    // no note: on the clock, Delay and Rise passed (the fx without a note)
    free: () => {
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
    retrigger: (frame: number) => {
      restart = frame / sampleRate;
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
  };
};
