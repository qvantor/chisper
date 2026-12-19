import { BehaviorSubject, combineLatest, Subject } from 'rxjs';
import { ArrayBS, PrimitiveBS } from '@chisper/rxjs-react';
import {
  Clip,
  clipHash,
  ClipResponse,
  emptyClip,
  FollowedClip,
  MacroId,
  MACROS,
  TEMPO_DEFAULT,
} from '@chisper/preset-schema';
import { appModel } from '../app/app/modules/app-module';
import { envelopes } from '../app/synth/common/modules/envelopes';
import { lfos } from '../app/synth/common/modules/lfos';
import { modulation } from '../app/synth/common/modules/modulation';
import { filter } from '../app/synth/filter/modules/filter';
import { fx } from '../app/synth/fx/modules/fx';
import type { SynthModule } from '../app/synth/common/modules/synth';
import type { LfoModule } from '../app/synth/common/modules/lfos';
import type { TransportModule } from '../app/synth/common/modules/transport';
import type { SoundSwitchModule } from '../app/synth/common/modules/sound-switch';
import type { FxNote } from '../app/synth/fx/effects/fx-modulation';
import { inputController } from '../app/synth/common/modules/input-controller';
import { noise } from '../app/synth/common/modules/noise';
import { oscillator } from '../app/synth/common/modules/oscillator';
import { sub } from '../app/synth/common/modules/sub';
import { synth } from '../app/synth/common/modules/synth';
import { synthCore } from '../app/synth/common/modules/synth-core';
import { transport } from '../app/synth/common/modules/transport';
import { midiController } from '../app/synth/common/modules/midi-controller';
import { midiLearn } from '../app/synth/common/midi-learn/midi-learn';
import { dirtyOf, track } from '../app/synth/track/modules/track';
import type { AuditionBlock, TrackModule } from '../app/synth/track/modules/track';
import type { CreateTrackClock } from '../app/synth/track/track-clock';
import type { LoadNoiseSample, LoadWavetable } from '../app/synth/services';
import type { AccountModule } from '../app/account/modules/account';
import type { AccountUser } from '../app/account/services/api';
import { initModel } from './model-registry';
import { MessageChannelStub } from './worker-stub';

export { initModel, stopModels } from './model-registry';

// the wavetable oscillator gets a stub channel (jsdom has no MessageChannel): it loads and gets ready
export const createSynthCore = () =>
  initModel(
    synthCore({ wavetables: { createChannel: () => new MessageChannelStub() as unknown as MessageChannel } }),
    'synthCore',
    undefined
  );

// the tempo and the transport on the clock of a synth core
export const createTransport = (synthCoreModule = createSynthCore()) =>
  initModel(transport({ synthCore: synthCoreModule }), 'transport', undefined);

export const createInputController = () => initModel(inputController(), 'inputController', undefined);

// the wavetable never loads by default: specs set tables themselves and there is no fetch in jsdom
export const createOscillator = (
  synthCoreModule = createSynthCore(),
  name = 'osc1',
  initial = { active: true, initialWavePath: ['default'] },
  loadWavetable: LoadWavetable = () => new Promise(() => undefined)
) => initModel(oscillator({ synthCore: synthCoreModule, loadWavetable }), name, initial);

// the noise: its sample never loads by default (no fetch in jsdom)
export const createNoise = (
  synthCoreModule = createSynthCore(),
  loadNoiseSample: LoadNoiseSample = () => new Promise(() => undefined)
) => initModel(noise({ synthCore: synthCoreModule, loadNoiseSample }), 'noise', undefined);

// the sub (its shapes go to the wavetable oscillator of the synth core as it switches them on)
export const createSub = (synthCoreModule = createSynthCore()) =>
  initModel(sub({ synthCore: synthCoreModule }), 'sub', undefined);

export const createFilter = (synthCoreModule = createSynthCore()) =>
  initModel(filter({ synthCore: synthCoreModule }), 'filter', undefined);

export const createEnvelopes = (transportModule = createTransport()) =>
  initModel(envelopes({ transport: transportModule }), 'env', undefined);

export const createModulation = () => initModel(modulation(), 'mod', undefined);

export const createLfos = (
  synthCoreModule = createSynthCore(),
  transportModule = createTransport(synthCoreModule)
) => initModel(lfos({ synthCore: synthCoreModule, transport: transportModule }), 'lfo', undefined);

// the whole voice chain: synth core, the transport, input, envelopes, the LFOs, modulation, both oscillators, the
// noise, the sub and the filter (the loaders of their tables and its sample: never by default)
export const createSynth = (
  initialWavePath = ['default'],
  loadWavetable?: LoadWavetable,
  loadNoiseSample?: LoadNoiseSample
) => {
  const synthCoreModule = createSynthCore();
  const transportModule = createTransport(synthCoreModule);
  const inputControllerModule = createInputController();
  const envelopesModule = createEnvelopes(transportModule);
  const lfosModule = createLfos(synthCoreModule, transportModule);
  const modulationModule = createModulation();
  const osc1 = createOscillator(synthCoreModule, 'osc1', { active: true, initialWavePath }, loadWavetable);
  const osc2 = createOscillator(synthCoreModule, 'osc2', { active: false, initialWavePath }, loadWavetable);
  const noiseModule = createNoise(synthCoreModule, loadNoiseSample);
  const subModule = createSub(synthCoreModule);
  const filterModule = createFilter(synthCoreModule);
  const synthModule = initModel(
    synth({
      synthCore: synthCoreModule,
      transport: transportModule,
      inputController: inputControllerModule,
      envelopes: envelopesModule,
      lfo: lfosModule,
      modulation: modulationModule,
      oscillator: [osc1, osc2],
      noise: noiseModule,
      sub: subModule,
      filter: filterModule,
    }),
    'synth',
    undefined
  );
  return {
    synthCore: synthCoreModule,
    transport: transportModule,
    inputController: inputControllerModule,
    envelopes: envelopesModule,
    lfos: lfosModule,
    modulation: modulationModule,
    filter: filterModule,
    osc1,
    osc2,
    noise: noiseModule,
    sub: subModule,
    synth: synthModule,
  };
};

// a clock of the track the spec ticks: tick() runs a tick of the player while it was started
export const createTestClock = () => {
  const clock = {
    running: false,
    onTick: () => undefined as void,
    tick: () => clock.running && clock.onTick(),
  };
  const create: CreateTrackClock = (onTick) => {
    clock.onTick = onTick;
    return {
      start: () => (clock.running = true),
      stop: () => (clock.running = false),
      destroy: () => (clock.running = false),
    };
  };
  return { clock, create };
};

// the track on the synth of `createSynth`, its clock ticked by the spec
export const createTrack = (
  modules: ReturnType<typeof createSynth>,
  loadClip: (id: string) => Promise<ClipResponse> = () => Promise.reject(new Error('no clip'))
) => {
  const { clock, create } = createTestClock();
  const module = initModel(
    track({
      app: initModel(appModel(), 'appModel', undefined),
      synthCore: modules.synthCore,
      transport: modules.transport,
      inputController: modules.inputController,
      synth: modules.synth,
      modulation: modules.modulation,
      createClock: create,
      loadClip,
    }),
    'track',
    undefined
  );
  return { track: module, clock };
};

// a sound switch that applies a preset at once (no progress, never switching): the presets without the synth
export const immediateSoundSwitch = () =>
  [
    { $progress: new BehaviorSubject<number | null>(null), $switching: new BehaviorSubject<boolean>(false) },
    { switchSound: (apply: () => void) => apply() },
  ] as unknown as SoundSwitchModule;

// a track for the presets without the synth: an empty clip not saved (a spec puts its clip in); a save of it takes
// its id and hash and it tells a change as the track does, the clips of presets it is given are recorded. A clip
// heard from the list (auditionClip) is taken unless the spec blocks it (`$auditionBlocked`: REC, a MIDI Clock),
// `$auditioning` until endAudition, or keepAudition (the track free: it plays on); the clip of a preset taken by hand
// (takeClip) unless REC records (`$auditionBlocked` 'rec'), the one heard plays on; a pass of the clip heard is the
// spec's `$passes.next()` (one played once, `playAudition(true)`, stops the track as the track does)
// the account model as the presets see it: its user (null: a guest), the sign-in asked (a spec signs in by `$user`)
export const fakeAccount = (user: AccountUser | null = null) =>
  [
    {
      $user: new BehaviorSubject<AccountUser | null>(user),
      $signInOpen: new BehaviorSubject(false),
      available: true,
    },
    { openSignIn: jest.fn(), sessionGone: jest.fn() },
  ] as unknown as AccountModule;

export const fakeTrack = () => {
  const $clip = new BehaviorSubject<Clip>(emptyClip(TEMPO_DEFAULT));
  const $id = new PrimitiveBS<string | null>(null);
  const $savedHash = new PrimitiveBS<string | null>(null);
  const $dirty = new PrimitiveBS<boolean>(false);
  const $auditioning = new PrimitiveBS<boolean>(false);
  const $auditionBlocked = new PrimitiveBS<AuditionBlock | null>(null);
  const $playing = new PrimitiveBS<boolean>(false);
  // Play of the track (its loop, or the clip of a preset heard)
  const $armed = new PrimitiveBS<boolean>(false);
  // the piano roll over the synth (the presets browser and it: one at a time)
  const $rollOpen = new PrimitiveBS<boolean>(false);
  // the Stop of the track (its action, not the stops of the browser's steps)
  const $stops = new Subject<void>();
  // the clip heard came to the end of a pass (a spec tells it); whether it plays one pass alone
  const $passes = new Subject<void>();
  let once = false;
  $passes.subscribe(() => {
    if (!once) return;
    $armed.next(false);
    $playing.next(false);
  });
  // the macros a hand took from the lines of the clip until Stop (a spec sets them)
  const $takenOver = new ArrayBS<boolean[]>(MACROS.map(() => false));
  // the clip of a link not there for this browser (a spec sets it); whether the clip saved is private
  const $linkMissing = new BehaviorSubject<string | null>(null);
  const $clipPrivate = new PrimitiveBS<boolean>(false);
  combineLatest([$clip, $savedHash]).subscribe(([clip, hash]) => $dirty.next(dirtyOf(clip, hash)));
  const setSaved = jest.fn((id: string, clip: Clip, isPrivate?: boolean) => {
    $id.next(id);
    $savedHash.next(clipHash(clip));
    if (isPrivate !== undefined) $clipPrivate.next(isPrivate);
  });
  // clips that followed a preset of the account: the clip held as the server has it now (no clip aside here)
  const clipsFollowed = jest.fn((clips: readonly FollowedClip[]) => {
    const followed = clips.find(({ id }) => id === $id.value);
    if (followed?.to) {
      $id.next(followed.to);
      $clipPrivate.next(false);
    } else if (followed) $clipPrivate.next(followed.private);
  });
  const auditionClip = jest.fn(() => {
    if ($auditionBlocked.value !== null) return false;
    $playing.next(false);
    $auditioning.next(true);
    return true;
  });
  const playAudition = jest.fn((playOnce = false) => {
    if (!$auditioning.value) return;
    once = playOnce;
    $armed.next(true);
    $playing.next(true);
  });
  const setAuditionOnce = jest.fn((playOnce: boolean) => {
    if ($auditioning.value) once = playOnce;
  });
  const holdAudition = jest.fn(() => {
    $armed.next(false);
    $playing.next(false);
  });
  const endAudition = jest.fn(() => {
    if (!$auditioning.value) return;
    $auditioning.next(false);
    $playing.next(false);
    $armed.next(false);
  });
  const keepAudition = jest.fn(() => {
    if ($auditioning.value) $auditioning.next(false);
  });
  const takeClip = jest.fn(() => {
    if ($auditionBlocked.value === 'rec') return false;
    if ($auditioning.value) $auditioning.next(false);
    return true;
  });
  const play = jest.fn(() => {
    $armed.next(true);
    $playing.next(true);
  });
  const stop = jest.fn(() => {
    if ($auditioning.value) endAudition();
    else {
      $armed.next(false);
      $playing.next(false);
    }
    $stops.next();
  });
  return [
    {
      $clip,
      $id,
      $savedHash,
      $dirty,
      $auditioning,
      $auditionBlocked,
      $playing,
      $armed,
      $rollOpen,
      $stops,
      $passes,
      $takenOver,
      $linkMissing,
      $clipPrivate,
      // where the output plays in the loop: its start while it plays (a spec sets another)
      positionAt: jest.fn(() => ($playing.value ? 0 : null)),
    },
    {
      setSaved,
      clipsFollowed,
      setName: jest.fn((name: string) => $clip.next({ ...$clip.value, name })),
      loadById: jest.fn(async () => undefined),
      setRollOpen: jest.fn((open: boolean) => $rollOpen.next(open)),
      openPresetClip: jest.fn(),
      auditionClip,
      playAudition,
      setAuditionOnce,
      holdAudition,
      endAudition,
      keepAudition,
      takeClip,
      play,
      stop,
      resumeLine: jest.fn((id: MacroId) =>
        $takenOver.next($takenOver.value.map((taken, k) => taken && MACROS[k] !== id))
      ),
    },
  ] as unknown as TrackModule;
};

// an input controller with onPress/onRelease spied, for the controllers that feed it
export const createSpiedInputController = () => {
  const module = createInputController();
  const [, actions] = module;
  const onPress = jest.spyOn(actions as Pick<typeof actions, 'onPress'>, 'onPress');
  const onRelease = jest.spyOn(actions as Pick<typeof actions, 'onRelease'>, 'onRelease');
  return { module, onPress, onRelease };
};

// the fx model with the routes of a modulation model, the LFOs and the last note of the synth: a subject the spec
// drives
export const createFx = (
  synthCoreModule = createSynthCore(),
  modulationModule = createModulation(),
  lfos?: LfoModule,
  transport?: TransportModule
) => {
  const transportModule = transport ?? createTransport(synthCoreModule);
  const lfosModule = lfos ?? createLfos(synthCoreModule, transportModule);
  const $fxNote = new BehaviorSubject<FxNote | null>(null);
  const synthModule = [{ $fxNote }, {}] as unknown as SynthModule;
  const fxModule = initModel(
    fx({
      synthCore: synthCoreModule,
      transport: transportModule,
      synth: synthModule,
      lfo: lfosModule,
      modulation: modulationModule,
    }),
    'fx',
    undefined
  );
  return {
    fx: fxModule,
    modulation: modulationModule,
    lfos: lfosModule,
    transport: transportModule,
    $fxNote,
  };
};

// the whole synth with the fx, a MIDI input (midi-controller: provideMidiAccess before) and MIDI Learn over them
export const createMidiLearn = () => {
  const synthModules = createSynth();
  const { fx: fxModule } = createFx(
    synthModules.synthCore,
    synthModules.modulation,
    synthModules.lfos,
    synthModules.transport
  );
  const midi = initModel(
    midiController({ inputController: synthModules.inputController, transport: synthModules.transport }),
    'midiController',
    {}
  );
  const learn = initModel(
    midiLearn({
      midiController: midi,
      synthCore: synthModules.synthCore,
      transport: synthModules.transport,
      envelopes: synthModules.envelopes,
      lfo: synthModules.lfos,
      modulation: synthModules.modulation,
      oscillators: [synthModules.osc1, synthModules.osc2],
      noise: synthModules.noise,
      sub: synthModules.sub,
      filter: synthModules.filter,
      synth: synthModules.synth,
      fx: fxModule,
    }),
    'midiLearn',
    undefined
  );
  return { ...synthModules, fx: fxModule, midi, learn };
};
