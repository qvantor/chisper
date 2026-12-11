import { fromEvent, merge } from 'rxjs';
import { PrimitiveBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import { number } from '@chisper/math';
import { featureUsed, setEngineStatus } from '../../../common/services/analytics';
import { unsupportedReason } from '../../fx/effects/load-worklet';
import { underrunEvents, watchDropouts } from '../latency/dropouts';
import { keepNormalLatency, LATENCY_HINTS, readLatencyMode, resolveLatency } from '../latency/latency';
import { createChain } from '../chain/chain';
import { createEngineNode } from '../engine/engine-node';
import { LIMITER_STAGE, MasterStage } from '../chain/chain-params';
import { keepMasterStage, readMasterStage } from '../master/master-stage';
import {
  createWavetableEngine,
  WavetableEngine,
  WavetableEngineDependencies,
} from '../wavetable/wavetable-engine';
import type { Chain } from '../chain/chain';
import { contextClock, SynthClock } from '../clock/synth-clock';

// browsers (iOS Safari especially) keep the context suspended until a user gesture,
// and iOS suspends/interrupts it again when the page goes to the background
const resumeOnGesture = (audioCtx: AudioContext) =>
  merge(
    fromEvent(document, 'pointerdown'),
    fromEvent(document, 'touchend'),
    fromEvent(document, 'keydown'),
    fromEvent(document, 'visibilitychange')
  ).subscribe(() => {
    if (document.visibilityState !== 'visible' || audioCtx.state === 'running') return;
    // play through the iOS silent switch (Safari 16.4+)
    const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
    if (audioSession) audioSession.type = 'playback';
    audioCtx.resume().catch(() => undefined);
  });

interface Dependencies {
  wavetables?: WavetableEngineDependencies;
}

// seconds of a latency of the context as ms to a tenth (none: null)
const roundMs = (seconds: number | undefined) =>
  typeof seconds === 'number' ? number.round(seconds * 1000, 10) : null;

export const synthCore = ({ wavetables: wavetableDependencies }: Dependencies = {}) =>
  rxModel(() => {
    // null: the browser picks its own (latency.ts)
    const latency = resolveLatency();
    const audioCtx = new AudioContext(latency ? { latencyHint: LATENCY_HINTS[latency] } : undefined);
    // the whole path of the sound in one worklet node with one core (engine-node.ts), loaded at the start: the
    // oscillators of every voice (the filter is in each), their sum through the fx chain (its slots are told by the
    // fx model), the master gain and the limiter, the last stage. The analysers tap its output, they show what is
    // played; until it has loaded nothing sounds
    // the time the models read: the context's
    const clock = contextClock(audioCtx);
    const engine = createEngineNode(audioCtx);
    const chain = createChain(clock, engine);
    const { output } = engine;
    // the last stage of the chain (the limiter, or the soft clip in its place): its status (failed: the module, or
    // the stage itself in the core)
    const masterLimiter = { $status: chain.status(LIMITER_STAGE) };
    const wavetables = createWavetableEngine(engine, wavetableDependencies);

    output.connect(audioCtx.destination);

    const $masterGain = new PrimitiveBS<number>(1);
    // the mode of the last stage, a setting of this machine (master-stage.ts)
    const $masterStage = new PrimitiveBS<MasterStage>(readMasterStage());
    // at low latency: the dropouts of the context so far (null: at normal, or the browser counts none), and
    // whether there were too many for this machine (the settings offer normal then)
    const $dropouts = new PrimitiveBS<number | null>(latency === 'low' ? underrunEvents(audioCtx) : null);
    const $dropoutWarning = new PrimitiveBS<boolean>(false);
    // the output silenced by a preset switch, from its mute to its unmute
    const $muted = new PrimitiveBS<boolean>(false);

    return {
      audioCtx,
      clock,
      $dropouts,
      $dropoutWarning,
      $muted,
      chain,
      engine,
      masterLimiter,
      output,
      wavetables,
      $masterGain,
      $masterStage,
    };
  })
    .actions(({ $masterGain, $masterStage, $dropoutWarning, $muted, chain, engine }) => {
      return {
        setMasterGain: (value: number) => $masterGain.next(value),
        // the last stage chosen (the keys of the settings): kept on this machine, the node switches as it plays
        setMasterStage: (stage: MasterStage) => {
          if ($masterStage.value === stage) return;
          featureUsed('master_stage', stage);
          keepMasterStage(stage);
          $masterStage.next(stage);
        },
        // a preset switch (soundSwitch) silences the output after the tails of the fx, before the limiter: it
        // fades out in `seconds` from now, then opens again at once
        mute: (seconds: number) => {
          chain.mute(seconds);
          $muted.next(true);
        },
        unmute: () => {
          chain.unmute();
          $muted.next(false);
        },
        // the user answered the warning (it isn't shown again)
        dismissDropoutWarning: () => $dropoutWarning.next(false),
        // loads the engine again if it failed, makes its last stage again if that did (each only then): one Retry
        // brings the sound back
        retryAudio: () => {
          engine.retry();
          chain.retryStage(LIMITER_STAGE);
        },
      };
    })
    .subscriptions(
      ({ $masterGain, $masterStage, $dropouts, $dropoutWarning, $muted, audioCtx, chain, wavetables }) => [
        resumeOnGesture(audioCtx),
        // the status of the engine for the analytics (the oscillators': unsupported without a Worker too), what its
        // first one after loading found
        wavetables.$status.subscribe((status) =>
          setEngineStatus(status, () => ({
            reason: status === 'unsupported' ? unsupportedReason(audioCtx) : null,
            secure: window.isSecureContext ?? null,
            sampleRate: audioCtx.sampleRate,
            baseLatency: roundMs(audioCtx.baseLatency),
            outputLatency: roundMs(audioCtx.outputLatency),
          }))
        ),
        $masterGain.subscribe((value) => chain.setMasterGain(value)),
        $masterStage.subscribe((stage) => chain.setMasterStage(stage)),
        // too many dropouts at low: auto keeps normal from the next start on (those of a preset switch aren't
        // counted)
        ...($dropouts.value === null
          ? []
          : [
              watchDropouts(
                audioCtx,
                $muted,
                (count) => $dropouts.next(count),
                () => {
                  if (readLatencyMode() === 'auto') keepNormalLatency();
                  $dropoutWarning.next(true);
                }
              ),
            ]),
      ]
    )
    .destroy(({ chain, engine, wavetables }) => {
      chain.destroy();
      wavetables.destroy();
      engine.destroy();
    });

export const {
  ModelProvider: SynthCoreProvider,
  useModel: useSynthCore,
  Context: SynthCoreContext,
} = rxModelReact('synthCore', synthCore);

export type SynthCoreModule = ReturnType<typeof useSynthCore>;

// what the models of the sound take of a core: its clock, the voices and the chain. The synth core's, or the one of
// a render of the track (render-core.ts) that plays a copy of them
export interface SoundCore {
  clock: SynthClock;
  wavetables: WavetableEngine;
  chain: Chain;
  // what its notes draw at random (a render: one seed, the same samples; none: the synth, at random)
  seed?: number;
}
export type SoundCoreModule = readonly [SoundCore, ...unknown[]];
