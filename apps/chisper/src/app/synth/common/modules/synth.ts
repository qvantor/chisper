import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  map,
  Observable,
  pairwise,
  skip,
  skipWhile,
  startWith,
  Subject,
  throttleTime,
} from 'rxjs';
import { isEqual, pick } from 'lodash';
import { Note } from '@chisper/ui-kit';
import { PrimitiveBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import {
  ENVELOPE_TIME_STAGES,
  ENVELOPES,
  isNoteDiagonal,
  MOD_SOURCES,
  PITCH_BEND_DEFAULT,
  PITCH_BEND_MAX,
} from '@chisper/preset-schema';
import { getFq, noteToMidi, noteToString } from '../../services';
import { urlSnapshotPlugin } from '../../../app';
import { featureUsed } from '../../../common/services/analytics';
import type {
  KnobsModule,
  VoiceFilterOptions,
  VoiceModuleKnobs,
  VoiceNoiseOptions,
  VoiceNote,
  VoiceOscOptions,
  VoiceRoute,
  VoiceStartedMessage,
  VoiceSubOptions,
  VoiceVelocity,
} from '../wavetable/voice-options';
import { KILL_FADE } from '../wavetable/voice-options';
import type { ParamAutomation, VoiceHandle, WavetableEngine } from '../wavetable/wavetable-engine';
import { after, SynthClock } from '../clock/synth-clock';
import { NOTE_SOURCE } from '../chain/chain-params';
import { attackRise, EnvelopeParams, envelopeValue } from '../envelope/envelope-curve';
import { nextSeed, noteSeed } from '../lfo/lfo-curve';
import { noteCurveLevel, noteX } from '../envelope/note-curve';
import { velocityAmp, velocityLevel, velocityShare } from '../envelope/velocity';
import {
  filterTargetScale,
  MOD_TARGETS,
  ModScale,
  ModTarget,
  movesLfoKnob,
  PITCH_KNOB_CENTS,
  PitchKnob,
  routeAmount,
} from '../modulation/modulation-targets';
import type { FilterModule } from '../../filter/modules/filter';
import type { FxNote } from '../../fx/effects/fx-modulation';
import {
  HELD_AGAIN_GATE,
  HELD_GATE,
  OSC_PARAMS,
  OscParam,
  oscParamName,
  RELEASE_GATE,
  RELEASE_LEAD,
  releaseStart,
  VoiceParam,
} from '../wavetable/wavetable-osc-params';
import { noteLfosOf } from '../../modulation/note-lfos';
import { Glide, glideFrom, glideLinear, glideShare, glideValue, scheduleGlide, steady } from './glide';
import {
  DEFAULT_VELOCITY,
  InputControllerModule,
  NoteSource,
  noteOfKey,
  sourceKey,
} from './input-controller';
import { Envelopes, envelopeSeconds, EnvelopesModule, VelocityKnobs } from './envelopes';
import type { LfoModule, LfoRanges } from './lfos';
import { MacroMove, ModRoute, ModulationModule } from './modulation';
import type { NoiseModel, NoiseModule } from './noise';
import type { SubModel, SubModule } from './sub';
import { OscillatorModel, OscillatorModule } from './oscillator';
import type { SoundCoreModule } from './synth-core';
import type { TransportModule } from './transport';

interface Deps {
  synthCore: SoundCoreModule;
  transport: TransportModule;
  inputController: InputControllerModule;
  envelopes: EnvelopesModule;
  lfo: LfoModule;
  modulation: ModulationModule;
  oscillator: [OscillatorModule, OscillatorModule];
  noise: NoiseModule;
  sub: SubModule;
  filter: FilterModule;
}

// a traced voice has started (the perf test hook times the notes): its note and the frames it was scheduled
// and started at. Voices are traced only while $voiceStarts of the model is observed
export interface VoiceStart {
  note: string;
  scheduled: number;
  started: number;
}

// seconds: the time constant a knob glides to its value on a playing note with (95% in 10 ms), it is set
// exactly after SETTLE of them (the param is constant again, the voice reads its mix table)
const SMOOTHING = 0.0033;
const SETTLE = 6;

// milliseconds: the engine node takes the pitch bend at most this often (MIDI sends hundreds of messages a
// second), the first value at once, the last one after the pause
const BEND_INTERVAL = 5;

// the cents of the pitch bend: its share (-1..1) of the range down or up (semitones)
export const bendCents = (bend: number, down: number, up: number) => 100 * (bend > 0 ? up : down) * bend;

// the range of the bend of a snapshot: whole semitones within 0..PITCH_BEND_MAX, one that isn't a number its
// default (a url snapshot skips presetDataSchema: `bd` may be anything, Infinity too, whose cents are NaN)
const bendRangeFrom = (value: unknown) =>
  typeof value === 'number' && !Number.isNaN(value)
    ? Math.round(Math.min(PITCH_BEND_MAX, Math.max(0, value)))
    : PITCH_BEND_DEFAULT;

// a knob on a playing note: no steps (crackles) from the steps of the UI
const glideParam = (param: ParamAutomation, value: number, now: number) => {
  param.cancelScheduledValues(now);
  param.setTargetAtTime(value, now, SMOOTHING);
  param.setValueAtTime(value, now + SETTLE * SMOOTHING);
};

// at once: the octave (a glide between two octaves would chirp)
const setParam = (param: ParamAutomation, value: number, now: number) => {
  param.cancelScheduledValues(now);
  param.setValueAtTime(value, now);
};

type VoiceOscillator = Pick<
  OscillatorModel,
  'id' | '$active' | '$osc' | '$unisonShape' | '$params' | '$warpMode' | '$warp' | '$pan'
>;

// the options of an oscillator its processor reads at the note on (null: off): the phases and the shape of the
// unison are options, not params (an AudioParam costs every block, ~2% of a held note); its Warp unless it is Off
// at 0 (a playing note follows it: a `knobs` event of the warp; a note Off keeps the knob, unread by the core, so a
// mode switched on later warps from it, not from 0); its pan off the centre (a playing note follows it: a `knobs`
// event of oscPan)
const oscOptions = ({
  id,
  $active,
  $osc,
  $unisonShape,
  $warpMode,
  $warp,
  $pan,
}: VoiceOscillator): VoiceOscOptions | null => {
  if (!$active.value) return null;
  const { unison, phase, phaseRand } = $osc.value;
  return {
    table: id,
    unison,
    phase,
    phaseRand,
    unisonShape: $unisonShape.value,
    ...(($warpMode.value !== 0 || $warp.value !== 0) && { warpMode: $warpMode.value, warp: $warp.value }),
    ...($pan.value !== 0 && { pan: $pan.value }),
  };
};

// the options of an oscillator but the phases, the warp and the pan: the phases only start a voice (taken over, it
// goes on with them), it follows the warp and the pan
const withoutPhases = (options: VoiceOscOptions | null) =>
  options && { ...options, phase: 0, phaseRand: 0, warpMode: 0, warp: 0, pan: 0 };

// the noise of the notes (the noise model): its options at a note on (null: off), its knobs (Pitch and Fine bound
// its routes), the sample new notes play (another one is another sound: mono starts a new voice)
type VoiceNoise = Pick<NoiseModel, 'voiceNoise' | '$noise' | '$playedSample'>;

// the sub of the notes (the sub model): its options at a note on (null: off), its knobs (Coarse bounds its routes)
type VoiceSub = Pick<SubModel, 'voiceSub' | '$sub'>;

// the sources of a note (modules of voice-modules.ts: its oscillators by their index, its noise, its sub) as its
// voice read them at its note on, null: off for it
interface NoteSources {
  osc: (VoiceOscOptions | null)[];
  noise: VoiceNoiseOptions | null;
  sub: VoiceSubOptions | null;
}
type SourceKind = keyof NoteSources;
// a knob of a source the routes move (of an oscillator, of the noise)
type SourceTarget = Extract<ModTarget, { kind: SourceKind }>;
// the instance of the source of a knob (an oscillator: its index)
const instanceOf = (definition: SourceTarget) => (definition.kind === 'osc' ? definition.osc : 0);

// the knobs of the pitch of each source now (Semi and Fine of each oscillator, Pitch and Fine of the noise, Coarse of
// the sub): the routes on them move it within their range from their values
type OscPitch = Record<PitchKnob, number>;
type SourcePitches = Record<SourceKind, OscPitch[]>;
const sourcePitches = ({ oscillators, noise: { $noise }, sub: { $sub } }: VoiceSources): SourcePitches => ({
  osc: oscillators.map(({ $osc }) => $osc.value),
  noise: [{ semi: $noise.value.pitch, fine: $noise.value.fine }],
  sub: [{ semi: $sub.value.coarse, fine: 0 }],
});
// whether the Warp of each oscillator is on now (its mode not Off: Off reads no route on the knob)
const warpsOn = (oscillators: VoiceOscillator[]) => oscillators.map(({ $warpMode }) => $warpMode.value !== 0);
// a route (on) to the Warp knob of oscillator `osc`: it is sent only while that mode is on
const routesWarp = (routes: ModRoute[], osc: number) =>
  routes.some(({ target, off }) => {
    const definition = MOD_TARGETS[target];
    return !off && definition?.kind === 'osc' && definition.param === 'warp' && definition.osc === osc;
  });
// a route (on) moves the pitch of instance `instance` of a source: its bounds follow those knobs
const movesPitch = (routes: ModRoute[], kind: SourceKind, instance = 0) =>
  routes.some(({ target, off }) => {
    const definition = MOD_TARGETS[target];
    return (
      !off &&
      definition?.kind === kind &&
      instanceOf(definition) === instance &&
      definition.knob !== undefined
    );
  });

// what of each source a voice keeps from its note on (another one is another sound: mono starts a new voice for
// it): an oscillator on/off, its unison and its shape (not its phases: they only start it, a voice taken over goes on
// with them); the noise on/off, its sample, loop and Pitch Track (not its start). The sample is the one the store
// holds, which a voice takes at its note on: a new one on its way plays the one before, so do the notes that take
// the voice over meanwhile; once it is stored the next note starts a new voice. The sub on/off and its shape (not
// Phase and Contiguous: they only start it)
type VoiceSources = { oscillators: VoiceOscillator[]; noise: VoiceNoise; sub: VoiceSub };
const SOURCE_KEYS: Record<SourceKind, (sources: VoiceSources) => unknown> = {
  osc: ({ oscillators }) => oscillators.map((oscillator) => withoutPhases(oscOptions(oscillator))),
  noise: ({ noise }) => {
    const options = noise.voiceNoise();
    return options && { sample: noise.$playedSample.value, loop: options.loop, keytrack: options.keytrack };
  },
  sub: ({ sub }) => {
    const options = sub.voiceSub();
    return options && { table: options.table };
  },
};
const sourceKeys = (sources: VoiceSources) =>
  Object.fromEntries(Object.entries(SOURCE_KEYS).map(([kind, key]) => [kind, key(sources)]));

// a route of a voice (its amount a share of `range`, within `bounds`: routeAmount): the scale in it only when not
// linear, bipolar only when it is
const voiceRoute = (
  source: number,
  param: string,
  amount: number,
  scale: ModScale,
  range: [number, number],
  bipolar: boolean | undefined,
  bounds: [number, number] = range
): VoiceRoute => ({
  source,
  param,
  amount: routeAmount(amount, scale, range, bounds),
  min: bounds[0],
  max: bounds[1],
  ...(scale !== 'linear' && { scale }),
  ...(bipolar && { bipolar }),
});

// the routes of a note to the knobs of its voice (their names on the wire: `route` of the target): of its sources
// on for it (`sources`, null: off; a pitch an offset of the detune within the range of its knob from its value now,
// `pitches`; the Warp of an oscillator while its mode is on, `warps`), of the filter while it is on, in the range of its type (a knob its type doesn't use is left out), and
// of the LFOs (Rate by its frequency; in BPM within their divisions at the tempo, `lfoRanges`); an amount of 0 and a
// route switched off are left out (its source isn't rendered for it)
const voiceRoutes = (
  routes: ModRoute[],
  sources: NoteSources,
  filter: VoiceFilterOptions | null,
  pitches: SourcePitches,
  warps: boolean[],
  lfoRanges: LfoRanges
): VoiceRoute[] =>
  routes.flatMap(({ source: id, target, amount, bipolar, off }) => {
    const definition = MOD_TARGETS[target];
    // (the fx follow the last note: the fx model)
    if (!definition || definition.kind === 'fx' || amount === 0 || off) return [];
    const source = MOD_SOURCES.indexOf(id);
    const { route: param } = definition;
    if (definition.kind === 'lfo')
      return [
        voiceRoute(source, param, amount, definition.scale, definition.range, bipolar, lfoRanges[target]),
      ];
    if (definition.kind === 'filter') {
      if (!filter) return [];
      const { scale, range, disabled } = filterTargetScale(filter.type, definition.param);
      if (disabled) return [];
      return [voiceRoute(source, param, amount, scale, range, bipolar)];
    }
    const instance = instanceOf(definition);
    const on = definition.kind === 'osc' ? sources.osc[instance] : sources[definition.kind];
    if (!on || (definition.kind === 'osc' && definition.param === 'warp' && !warps[instance])) return [];
    const route = voiceRoute(source, param, amount, definition.scale, definition.range, bipolar);
    if (!definition.knob) return [route];
    const cents = PITCH_KNOB_CENTS[definition.knob] * pitches[definition.kind][instance][definition.knob];
    return [{ ...route, min: route.min - cents, max: route.max - cents }];
  });

// the envelopes of a note, in legato of its phrase (its notes share them): its number (the processors find
// the phrase by it: two of them may be scheduled at the same time), ENV 1–3 (read at the note on, in legato
// at the start of the phrase), the seconds of the context time they are scheduled at (the note on of its
// first note: they don't start again) and those they started at (later when the first voice was processed
// late: it starts them at its first sample, and tells it). In mono a note that starts them again on the voice
// that sounds gives it a phrase of its own from then on, with the levels they start their attacks from. The seed of
// the LFOs of its voices (S&H: the stream of each), of the count of the phrases of the synth: in legato its notes
// step through the levels of its first one, as they share its envelopes
interface Phrase {
  id: number;
  envelopes: EnvelopeParams[];
  start: number;
  started: number;
  seed: number;
  from?: number[];
}

// the key was released: the seconds of the context then and those it was held
interface Stopped {
  now: number;
  held: number;
}

// a key is pressed: now() of the clock then (the time it is held: currentTime moves by device buffers) and, for a note
// of a time (the track: `at`), the seconds of the context it plays at (null: now). The ms of a note ahead of its
// time are those of its time
interface Pressed {
  ms: number;
  at: number | null;
}

// the seconds of the context a note of `at` plays at (none, or one past: now)
const timeOf = (clock: SynthClock, at: number | undefined) =>
  at === undefined ? clock.currentTime : Math.max(at, clock.currentTime);

const pressedAt = (clock: SynthClock, at: number | undefined): Pressed => {
  const time = timeOf(clock, at);
  return { ms: clock.now() + (time - clock.currentTime) * 1000, at: at === undefined ? null : time };
};

// the seconds a key was held, released at `at` (none: now): from one time to the other for notes of a time (the
// track: exact), else by now() of the clock; never below 0 (a note of the track stopped before it started)
const heldSeconds = (clock: SynthClock, pressed: Pressed, at: number | undefined) => {
  const time = timeOf(clock, at);
  if (pressed.at !== null && at !== undefined) return Math.max(0, time - pressed.at);
  const ms = clock.now() + (time - clock.currentTime) * 1000;
  return Math.max(0, (ms - pressed.ms) / 1000);
};

// the seconds of the context the release of a voice starts at, as its processor starts it (null while the key
// is held): as long after its first sample (or its last start again: `startedAt`) as the key was held, not
// before it sees the gate (now, or its first sample if later), at most RELEASE_LEAD after it
const releaseOf = (stopped: Stopped | null, startedAt: number) =>
  stopped && releaseStart(Math.max(stopped.now, startedAt), startedAt + stopped.held, RELEASE_LEAD);

// the level of envelope `env` (ENV 1: the volume) of a phrase at `now` (seconds of the context) as the processor
// renders it: from where they started (in mono from their levels then), released at `release`
const phraseLevel = (
  { envelopes, started, from }: Phrase,
  release: number | null,
  now: number,
  env: number
) =>
  envelopeValue(envelopes[env], now - started, release === null ? Infinity : release - started, from?.[env]);

// the share of a stage an envelope in BPM may be off the seconds of its division at the tempo now: a MIDI Clock
// moves the tempo by hundredths of a BPM as it follows its clocks, a stage 1% off is not heard (a voice of mono
// starts its envelopes again as it read them at its note on), 120 → 60 BPM is another envelope
const TEMPO_SLACK = 0.01;
const nearTime = (a: number, b: number) => Math.abs(a - b) <= TEMPO_SLACK * Math.max(a, b);
// the envelopes of a voice are those of the knobs and their curves at the tempo now (equal values: a preset
// applied again makes new objects; in BPM their times within TEMPO_SLACK)
const sameEnvelopes = (envelopes: EnvelopeParams[], knobs: Envelopes, bpm: number) =>
  ENVELOPES.every((id, k) => {
    const voice = envelopes[k];
    const now = envelopeSeconds(knobs[id], bpm);
    if (!knobs[id].bpm) return isEqual(voice, now);
    return (
      ENVELOPE_TIME_STAGES.every((stage) => nearTime(voice[stage], now[stage])) &&
      isEqual({ ...voice, ...pick(now, ENVELOPE_TIME_STAGES) }, now)
    );
  });

// the shortest attack of ENV 1 (seconds) a voice starts its envelopes again through, on a new note: a shorter one
// would jump its amplitude from the level it has reached to the top within a sample or a few, under a filter that
// sounds (a click; a new voice starts from its filter at rest). Measured: steal-clicks.spec.ts
export const MIN_TAKE_ATTACK = 0.002;
// (a curved attack of that long does most of its rise within a few samples: it is held to attackRise)
// the share of KILL_FADE a voice of `volume` (ENV 1 × its amp) fades out over when a note of such an attack steals
// it (the most it has over the time of the fade: a voice still rising is not a quiet one, Voice.peak): the
// splatter of a fade goes with the level it starts at and falls with the square of its length, so a voice
// at 1 over all of it and one at v over √v of it splatter alike (a quiet one in a millisecond or two, under the
// onset of the note). All of KILL_FADE at every note was a voice more for 20 ms each: the cost of the fade, a new
// voice itself costs next to nothing (measured: T3 of scripts/bench-perf)
const MIN_STEAL_FADE = 0.05;
export const stealFade = (volume: number) => Math.min(1, Math.max(MIN_STEAL_FADE, Math.sqrt(volume)));

// the velocity of a note (MIDI 1..127) by the knobs of the velocity: VELO (the source of the routes after the
// envelopes) and the amp of its voice (its volume after ENV 1); its share of 127 (the dot of the chart)
interface NoteVelocity extends VoiceVelocity {
  share: number;
}
const noteVelocity = (velocity: number, { amp, k }: VelocityKnobs): NoteVelocity => {
  const level = velocityLevel(k, velocity);
  return { level, amp: velocityAmp(amp, level), share: velocityShare(velocity) };
};

// the numbers of the phrases, unique in the page (a model created again on the same context doesn't take the
// number of a voice still playing)
let phrases = 0;

interface VoiceConfig {
  clock: SynthClock;
  createVoice: WavetableEngine['createVoice'];
  note: Note;
  // the key it is held under (sourceKey)
  key: string;
  // the seconds of the context time of the note on (read once: out of legato envStart is the same); of a note of
  // the track its time ahead (`at`)
  start: number;
  // the note has a time (`at`): its release is timed from it
  at?: number;
  oscillators: VoiceOscillator[];
  noise: VoiceNoise;
  sub: VoiceSub;
  // the frequency of the note, with portamento a glide to it from the note before
  pitch: Glide;
  // its velocity
  velocity: NoteVelocity;
  // NOTE: x of its key (with portamento and Legato of NOTE a glide to it as the pitch, from the x of the note before)
  // and its level (the curve of NOTE at its x)
  noteX: Glide;
  noteLevel: number;
  // its envelopes and the seed of its LFOs (its own, in legato those of its phrase)
  phrase: Phrase;
  // the routes of the modulation (to its params: voiceRoutes) and the filter (null: off)
  routes: ModRoute[];
  filter: VoiceFilterOptions | null;
  // the bounds of the routes to the knobs of the LFOs in BPM now
  lfoRanges: () => LfoRanges;
  // the voice has ended (released to 0, stolen, failed, or the engine node failed)
  onEnded: (voice: Voice) => void;
  // the engine node started it later than scheduled, at `startedAt` (seconds of the context): its note on came
  // after that block began
  onLate: (startedAt: number) => void;
  // traces the voice: the frames of its start, as the engine node tells them (the perf test hook)
  onStarted?: (message: VoiceStartedMessage) => void;
  // a voice of mono (Poly 1): it lives on RELEASE_LEAD after its release, a note sent before then takes it over
  mono: boolean;
}

// the voice of a note in the engine node and what it read at its note on: its sources, its routes
interface CreatedVoice {
  handle: VoiceHandle;
  sources: NoteSources;
  routes: VoiceRoute[];
}

// a voice is told a new NOTE only while a route of its reads it
const readsNote = (routes: VoiceRoute[]) => routes.some(({ source }) => source === NOTE_SOURCE);

// the NOTE of a voice at `x` (a glide of its x: from its start, the pitch glides alike), its level that of x
const voiceNote = (x: Glide, level: number): VoiceNote => ({
  x: x.to,
  level,
  ...(x.seconds > 0 && { glide: { from: x.from, seconds: x.seconds } }),
});

// the voice of a note in the engine node: both oscillators (off: not active when it was pressed) with their
// unison voices and its envelopes (ENV 1 is its volume); the knobs are the base of its params (oscillator
// $params), the unison and its shape, the phases, on/off and the envelopes are read now
const createVoiceHandle = ({
  clock,
  createVoice,
  start: now,
  oscillators,
  noise: noiseSource,
  sub: subSource,
  pitch,
  velocity: { level, amp },
  noteX: x,
  noteLevel,
  phrase: { id: phrase, envelopes, start: envStart, seed },
  routes: modRoutes,
  filter,
  lfoRanges,
  mono,
}: VoiceConfig): CreatedVoice | null => {
  const values: Partial<Record<VoiceParam, number>> = { frequency: pitch.from };
  const osc = oscillators.map((oscillator, index) => {
    const params = oscillator.$params.value;
    OSC_PARAMS.forEach((param) => (values[oscParamName(param, index)] = params[param]));
    return oscOptions(oscillator);
  });
  const noise = noiseSource.voiceNoise();
  const sub = subSource.voiceSub();
  const sources = { osc, noise, sub };
  const routes = voiceRoutes(
    modRoutes,
    sources,
    filter,
    sourcePitches({ oscillators, noise: noiseSource, sub: subSource }),
    warpsOn(oscillators),
    lfoRanges()
  );
  const handle = createVoice(
    {
      osc,
      ...(noise && { noise }),
      ...(sub && { sub }),
      start: now,
      envelopes,
      envStart,
      phrase,
      seed,
      routes,
      filter,
      velocity: { level, amp },
      note: voiceNote(x, noteLevel),
      ...(mono && { mono: true }),
    },
    values
  );
  if (!handle) return null;
  if (pitch.seconds > 0) {
    const param = handle.params.frequency;
    param.setValueAtTime(pitch.from, now);
    scheduleGlide(param, pitch);
  }
  return { handle, sources, routes };
};

// a note: its voice plays in the engine node, ENV 1 shapes it there and the node tells its end once ENV 1 is
// back at 0 after the release (or a stolen voice has faded out)
class Voice {
  private config: VoiceConfig;
  private handle: VoiceHandle;
  // its sources as its voice read them at the note on (null: off when it was pressed), what of each it keeps
  // (SOURCE_KEYS)
  private sources: NoteSources;
  private keys: Record<string, unknown>;
  // the note on: the time its key is held (Pressed)
  private pressed: Pressed;
  // the seconds of the context its first sample is at: its start, later once its processor tells it started
  // late
  private startedAt: number;
  // the key was released (null while it is held)
  private stopped: Stopped | null = null;
  // its starts again (a note took it over) until its processor tells where it started (null from then on, it tells
  // every voice once): when, and whether its key was released then; processed late, or any of them before its
  // start, they are worked out again from its first sample (startFrom)
  private restarts: { at: number; stopped: Stopped | null }[] | null = [];
  // the routes its voice has (JSON): a change of the routes of other knobs sends nothing
  private routes: string;
  // the note it plays (the key it is held under; in mono the top of the stack), the seconds of the context it plays
  // from (its start; of a note that took it over its time) and the glide of its pitch to it
  note: Note;
  key: string;
  private noteAt: number;
  private pitch: Glide;
  // its envelopes: those of its note, in legato of its phrase, in mono from where a note started them again
  private current: Phrase;
  // the value of its gate while held: HELD_GATE and HELD_AGAIN_GATE in turn, another one starts the envelopes
  // again; the time it was set at (none: the value of the node)
  private heldGate = HELD_GATE;
  private heldAt = -Infinity;
  // the value held its voice saw last (a release before its first sample hides those set before it): a flip from it
  // is the next seed
  private seenGate = HELD_GATE;
  // the seed of its LFOs: of its phrase, the next one at every flip of its gate (its voice takes it there: S&H in
  // Retrig plays the streams of it from there, the fx and the marks follow them)
  lfoSeed: number;
  // the velocity it plays: of its note, in mono of the last note it took over
  velocity: NoteVelocity;
  // its NOTE: x of the key it plays (a glide to it, as its pitch) and its level; whether a route of its reads it, and
  // what its voice wasn't told meanwhile (notes took it over while none did: staleNote, told once a route reads it)
  noteX: Glide;
  noteLevel: number;
  readsNote: boolean;
  staleNotes: { note: VoiceNote; time: number }[] = [];

  // from createVoiceHandle, the voicing makes a voice only for a handle
  constructor(config: VoiceConfig, { handle, sources, routes }: CreatedVoice) {
    this.config = config;
    this.handle = handle;
    this.startedAt = config.start;
    this.pressed = pressedAt(config.clock, config.at);
    this.note = config.note;
    this.key = config.key;
    this.noteAt = config.start;
    this.pitch = config.pitch;
    this.current = config.phrase;
    this.sources = sources;
    this.keys = sourceKeys(config);
    this.velocity = config.velocity;
    this.noteX = config.noteX;
    this.noteLevel = config.noteLevel;
    this.lfoSeed = config.phrase.seed;
    this.routes = JSON.stringify(routes);
    this.readsNote = readsNote(routes);
    handle.onStarted = (started, scheduled) => {
      if (__PERF__) config.onStarted?.({ started, scheduled });
      // (on time, a start again at its very start needs nothing: its voice starts again there too, by the gate it
      // sees at its first sample)
      if (started > scheduled || this.restarts?.some(({ at }) => at < config.start))
        this.startFrom(started / config.clock.sampleRate);
      this.restarts = null;
    };
    handle.onEnded = () => config.onEnded(this);
  }

  // its number in the engine node
  get id() {
    return this.handle.id;
  }

  // the seconds of the context it was scheduled to start at (a note of the track: ahead of now)
  get scheduled() {
    return this.config.start;
  }

  // the seconds of the context the note it plays starts at: its start, the time of a note that took it over (a note
  // of the track: ahead of now)
  get noteTime() {
    return this.noteAt;
  }

  private get gate() {
    return this.handle.params.gate;
  }

  // the engine node started it at `started` (seconds of the context): later than scheduled (its note on came
  // late), or on time after notes took it over before it (a note of the track sent ahead, keys pressed meanwhile).
  // Its envelopes start there, the fx follow them (onLate). Its starts again before it are that start (it sees the
  // gate at its first sample), those after it start from the levels they have then from there. The seed of its LFOs
  // as its voice takes them: the next one wherever the value held it sees is not the one it saw last, at its first
  // sample (its flips before it, one a time, an odd count; not a release: a key let go after the last of them, before
  // it started, is released there, nothing starts again and the value it saw stays the one of its note on) and at
  // every start again after it
  private startFrom(started: number) {
    this.startedAt = started;
    if (this.restarts?.length) {
      this.current = { ...this.config.phrase, started };
      // (the stop after the last start again before it: the one the next start again was made under, else the last)
      const after = this.restarts.find(({ at }) => at > started);
      const stop = after ? after.stopped : this.stopped;
      const released = stop !== null && stop.now <= started;
      // (the value held as each start again left it, the one its voice saw last)
      let [seed, gate, seen, flipped] = [this.config.phrase.seed, HELD_GATE, HELD_GATE, -Infinity];
      const see = (value: number) => {
        if (value !== seen) seed = nextSeed(seed);
        seen = value;
      };
      for (const restart of this.restarts) {
        if (restart === after && !released) see(gate);
        if (restart.at !== flipped) gate = gate === HELD_GATE ? HELD_AGAIN_GATE : HELD_GATE;
        flipped = restart.at;
        if (restart.at > started) {
          this.startAgain(restart.at, restart.stopped);
          see(gate);
        }
      }
      if (!after && !released) see(gate);
      this.lfoSeed = seed;
      this.seenGate = seen;
    }
    this.config.onLate(started);
  }

  // its envelopes start again at `at` (seconds of the context), each from the level it has there, released as
  // `stopped` (its key then) says
  private startAgain(at: number, stopped: Stopped | null) {
    const release = releaseOf(stopped, this.startedAt);
    const from = this.current.envelopes.map((_, env) => phraseLevel(this.current, release, at, env));
    this.current = { ...this.current, start: at, started: at, from };
    this.startedAt = at;
  }

  // it plays the sources of the knobs: what of each it keeps from its note on (SOURCE_KEYS) is theirs now
  playsKnobs() {
    return isEqual(this.keys, sourceKeys(this.config));
  }

  // the source `kind` is on for it (it takes the knobs of that module; the warp and the pan: an oscillator)
  plays(kind: KnobsModule) {
    return kind === 'warp' || kind === 'oscPan'
      ? this.sources.osc.some(Boolean)
      : this.sources[kind] !== null;
  }

  // a note takes the voice over: it plays `note` (held under `key`) instead from `time` (seconds of the context), its
  // pitch glides there in `seconds` along the curve from where it is then (a glide the note interrupts goes on from
  // its value there); 0: at once
  glide = (note: Note, key: string, seconds: number, time: number) => {
    const param = this.handle.params.frequency;
    this.note = note;
    this.key = key;
    this.noteAt = time;
    this.pitch = glideFrom(param, this.pitch, getFq(note), time, seconds);
  };

  // its frequency at `time` (seconds of the context): where a glide is by then, its note once there
  pitchAt(time: number) {
    return glideValue(this.pitch, time);
  }

  // x of its NOTE at `time`: where a glide is by then (as its pitch), its key once there
  noteXAt(time: number) {
    return glideLinear(this.noteX, time);
  }

  // a NOTE from `time` its voice isn't told (no route reads it): kept until one does, as its voice keeps those sent
  // (one replaces those from its time on); of those whose time has come by `now` the last one alone (a note of the
  // track sent ahead: those after it wait, each for its time)
  staleNote(note: VoiceNote, time: number, now: number) {
    const kept = this.staleNotes.filter((stale) => stale.time < time);
    const due = kept.filter((stale) => stale.time <= now);
    this.staleNotes = [...due.slice(-1), ...kept.slice(due.length), { note, time }];
  }

  // mono: a new note on the voice starts its envelopes again (out of legato, or from its release), at its time
  // (`at`, none: now), each from the level it has reached (no step through an attack of MIN_TAKE_ATTACK or longer:
  // canRetrigger); its release is off, the time its key is held
  // counts from then. The gate held at its other value tells its voice (automation: exact to the sample)
  retrigger = (at?: number) => {
    const now = timeOf(this.config.clock, at);
    this.restarts?.push({ at: now, stopped: this.stopped });
    this.startAgain(now, this.stopped);
    // at another value than its voice has seen: one set at this same time (two notes within a device buffer)
    // is replaced before it is seen, the value stays
    if (now !== this.heldAt) this.heldGate = this.heldGate === HELD_GATE ? HELD_AGAIN_GATE : HELD_GATE;
    // (its voice takes the next seed where the value is not the one it saw last: after a release before its first
    // sample that hid a flip from it, the value back is none)
    if (this.heldGate !== this.seenGate) {
      this.lfoSeed = nextSeed(this.lfoSeed);
      this.seenGate = this.heldGate;
    }
    this.heldAt = now;
    setParam(this.gate, this.heldGate, now);
    this.pressed = pressedAt(this.config.clock, at);
    this.stopped = null;
  };

  get phrase() {
    return this.current;
  }

  // the seconds of the context its release starts at, as its processor starts it (null while the key is held)
  get releaseAt() {
    return releaseOf(this.stopped, this.startedAt);
  }

  // the end of the release, Infinity while the note is held; released at 0 it ends there, as its processor
  get releaseEnd() {
    const at = this.releaseAt;
    if (at === null) return Infinity;
    return this.level(at) > 0 ? at + this.current.envelopes[0].release : at;
  }

  // a note at `time` (seconds of the context) can take it over: it sounds then and its processor sees the gate
  // before it ends (an event comes at most RELEASE_LEAD late). Held, it never ends by itself; a voice of mono
  // lives on RELEASE_LEAD after its release, another one has to sound that much longer
  outlives(time: number) {
    return this.releaseEnd > time + (this.config.mono ? 0 : RELEASE_LEAD);
  }

  // the level of an envelope (ENV 1: the volume) at `now` (seconds of the context) as its processor renders
  // it: from the start of its phrase (its own, in legato the first note's; where they started, once processed
  // late; in mono where a note started them again, from their levels then), released at releaseAt
  level(now: number, env = 0) {
    return phraseLevel(this.current, this.releaseAt, now, env);
  }

  // its volume at `now`: ENV 1 × the amp of its velocity
  volume(now: number) {
    return this.level(now) * this.velocity.amp;
  }

  // the most of its volume from `from` to `to` (seconds of the context): at both and at the top of its attack
  // between them (a voice in its attack, or one that starts after `from`, is on its way up)
  peak(from: number, to: number) {
    const top = this.current.started + this.current.envelopes[0].attack;
    const most = Math.max(this.volume(from), this.volume(to));
    return top > from && top < to ? Math.max(most, this.volume(top)) : most;
  }

  // the key is released: the release of ENV 1 starts from the level it has reached, as long after the start as
  // the key was held (a note shorter than a device buffer would see the currentTime of its note on: released
  // at its start, silent). The gate tells the voice how long (from its first sample: it may be processed late),
  // in f32 as its timeline keeps it; the fx release at that time (releaseAt). A sample after a gate held at this
  // same time (a note that started the envelopes again within this device buffer): at the same time it would
  // replace it before the voice sees it, which would release the voice from its last release (and end it sooner).
  // A note of the track is released at its time (`at`), held from the time of its note on
  stop = (at?: number) => {
    const { clock } = this.config;
    const now = timeOf(clock, at);
    const held = heldSeconds(clock, this.pressed, at);
    const time = this.heldAt === now ? now + 1 / clock.sampleRate : now;
    setParam(this.gate, RELEASE_GATE + held, time);
    this.stopped = { now: time, held };
  };

  // a stolen voice: it fades out (a raised cosine over `share` of KILL_FADE: 20 ms, less under a note of a sharp
  // attack, stealFade) instead of being cut, from `at` (a note of the track steals at its time; none: now)
  immediatelyStop(at?: number, share = 1) {
    setParam(this.gate, -share, timeOf(this.config.clock, at));
  }

  // held, it is silent at `now` and stays so: ENV 1 has come down to a sustain of 0 (not a voice in its attack: at
  // 0 too, on its way up)
  silent(now: number) {
    const { attack, hold, decay, sustain } = this.current.envelopes[0];
    return this.stopped === null && sustain === 0 && now - this.current.started >= attack + hold + decay;
  }

  // the routes of the modulation, the type of the filter, a knob of the pitch or a Warp on or Off changed: the routes
  // of its params, null when its voice has them (a change of the routes of other knobs sends nothing); the voice
  // glides into the new amounts, takes new bounds at once
  nextRoutes = (routes: ModRoute[], filter: VoiceFilterOptions | null) => {
    const next = voiceRoutes(
      routes,
      this.sources,
      filter,
      sourcePitches(this.config),
      warpsOn(this.config.oscillators),
      this.config.lfoRanges()
    );
    const json = JSON.stringify(next);
    if (json === this.routes) return null;
    this.routes = json;
    this.readsNote = readsNote(next);
    return { routes: next, json };
  };

  // the knob of a param of an oscillator: the octave at once, the others glide
  setParam = (osc: number, param: OscParam, value: number) => {
    const automation = this.handle.params[oscParamName(param, osc)];
    (param === 'detune' ? setParam : glideParam)(automation, value, this.config.clock.currentTime);
  };
}

interface VoicingContext {
  clock: SynthClock;
  createVoice: WavetableEngine['createVoice'];
  // the routes, the filter and the velocity of playing voices changed
  setRoutes: WavetableEngine['setRoutes'];
  setFilter: WavetableEngine['setFilter'];
  setVelocity: WavetableEngine['setVelocity'];
  setNote: WavetableEngine['setNote'];
  // the knobs of a module of playing voices changed (those no param carries: the noise's, the sub's)
  setKnobs: WavetableEngine['setKnobs'];
  // the wavetable oscillator can play (its module is ready)
  isReady: () => boolean;
  // the seed of a render (none: the synth): of the seeds of its notes (noteSeed)
  seed?: number;

  $maxVoices: PrimitiveBS<number>;
  $legato: PrimitiveBS<boolean>;
  $portamento: PrimitiveBS<number>;
  oscillators: VoiceOscillator[];
  noise: VoiceNoise;
  sub: VoiceSub;
  $envelopes: EnvelopesModule[0]['$envelopes'];
  // the tempo now (the envelopes in BPM)
  tempo: () => number;
  $velocity: EnvelopesModule[0]['$velocity'];
  // the curve of NOTE and its Legato (Portamento Time)
  $note: EnvelopesModule[0]['$note'];
  $routes: ModulationModule[0]['$routes'];
  // the filter the notes play now (null: off)
  voiceFilter: () => VoiceFilterOptions | null;
  // the bounds of the routes to the knobs of the LFOs in BPM now
  lfoRanges: () => LfoRanges;
  // the envelopes of the last note pressed, the fx follow them (in legato those of its phrase)
  $fxNote: BehaviorSubject<FxNote | null>;
  $voiceStarts: Subject<VoiceStart>;
  // the count of the sounding voices has changed
  onCount: () => void;
}

// the fx switch to a note of the track at its time, not as it is sent ahead of it: up to this many seconds early
// (a timer is late by the main thread's tasks, currentTime moves by device buffers); their worklets take it at the
// first block from its start (noteDue of fx-modulation.ts), one note at a time: the notes of the track sent together
// (TRACK_LEAD ahead) wait in the synth, each until its time (sendFx)
const FX_EARLY = 0.005;

// the fx follow the same note: its envelopes from the same start, released at the same time, the same velocity,
// NOTE and seeds of the LFOs
const sameFxNote = (a: FxNote | null, b: FxNote) =>
  a?.envelopes === b.envelopes &&
  a.start === b.start &&
  a.release === b.release &&
  a.from === b.from &&
  a.velo === b.velo &&
  a.velocity === b.velocity &&
  a.note === b.note &&
  a.seed === b.seed &&
  a.origin === b.origin;

class Voicing {
  private config: VoicingContext;
  // the voices of the held notes, by the key of their source (sourceKey)
  private voices: Record<string, Voice>;
  // every voice until it has ended, the released ones too: they follow the knobs
  private sounding = new Set<Voice>();
  // the released voices until they end (not the stolen ones), the oldest first: Poly counts them with the
  // held ones, a long release would pile up voices of fast playing above it
  private released: Voice[] = [];
  // legato: the notes pressed while another one is held share the envelopes of the first one, started then
  private phrase: Phrase | undefined;
  // the last note pressed: the fx follow the envelopes of its phrase until the next one, from where they
  // started; released with the release of `fxRelease` (the last note, in legato the last key of its phrase)
  private last: Voice | null = null;
  private fxRelease: Voice | null = null;
  // the notes for the fx waiting for their time (notes of the track sent ahead of it), by their time; the timer of
  // the first one
  private fxWaiting: { at: number; note: FxNote }[] = [];
  private fxTimer: (() => void) | null = null;
  // Poly 1 (mono): its voice and the keys held, the last one pressed on top. A note pressed while another key
  // is held takes the voice over (it glides there; in legato its envelopes go on), the key on top released
  // hands it back to the key below, the last key releases it. Null until a note in mono, after the voice ended
  // and once Poly leaves 1: the next note starts a voice
  private mono: { voice: Voice; stack: string[] } | null = null;
  // paused (a preset switch): the keys held, in the order they were pressed (in mono its stack), and those
  // pressed until resume; they start on the next preset. Null while it plays
  private waiting: string[] | null = null;
  // the velocity of each key held (or waiting): a key of the stack of mono given the voice back plays it again
  private velocities = new Map<string, number>();
  // the phrases it has started, the seed of the LFOs of each by their count and the seed of a render (S&H: two renders
  // of the same notes and seed alike, of another seed others)
  private seeds = 0;

  constructor(config: VoicingContext) {
    this.voices = {};
    this.config = config;
  }

  // the velocity of a key held (at the knobs of the velocity now)
  private velocityOf = (key: string) =>
    noteVelocity(this.velocities.get(key) ?? DEFAULT_VELOCITY, this.config.$velocity.value);

  // NOTE of a note at the curve now: x of its key and its level
  private noteOf = (note: Note) => {
    const x = noteX(noteToMidi(note));
    return { x, level: noteCurveLevel(this.config.$note.value.points, x) };
  };

  // x of the NOTE of every voice that sounds at `time` (the dots of the chart)
  noteXs = (time: number) =>
    [...this.sounding].filter((voice) => voice.scheduled <= time).map((voice) => voice.noteXAt(time));

  // the voice of a note (held under `key`) from `at` (seconds of the context: a note of the track; none: now),
  // null if the oscillator isn't ready (a note played meanwhile is not played later); with portamento it glides
  // from `from` (Hz: the note of the last key held, in mono where its voice is), its NOTE with Legato of NOTE from
  // `fromX` (x of that note, in mono where the voice is). In mono a note starts a phrase of its own: its voice takes
  // the next notes over, no other voice joins it
  private getVoice = (
    note: Note,
    key: string,
    from: number | undefined,
    fromX: number | undefined,
    at?: number
  ): Voice | null => {
    const { clock, createVoice, $legato, $portamento, $envelopes, $routes, oscillators, noise, sub } =
      this.config;
    const { voiceFilter, lfoRanges, tempo, $voiceStarts, $maxVoices } = this.config;
    const now = timeOf(clock, at);
    const own: Phrase = {
      id: ++phrases,
      // the knobs and the curves of their stages (in BPM the seconds of their divisions at the tempo now)
      envelopes: ENVELOPES.map((id) => envelopeSeconds($envelopes.value[id], tempo())),
      start: now,
      started: now,
      seed: noteSeed(++this.seeds, this.config.seed),
    };
    const mono = $maxVoices.value === 1;
    const phrase = $legato.value && !mono ? (this.phrase ??= own) : own;
    const frequency = getFq(note);
    const glides = from !== undefined && $portamento.value > 0;
    const { x, level: noteLevel } = this.noteOf(note);

    const voiceConfig: VoiceConfig = {
      clock,
      createVoice,
      note,
      key,
      start: now,
      ...(at !== undefined && { at }),
      oscillators,
      noise,
      sub,
      pitch: glides
        ? { from, to: frequency, start: now, seconds: $portamento.value / 1000 }
        : steady(frequency, now),
      velocity: this.velocityOf(key),
      noteX:
        glides && fromX !== undefined && this.config.$note.value.legato
          ? { from: fromX, to: x, start: now, seconds: $portamento.value / 1000 }
          : steady(x, now),
      noteLevel,
      phrase,
      routes: $routes.value,
      filter: voiceFilter(),
      lfoRanges,
      onStarted:
        __PERF__ && $voiceStarts.observed
          ? ({ scheduled, started }) => $voiceStarts.next({ note: noteToString(note), scheduled, started })
          : undefined,
      mono,
      onEnded: (voice) => {
        this.sounding.delete(voice);
        // the voice of mono ended by itself (its processor failed): the next note starts one
        if (this.mono?.voice === voice) this.mono = null;
        // a held voice ended by itself: its key holds nothing (Poly doesn't count it, no glide from it)
        if (this.voices[voice.key] === voice) this.letGo(voice.key, voice);
        else if (!this.forget(voice)) return;
        this.config.onCount();
      },
      // processed late: the envelopes of the first note of a phrase started with it; the fx follow them (and
      // its release) from there while they are those of the last note (followFx changes nothing otherwise)
      onLate: (startedAt) => {
        if (phrase === own) phrase.started = startedAt;
        this.followFx();
      },
    };
    const start = createVoiceHandle(voiceConfig);
    return start ? new Voice(voiceConfig, start) : null;
  };

  // the envelopes the fx follow: those of the phrase of the last note from where they started, released with
  // fxRelease; the velocity of the last note. From the time of its note (noteTime): a note of the track sent ahead of
  // it waits, those sent after it wait behind it (sendFx). A note of a time replaces those waiting from that time on
  // (a key of now all of them: the fx follow the last note pressed)
  followFx = () => {
    if (this.last) {
      const { envelopes, started, from } = this.last.phrase;
      const { level: velo, share: velocity } = this.last.velocity;
      const note: FxNote = {
        envelopes,
        start: started,
        release: this.fxRelease?.releaseAt ?? null,
        from,
        velo,
        velocity,
        note: this.last.noteLevel,
        seed: this.last.lfoSeed,
        // (the seed its voice started with: Free plays its streams after a start again)
        origin: this.last.phrase.seed,
      };
      // a note of the phrase, or a late voice that didn't move its start, changes nothing; a note that started
      // the envelopes again does (also at the same time), a note of another velocity too
      if (!sameFxNote(this.fxWaiting.at(-1)?.note ?? this.config.$fxNote.value, note)) {
        const at = this.last.noteTime;
        this.fxWaiting = this.fxWaiting.filter((waiting) => waiting.at < at);
        this.fxWaiting.push({ at, note });
      }
    }
    this.sendFx();
  };

  // the fx take the last of the notes whose time has come (FX_EARLY ahead), the others wait for theirs: a timer for
  // the first one, and every tick of the track (a timer of a hidden page waits a second)
  private sendFx() {
    const now = this.config.clock.currentTime;
    let due: FxNote | null = null;
    while (this.fxWaiting.length > 0 && this.fxWaiting[0].at - now <= FX_EARLY)
      due = (this.fxWaiting.shift() as { note: FxNote }).note;
    if (due) this.config.$fxNote.next(due);
    this.stopTimers();
    if (this.fxWaiting.length === 0) return;
    this.fxTimer = after(this.config.clock, this.fxWaiting[0].at - now, () => {
      this.fxTimer = null;
      this.sendFx();
    });
  }

  // a released voice is no longer counted: it has ended or it is stolen; true if it was
  private forget(voice: Voice) {
    const index = this.released.indexOf(voice);
    if (index >= 0) this.released.splice(index, 1);
    return index >= 0;
  }

  // the voice above Poly to steal at `now`, of those started by then (a note of the track ahead of its time is
  // silent until it starts: it would be the quietest; all of them if none has): a released one at 0, else a held
  // one that is silent for good (ENV 1 down at a sustain of 0, the oldest: nothing heard is cut while one is),
  // else the quietest released one (ENV 1 × the amp of its velocity: the smallest step; the oldest of equal
  // ones), else the oldest held one
  private victim(now: number): Voice | undefined {
    const started = (voice: Voice) => voice.scheduled <= now;
    const released = this.released.some(started) ? this.released.filter(started) : this.released;
    let quietest: Voice | undefined;
    let level = Infinity;
    released.forEach((voice) => {
      const value = voice.volume(now);
      if (value < level) {
        level = value;
        quietest = voice;
      }
    });
    if (quietest && level <= 0) return quietest;
    const held = Object.values(this.voices);
    return (
      held.find((voice) => started(voice) && voice.silent(now)) ?? quietest ?? held.find(started) ?? held[0]
    );
  }

  // `voice` no longer counts: released, it is forgotten; held, its key holds nothing
  private uncount(voice: Voice) {
    if (this.forget(voice)) return;
    const key = Object.keys(this.voices).find((item) => this.voices[item] === voice);
    if (key !== undefined) delete this.voices[key];
  }

  // a stolen voice fades out from `at` (none: now; a raised cosine over `share` of KILL_FADE, 20 ms), no longer
  // counted
  private kill(voice: Voice, at: number | undefined, share: number) {
    this.uncount(voice);
    voice.immediatelyStop(at, share);
  }

  // a note now starts at once: it starts envelopes of its own (not a note that joins the phrase of the held ones:
  // legato above Poly 1) and ENV 1 of the knobs rises in under MIN_TAKE_ATTACK. Its onset covers the short fade
  // of the voice it steals: stealFade
  private sharp() {
    const { $envelopes, $legato, $maxVoices, tempo } = this.config;
    if ($legato.value && $maxVoices.value !== 1 && this.phrase) return false;
    return attackRise(envelopeSeconds($envelopes.value[ENVELOPES[0]], tempo())) < MIN_TAKE_ATTACK;
  }

  // a stolen voice plays the new note at `now` instead of fading out (its phases go on: no second voice under the
  // new note, no click at its start): above Poly 1 out of legato (in legato a new note joins the phrase of the
  // held ones; a voice of Poly doesn't live on as one of mono has to), started by then, sounding until its gate
  // comes, its envelopes and sources those of the knobs, the attack of ENV 1 not under MIN_TAKE_ATTACK (it fades
  // out under a new voice then: a voice more for its fade, stealFade, no click)
  private canTake(voice: Voice, now: number) {
    return (
      this.config.$maxVoices.value > 1 &&
      !this.config.$legato.value &&
      voice.scheduled <= now &&
      voice.outlives(now) &&
      this.canRetrigger(voice)
    );
  }

  // a new voice for a note (held under `key`) from `at` (none: now), gliding from the last key held (with `glide`;
  // in mono from where the voice of that key is: a glide the note interrupts goes on, on the new voice).
  // At Poly a voice is stolen first (all those above it when Poly went down): the last one plays the note if it
  // can (canTake), the others fade out. The released voices whose release ends before a steal could take effect
  // no longer count: they end by themselves, sooner than its fade
  private startVoice(note: Note, key: string, glide = true, at?: number) {
    const keys = Object.keys(this.voices);
    const last = glide && keys.length > 0 ? this.voices[keys[keys.length - 1]] : undefined;
    const now = timeOf(this.config.clock, at);
    const max = this.config.$maxVoices.value;
    const from = last && (max === 1 ? last.pitchAt(now) : getFq(last.note));
    const fromX = last && (max === 1 ? last.noteXAt(now) : noteX(noteToMidi(last.note)));
    const sharp = this.sharp();
    if (this.voicesCount >= max)
      this.released = this.released.filter((voice) => voice.releaseEnd > now + RELEASE_LEAD);
    while (this.voicesCount > 0 && this.voicesCount >= max) {
      const victim = this.victim(now);
      if (!victim) break;
      if (this.voicesCount === max && this.canTake(victim, now)) {
        const { $portamento } = this.config;
        const seconds = from !== undefined && $portamento.value > 0 ? $portamento.value / 1000 : 0;
        this.handOver(victim, note, key, seconds, true, at);
        return victim;
      }
      this.kill(victim, at, sharp ? stealFade(victim.peak(now, now + KILL_FADE)) : 1);
    }
    const voice = this.getVoice(note, key, from, fromX, at);
    if (!voice) return null;
    this.voices[key] = voice;
    this.sounding.add(voice);
    this.followNote(voice);
    return voice;
  }

  // the fx follow the envelopes of `voice` from now (a new note), until its release
  private followNote(voice: Voice) {
    this.last = voice;
    this.fxRelease = null;
    this.followFx();
  }

  // `voice` can start its envelopes again as a new note: they are those of the knobs, it plays their sources (on/off,
  // the unison and its shape: its processor reads them at its note on), and ENV 1 rises through an attack long
  // enough for no step (MIN_TAKE_ATTACK at its steepest: attackRise)
  private canRetrigger(voice: Voice) {
    const { $envelopes, tempo } = this.config;
    const { envelopes } = voice.phrase;
    return (
      attackRise(envelopes[0]) >= MIN_TAKE_ATTACK &&
      sameEnvelopes(envelopes, $envelopes.value, tempo()) &&
      voice.playsKnobs()
    );
  }

  // `voice` plays `note` (held under `key`) from `at` (none: now): it leaves the key it played (held or released),
  // glides there in `seconds` from where it is (0: a step), takes the velocity of `key`; `again`: its envelopes
  // start again from their levels (its phases go on), else they go on (legato)
  private handOver(voice: Voice, note: Note, key: string, seconds: number, again: boolean, at?: number) {
    this.uncount(voice);
    this.voices[key] = voice;
    const time = timeOf(this.config.clock, at);
    voice.glide(note, key, seconds, time);
    this.takeVelocity(voice, key, at);
    this.takeNote(voice, note, seconds, time);
    if (!again) {
      // in legato a note for the fx only by its velocity
      this.followFx();
      return;
    }
    // a new note for the fx: from its time, from the levels of the envelopes
    voice.retrigger(at);
    this.followNote(voice);
  }

  // mono: the voice takes over `note` (held under `key`), the key on top of the stack, from `at` (none: now). While
  // another key was held (`held`) it glides there from where it is, in legato its envelopes go on, else they start
  // again; in its release (back-to-back notes too: a key released at the time of the next one) it plays it at once
  // (Always is off) and they start again. False when a new voice plays it: its release is over by then (the note
  // starts from silence, from the Phase of each oscillator), or its envelopes would start again as others than the
  // knobs', with other sources or through an attack under MIN_TAKE_ATTACK (a glide in legato keeps it). That new
  // voice glides on from where the one before is, the rest of it is a new note: the phases of its oscillators,
  // its noise, its filter at rest, its LFOs and ENV 2 and 3 from their starts
  private takeOver(note: Note, key: string, held: boolean, at?: number) {
    const { mono } = this;
    if (!mono) return false;
    const { voice } = mono;
    const again = !held || !this.config.$legato.value;
    if (!voice.outlives(timeOf(this.config.clock, at))) return false;
    if (again && !this.canRetrigger(voice)) return false;
    this.handOver(voice, note, key, held ? this.config.$portamento.value / 1000 : 0, again, at);
    return true;
  }

  // the voice plays the velocity of `key` from `at` (none: now; VELO and its amp glide there in 10 ms)
  private takeVelocity(voice: Voice, key: string, at?: number) {
    const velocity = this.velocityOf(key);
    const { level, amp } = velocity;
    const same = level === voice.velocity.level && amp === voice.velocity.amp;
    voice.velocity = velocity;
    if (!same) this.config.setVelocity([voice.id], { level, amp }, at);
  }

  // the voice plays the NOTE of `note` from `time` (seconds of the context): with Legato of NOTE where its pitch
  // glides (`seconds`) gliding there alike from where it is, else in 10 ms (nothing when it is there)
  private takeNote(voice: Voice, note: Note, seconds: number, time: number) {
    const { x, level } = this.noteOf(note);
    const glides = seconds > 0 && this.config.$note.value.legato;
    const same =
      !glides && x === voice.noteX.to && level === voice.noteLevel && glideShare(voice.noteX, time) === 1;
    voice.noteX = glides ? { from: voice.noteXAt(time), to: x, start: time, seconds } : steady(x, time);
    voice.noteLevel = level;
    if (same) return;
    const told = voiceNote(voice.noteX, level);
    // (no route reads it: nothing to tell its voice until one does)
    if (voice.readsNote) this.config.setNote([voice.id], told, time);
    else voice.staleNote(told, time, this.config.clock.currentTime);
  }

  // mono: `note` (held under `key`) on top of `stack` from `at`, its voice takes it over, else a new voice plays it
  private playMono(note: Note, key: string, held: boolean, stack: string[], at?: number) {
    if (this.takeOver(note, key, held, at)) return;
    const voice = this.startVoice(note, key, true, at);
    this.mono = voice && { voice, stack };
  }

  // a note of `source` from `at` (seconds of the context: the track sends its notes ahead of their time; none:
  // now). One played before the oscillator is ready is not played (nor later); paused, it waits for resume (at
  // its velocity)
  onPress = (note: Note, velocity = DEFAULT_VELOCITY, source: NoteSource = 'keys', at?: number) => {
    const key = sourceKey(source, note);
    this.velocities.set(key, velocity);
    if (this.waiting) {
      if (!this.waiting.includes(key)) this.waiting.push(key);
      return;
    }
    if (!this.config.isReady()) return;
    // the released voices whose release is over are not counted (their ended message is on its way)
    const now = timeOf(this.config.clock, at);
    this.released = this.released.filter((voice) => voice.releaseEnd > now);
    if (this.config.$maxVoices.value !== 1) {
      this.startVoice(note, key, true, at);
      return;
    }
    // mono: the key goes on top of the stack (pressed again, from where it was)
    const stack = this.mono?.stack.filter((item) => item !== key) ?? [];
    const held = stack.length > 0;
    stack.push(key);
    if (this.mono) this.mono.stack = stack;
    this.playMono(note, key, held, stack, at);
  };

  // a note of `source` released at `at` (none: now)
  onRelease = (note: Note, source: NoteSource = 'keys', at?: number) => {
    const key = sourceKey(source, note);
    this.velocities.delete(key);
    if (this.waiting) {
      this.waiting = this.waiting.filter((item) => item !== key);
      return;
    }
    const { mono } = this;
    const index = mono ? mono.stack.indexOf(key) : -1;
    if (mono && index >= 0) {
      mono.stack.splice(index, 1);
      // a key below the top: the voice plays on
      if (index < mono.stack.length) return;
      // the key on top: the voice goes back to the key below as if it were pressed, the last key releases it
      const top = mono.stack[mono.stack.length - 1];
      if (top !== undefined) {
        this.playMono(noteOfKey(top), top, true, mono.stack, at);
        return;
      }
    }
    const voice = this.voices[key];
    // the voice of a stolen note has already stopped (or it ended by itself), the held ones keep playing
    if (!voice) return;
    this.letGo(key, voice, at);
    this.released.push(voice);
  };

  // the voice of a held key no longer plays it: its key is released (at `at`, none: now), or it ended by itself (its
  // node is off, the release only tells the fx when)
  private letGo(key: string, voice: Voice, at?: number) {
    voice.stop(at);
    delete this.voices[key];
    const held = Object.keys(this.voices).length;
    // the fx release their envelopes with the last note (at its release), in legato with the last key of the
    // phrase
    if (this.last && (this.phrase ? held === 0 : voice === this.last)) {
      this.fxRelease = voice;
      this.followFx();
    }
    // the last key of a legato phrase: the next note starts a new one
    if (held === 0) this.phrase = undefined;
  }

  // Poly came to 1 or left it: the voice of mono plays on as a voice of its note (its other keys release
  // nothing), the next note follows the new mode
  leaveMono() {
    this.mono = null;
    this.phrase = undefined;
  }

  // a preset switch: every voice fades out (20 ms, as a stolen one), the fx follow no note; the keys held wait
  // for resume, with those pressed meanwhile (a voice now would play the tables of the preset before)
  pause() {
    if (this.waiting) return;
    this.waiting = this.mono ? [...this.mono.stack] : Object.keys(this.voices);
    this.sounding.forEach((voice) => voice.immediatelyStop());
    this.voices = {};
    this.released = [];
    this.mono = null;
    this.phrase = undefined;
    this.last = null;
    this.fxRelease = null;
    this.fxWaiting = [];
    this.stopTimers();
    this.config.$fxNote.next(null);
    this.config.onCount();
  }

  // the next preset is ready: the keys still held start on it as pressed together (no glide between them), in
  // its mode (in mono the last one pressed, the others under it); none before the oscillator is ready
  resume() {
    const keys = this.waiting;
    this.waiting = null;
    if (!keys?.length || !this.config.isReady()) return;
    if (this.config.$maxVoices.value !== 1)
      keys.forEach((key) => this.startVoice(noteOfKey(key), key, false));
    else {
      const top = keys[keys.length - 1];
      this.playMono(noteOfKey(top), top, false, keys);
    }
    this.config.onCount();
  }

  // the fx wait for no timer (another one comes, the synth paused or destroyed)
  stopTimers() {
    this.fxTimer?.();
    this.fxTimer = null;
  }

  // every voice has ended (its processor posted it): a preset switch waits for those it faded out
  get silent() {
    return this.sounding.size === 0;
  }

  // the sounding voices: held and released, the stolen ones fade out uncounted
  get voicesCount() {
    return Object.keys(this.voices).length + this.released.length;
  }

  setParam = (osc: number, param: OscParam, value: number) =>
    this.sounding.forEach((voice) => voice.setParam(osc, param, value));

  // the voices whose routes changed, one event for each set of routes
  setRoutes = (routes: ModRoute[], filter: VoiceFilterOptions | null) => {
    const changed = new Map<string, { routes: VoiceRoute[]; voices: number[] }>();
    this.sounding.forEach((voice) => {
      const next = voice.nextRoutes(routes, filter);
      if (!next) return;
      const same = changed.get(next.json) ?? { routes: next.routes, voices: [] };
      same.voices.push(voice.id);
      changed.set(next.json, same);
    });
    changed.forEach(({ routes: next, voices }) => this.config.setRoutes(voices, next));
    // a voice notes took over while no route read its NOTE: the one it has now (a glide from its time, where it is),
    // then those of the notes sent ahead, each from its time
    this.sounding.forEach((voice) => {
      if (!voice.readsNote || voice.staleNotes.length === 0) return;
      voice.staleNotes.forEach(({ note, time }) => this.config.setNote([voice.id], note, time));
      voice.staleNotes = [];
    });
  };

  // the knobs of the filter changed (null: off): the voices glide to them
  setFilter = (filter: VoiceFilterOptions | null) =>
    this.config.setFilter(
      [...this.sounding].map((voice) => voice.id),
      filter
    );

  // the knobs of a module changed (the noise, the sub: the voices that play one glide to its level and its pan, take
  // its pitch): to the voices that play it
  setKnobs = <M extends KnobsModule>(module: M, values: VoiceModuleKnobs[M]) =>
    this.config.setKnobs(
      [...this.sounding].filter((voice) => voice.plays(module)).map((voice) => voice.id),
      module,
      values
    );
}

export const synth = ({
  synthCore: [{ clock, wavetables, seed }],
  inputController: [{ $onPress, $onRelease, $bend }],
  transport: [{ $tempo }],
  envelopes: [{ $envelopes, $velocity, $note }],
  lfo,
  modulation: [{ $routes, $macros, $macroMoves, liveMacros }],
  oscillator: oscillators,
  noise: [noise],
  sub: [sub],
  filter: [{ voiceFilter, $voiceFilter }],
}: Deps) =>
  rxModel(() => {
    const $maxVoices = new PrimitiveBS<number>(8);
    const $portamento = new PrimitiveBS<number>(0);
    const $legato = new PrimitiveBS<boolean>(false);
    // the range of the pitch bend: semitones down and up
    const $bendDown = new PrimitiveBS<number>(PITCH_BEND_DEFAULT);
    const $bendUp = new PrimitiveBS<number>(PITCH_BEND_DEFAULT);
    const $voicesCount = new PrimitiveBS<number>(0);
    const $fxNote = new BehaviorSubject<FxNote | null>(null);
    const $voiceStarts = new Subject<VoiceStart>();

    // move to another module
    const voicingContext: VoicingContext = {
      clock,
      createVoice: wavetables.createVoice,
      setRoutes: wavetables.setRoutes,
      setFilter: wavetables.setFilter,
      setVelocity: wavetables.setVelocity,
      setNote: wavetables.setNote,
      setKnobs: wavetables.setKnobs,
      isReady: () => wavetables.$status.value === 'ready',
      seed,
      $maxVoices,
      $legato,
      $portamento,
      $envelopes,
      tempo: () => $tempo.value,
      $velocity,
      $note,
      $routes,
      voiceFilter,
      lfoRanges: () => lfo[0].$ranges.value,
      $fxNote,
      $voiceStarts,
      oscillators: oscillators.map(([osc]) => osc),
      noise,
      sub,
      onCount: () => $voicesCount.next(voicing.voicesCount),
    };
    const voicing = new Voicing(voicingContext);
    // the LFOs of the last note on the main thread (the marks of the knobs, the chart of an LFO), their knobs moved
    // by the macros as they sound (a line of the track too)
    const noteLfos = noteLfosOf(clock.sampleRate, lfo, $fxNote, $routes, liveMacros);

    return {
      $maxVoices,
      $portamento,
      $legato,
      $bendDown,
      $bendUp,
      $voicesCount,
      $fxNote,
      $voiceStarts,
      voicing,
      noteLfos: noteLfos.lfos,
      followNoteLfos: noteLfos.follow,
    };
  })
    .actions(({ $maxVoices, $portamento, $legato, $bendDown, $bendUp, $voicesCount, voicing }) => ({
      setMaxVoices: (value: number) => {
        if (value === 1) featureUsed('voicing', 'mono');
        $maxVoices.next(value);
      },
      setPortamento: (value: number) => {
        if (value > 0) featureUsed('voicing', 'portamento');
        $portamento.next(value);
      },
      setLegato: (value: boolean) => {
        if (value) featureUsed('voicing', 'legato');
        $legato.next(value);
      },
      setBendDown: (value: number) => $bendDown.next(value),
      setBendUp: (value: number) => $bendUp.next(value),
      setVoicesCount: (value: number) => $voicesCount.next(value),
      // a preset switch (soundSwitch): silence, the keys wait for the next preset; it is ready: they start on it
      pause: () => voicing.pause(),
      resume: () => voicing.resume(),
      // the fx follow a note of the track whose time has come (the track ticks while it plays: the timer of a
      // hidden page waits a second)
      followFx: () => voicing.followFx(),
    }))
    .subscriptions(({ voicing, $maxVoices, $bendDown, $bendUp, followNoteLfos }, { setVoicesCount }) => {
      // the routes of the pitch of a source keep its knobs (`$pitch`) within their range from their values: the notes
      // with such routes take their bounds again (in the message of their detune); without one nothing is worked out
      const followPitchBounds = ($pitch: Observable<number[]>, kind: SourceKind, instance = 0) =>
        $pitch.pipe(distinctUntilChanged(isEqual), skip(1)).subscribe(() => {
          if (movesPitch($routes.value, kind, instance)) voicing.setRoutes($routes.value, voiceFilter());
        });
      return [
        ...followNoteLfos(),
        $onRelease.subscribe(({ note, source, at }) => {
          voicing.onRelease(note, source, at);
          setVoicesCount(voicing.voicesCount);
        }),
        $onPress.subscribe(({ note, velocity, source, at }) => {
          voicing.onPress(note, velocity, source, at);
          setVoicesCount(voicing.voicesCount);
        }),
        // Poly comes to 1 or leaves it while notes play
        $maxVoices
          .pipe(
            map((max) => max === 1),
            distinctUntilChanged(),
            skip(1)
          )
          .subscribe(() => voicing.leaveMono()),
        // the playing notes follow the routes (their amounts glide) and the filter: its knobs glide, its type and
        // on/off change the routes of the filter
        $routes.pipe(skip(1)).subscribe((routes) => voicing.setRoutes(routes, voiceFilter())),
        $voiceFilter.pipe(skip(1)).subscribe((filter) => {
          voicing.setFilter(filter);
          voicing.setRoutes($routes.value, filter);
        }),
        // the bounds of the routes to the knobs of the LFOs in BPM (a new tempo, BPM, TRIP or DOT): the notes with
        // such routes take them
        lfo[0].$ranges.pipe(skip(1)).subscribe(() => {
          if (movesLfoKnob($routes.value)) voicing.setRoutes($routes.value, voiceFilter());
        }),
        // the pitch bend of every note, in the engine node (on top of the detune of each oscillator, it glides
        // there; new notes start with it), at most every BEND_INTERVAL
        combineLatest([$bend, $bendDown, $bendUp])
          .pipe(
            map(([bend, down, up]) => bendCents(bend, down, up)),
            distinctUntilChanged(),
            skip(1),
            throttleTime(BEND_INTERVAL, clock.scheduler, { leading: true, trailing: true })
          )
          .subscribe((cents) => wavetables.setBend(cents)),
        // the curve of NOTE of the node (the glides of x of the voices read it; the diagonal it has until another one)
        $note
          .pipe(
            map(({ points }) => points),
            distinctUntilChanged(isEqual),
            skipWhile(isNoteDiagonal)
          )
          .subscribe((points) => wavetables.setNoteCurve(points)),
        // the macros of the node (the voices and the chain read them): their levels of now, then every move at its
        // time, the moves of a task in one message (the pieces of the lines of the track); the routes stay as they are
        $macroMoves
          .pipe(startWith<readonly MacroMove[]>([{ levels: [...$macros.value] }]))
          .subscribe((moves) => wavetables.setMacros(moves)),
        // the playing notes follow the knobs (the base of the params of each oscillator)
        ...oscillators.map(([{ $params }], osc) =>
          $params.pipe(pairwise()).subscribe(([previous, params]) =>
            OSC_PARAMS.forEach((param) => {
              if (params[param] !== previous[param]) voicing.setParam(osc, param, params[param]);
            })
          )
        ),
        // the playing notes follow the Warp of both oscillators (a new mode crossfades, the knob glides; of Sync
        // as it is)
        combineLatest(oscillators.map(([{ $warpMode, $warp }]) => combineLatest([$warpMode, $warp])))
          .pipe(
            map(([[mode1, warp1], [mode2, warp2]]) => ({ mode1, warp1, mode2, warp2 })),
            distinctUntilChanged(isEqual),
            skip(1)
          )
          .subscribe((knobs) => voicing.setKnobs('warp', knobs)),
        // the playing notes follow the pan of both oscillators (it glides)
        combineLatest(oscillators.map(([{ $pan }]) => $pan))
          .pipe(
            map(([pan1, pan2]) => ({ pan1, pan2 })),
            distinctUntilChanged(isEqual),
            skip(1)
          )
          .subscribe((knobs) => voicing.setKnobs('oscPan', knobs)),
        // the routes of the Warp of each oscillator while its mode is on: the notes with such routes take them when
        // it turns on, leave them when it turns Off
        ...oscillators.map(([{ $warpMode }], osc) =>
          $warpMode
            .pipe(
              map((mode) => mode !== 0),
              distinctUntilChanged(),
              skip(1)
            )
            .subscribe(() => {
              if (routesWarp($routes.value, osc)) voicing.setRoutes($routes.value, voiceFilter());
            })
        ),
        // the bounds of the routes of Semi and Fine of each oscillator
        ...oscillators.map(([{ $osc }], osc) =>
          followPitchBounds($osc.pipe(map(({ semi, fine }) => [semi, fine])), 'osc', osc)
        ),
        // the playing notes with a noise follow its knobs (its level and pan glide, its pitch steps), the bounds of the
        // routes of its Pitch and Fine
        noise.$params.pipe(skip(1)).subscribe((knobs) => voicing.setKnobs('noise', knobs)),
        followPitchBounds(noise.$noise.pipe(map(({ pitch, fine }) => [pitch, fine])), 'noise'),
        // the playing notes with a sub follow its knobs, the bounds of the routes of its Coarse
        sub.$params.pipe(skip(1)).subscribe((knobs) => voicing.setKnobs('sub', knobs)),
        followPitchBounds(sub.$sub.pipe(map(({ coarse }) => [coarse])), 'sub'),
      ];
    })
    .plugins(
      urlSnapshotPlugin({
        prefix: 'v',
        modelToSnap: ({ $legato, $portamento, $maxVoices, $bendDown, $bendUp }) => {
          return {
            leg: $legato.value,
            port: $portamento.value,
            max: $maxVoices.value,
            bd: $bendDown.value,
            bu: $bendUp.value,
          };
        },
        applySnap: (snap, { $legato, $portamento, $maxVoices, $bendDown, $bendUp }) => {
          snap.leg !== undefined && $legato.next(snap.leg);
          snap.port !== undefined && $portamento.next(snap.port);
          snap.max !== undefined && $maxVoices.next(snap.max);
          snap.bd !== undefined && $bendDown.next(bendRangeFrom(snap.bd));
          snap.bu !== undefined && $bendUp.next(bendRangeFrom(snap.bu));
        },
      })
    )
    .destroy(({ voicing }) => voicing.stopTimers());

export const {
  ModelProvider: SynthProvider,
  useModel: useSynth,
  Context: SynthContext,
} = rxModelReact('synth', synth);

export type SynthModule = ReturnType<typeof useSynth>;
