// The Warp of an oscillator (warp.rs of the core, measured: dsp/measurements/warp.json): the map of the phase each
// sample reads its frame at, by the mode (an index of WARP_MODES of the presets) and the knob (0..1). The same
// operations as the core in f32 (Math.fround after each), so the chart draws the frame the voices play: a spec holds
// them bit for bit through osc_warp of the perf build.
// - the bends, of d = 2φ - 1: w = 1/2 + (1 + a)/2 · d / ((1 - a) + 2a|d|) (a Möbius map of each half): Bend + a = 0.8k,
//   Bend - a = -0.8k, Bend +/- a = 0.8(1 - 2k)
// - PWM: w = φ / (1 - k) until it reaches 1, then 0 (the first sample of the frame held over the rest)
// - Quantize: w = round(φN)/N, the phase in N = 2 + 1022 (1 - k)⁵ steps a cycle, each read at its middle (the last
//   one, past N, wraps); off at 0. The voices smooth the jump of a step between two samples, the chart draws the steps
// - Sync: w = frac(kφ), the frame read k = 1 + 15x³ times a cycle (x the knob) from each restart; at 0 the frame as it
//   is. The voices run the slave (a knob that moves bends its phase until the note wraps), the chart draws the map of
//   the knob
// - PD of the other oscillator: w = φ + D (1 + PD_GAIN m), m the signal of the other oscillator, D = 8k⁴ cycles; no map
//   of the phase alone (`warpSample` leaves it), the chart draws a cycle under the frame of the other one (`pdFrame`)

export const WARP_OFF = 0;
export const WARP_BEND_UP = 1;
export const WARP_BEND_DOWN = 2;
export const WARP_BEND_BOTH = 3;
export const WARP_PWM = 4;
export const WARP_QUANTIZE = 5;
export const WARP_SYNC = 6;
export const WARP_PD_OSC = 7;

// seconds of the one-pole the voices read the knob through, its routes too (SMOOTHING of warp.rs: the chart draws the
// knob where its routes move it through it)
export const WARP_SMOOTHING = 0.0113;

// seconds of the one-pole the voices read the depth of PD through (PD_SMOOTHING of warp.rs)
export const PD_SMOOTHING = 0.0105;

// the gain of the signal of the other oscillator on the depth of PD (PD_GAIN of warp.rs)
export const PD_GAIN = 1.003125;

// the seconds of the one-pole of the knob of `mode`: none of Sync (its knob as it is: `smoothed` of warp.rs), of PD
// the one of its depth
export const warpSmoothing = (mode: number) =>
  mode === WARP_SYNC ? 0 : mode === WARP_PD_OSC ? PD_SMOOTHING : WARP_SMOOTHING;

// the largest slope of PWM: its knob at 1 - 2^-24 and over reads phase 0 at every sample
const PWM_MAX = 16777216;
// 2^24: the phase of a lane of PWM and Quantize in 2^-24 of a cycle (its top 24 bits)
const TOP = 16777216;
const CYCLE = 4294967296;
// 2^-30: 2a / 2^31 of a bend
const BEND_SCALE = 1 / 1073741824;
const f = Math.fround;

export const warpBends = (mode: number) =>
  mode === WARP_BEND_UP || mode === WARP_BEND_DOWN || mode === WARP_BEND_BOTH;

// the steps of Quantize a cycle at its knob k > 0: 2 + 1022 (1 - k)⁵, 1024 at 0+ to 2 at 1
export const quantizeSteps = (k: number) => {
  const x = 1 - k;
  return 2 + 1022 * (x * x * x * x * x);
};

// the ratio of Sync at its knob k > 0: 1 + 15k³, 1 at 0 (the frame as it is) to 16
export const syncRatio = (k: number) => 1 + 15 * (k * k * k);

// the depth of PD at its knob k: 8k⁴ cycles, 0 at 0 (`pd_depth` of warp.rs)
export const pdDepth = (k: number) => {
  const k2 = k * k;
  return 8 * (k2 * k2);
};

// the param of the map of `mode` at the knob: a of a bend (-0.8..0.8), the slope of PWM (1..PWM_MAX), the share of a
// step of Quantize (1/1024..1/2; 0 at 0, off), the ratio of Sync (1..16), the depth of PD (0..8), 0 of Off (a knob that
// isn't a number: 0)
export const warpParam = (mode: number, knob: number) => {
  const k = knob > 0 ? Math.min(knob, 1) : 0;
  switch (mode) {
    case WARP_BEND_UP:
      return 0.8 * k;
    case WARP_BEND_DOWN:
      return -0.8 * k;
    case WARP_BEND_BOTH:
      return 0.8 * (1 - 2 * k);
    case WARP_PWM:
      return 1 - k <= 1 / PWM_MAX ? PWM_MAX : 1 / (1 - k);
    case WARP_QUANTIZE:
      return k > 0 ? 1 / quantizeSteps(k) : 0;
    case WARP_SYNC:
      return syncRatio(k);
    case WARP_PD_OSC:
      return pdDepth(k);
    default:
      return 0;
  }
};

// whether the map leaves every phase as it is (the frame as without a warp)
export const warpNeutral = (mode: number, param: number) =>
  warpBends(mode) || mode === WARP_QUANTIZE || mode === WARP_PD_OSC
    ? param === 0
    : mode === WARP_PWM || mode === WARP_SYNC
      ? param === 1
      : true;

// the levels of a table (3 an octave) the pitch moves up by under the map: 3·log2 of its slope at the wrap of the
// frame (Bend - and PWM squeeze it, Bend + stretches it: none; nor Quantize, a step holds a phase; Sync reads the frame
// k times as fast)
export const warpLevels = (mode: number, param: number) => {
  const slope =
    warpBends(mode) && param < 0
      ? (1 - param) / (1 + param)
      : mode === WARP_PWM || mode === WARP_SYNC
        ? param
        : 1;
  return slope > 1 ? 3 * Math.log2(slope) : 0;
};

// f32 to i32 as wasm's i32.trunc_sat_f32_s: toward 0, saturated, NaN 0
const truncSat = (x: number) => (x !== x ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))));

// one phase (0.32: an integer 0..2^32 - 1) through the map of `mode` at its param: a bend at a, PWM at its slope,
// Quantize at the share of a step, Sync at its ratio, a lane of the core; PD none (the other oscillator moves it)
export const warpSample = (mode: number, param: number, phase: number) => {
  if (mode === WARP_PD_OSC) return phase;
  const p = f(param);
  if (warpBends(mode)) {
    const [h, g0, g1] = [f(1 + p), f(1 - p), f(p * BEND_SCALE)];
    const d = f((phase ^ 0x80000000) | 0);
    const q = f(f(d * h) / f(g0 + f(g1 * Math.abs(d))));
    return (truncSat(q) ^ 0x80000000) >>> 0;
  }
  if (mode === WARP_QUANTIZE) {
    // the phase in steps, the middle of its step, back in 2^-24 of a cycle (past N, the last step, it wraps)
    const r = f(p * TOP);
    const c = f(1 / r);
    const y = f(f(phase >>> 8) * c);
    const k = Math.floor(f(y + 0.5));
    return (truncSat(f(k * r)) << 8) >>> 0;
  }
  // (Sync: the phase × the ratio, its whole cycles dropped by the shift out of 32 bits)
  if (mode === WARP_SYNC) return (truncSat(f(f(phase >>> 8) * p)) << 8) >>> 0;
  const y = f(f(phase >>> 8) * p);
  return TOP > y ? (truncSat(y) << 8) >>> 0 : 0;
};

// the phase φ (a share of the cycle) through the map of `mode` at `knob`
export const warpPhase = (mode: number, knob: number, phi: number) => {
  const param = warpParam(mode, knob);
  if (warpNeutral(mode, param)) return phi;
  const phase = Math.floor((phi - Math.floor(phi)) * CYCLE) >>> 0;
  return warpSample(mode, param, phase) / CYCLE;
};

// a frame (one cycle) as the voices play it through the map of `mode` at `knob`, into `out` (as long as the frame):
// sample j at the warped phase of j / length, linear between the samples of the frame (the frame itself where the
// map is neutral)
export const warpFrame = (frame: ArrayLike<number>, mode: number, knob: number, out: Float64Array) => {
  const { length } = frame;
  const param = warpParam(mode, knob);
  if (warpNeutral(mode, param)) {
    for (let j = 0; j < length; j++) out[j] = frame[j];
    return out;
  }
  for (let j = 0; j < length; j++) {
    const x = (warpSample(mode, param, Math.floor((j / length) * CYCLE) >>> 0) / CYCLE) * length;
    const i = Math.min(length - 1, Math.floor(x));
    const a = frame[i];
    out[j] = a + (frame[(i + 1) % length] - a) * (x - i);
  }
  return out;
};

// a cycle `table` at `phase` (cycles: its whole ones dropped), linear between its samples
const readCycle = (table: ArrayLike<number>, phase: number) => {
  const x = (phase - Math.floor(phase)) * table.length;
  const i = Math.min(table.length - 1, Math.floor(x));
  const a = table[i];
  return a + (table[(i + 1) % table.length] - a) * (x - i);
};

// a frame (one cycle) under PD of the other oscillator at `knob`, into `out`: sample j read at φ + D (1 + PD_GAIN m),
// φ = j / length, m the frame of the other oscillator (as it plays: through its own warp) at `ratio` × φ (its pitch
// over this one's), both linear between their samples (no map of the phase alone: the frame itself where the depth
// is 0 or the other one has none)
export const pdFrame = (
  frame: ArrayLike<number>,
  other: ArrayLike<number>,
  ratio: number,
  knob: number,
  out: Float64Array
) => {
  const { length } = frame;
  const depth = warpParam(WARP_PD_OSC, knob);
  if (depth === 0 || other.length === 0) {
    for (let j = 0; j < length; j++) out[j] = frame[j];
    return out;
  }
  for (let j = 0; j < length; j++) {
    const phi = j / length;
    out[j] = readCycle(frame, phi + depth * (1 + PD_GAIN * readCycle(other, ratio * phi)));
  }
  return out;
};
