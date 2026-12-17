import { wasmCore } from '../../../../test-utils/wasm';
import { FX_KINDS, LFO_STATE, neutralState } from '../chain/chain-params';
import { createEngineWasm, EngineExports } from '../engine/engine-wasm';
import { ENV, lfoStateValues, NO_LOOPBACK } from '../lfo/lfo-curve';
import type { VoiceEvent, VoicesReportMessage } from './voice-options';
import { prewarmVoices, WarmVoices, WarmVoicesFactory } from './voices-prewarm';
import {
  createOscScope,
  createTableStoreWasm,
  createVoiceScopeWasm,
  TableStoreWasm,
  VoiceSharedWasm,
} from './wavetable-osc-wasm';

const RATE = 48000;

// one instance for the spec file, as the scope of a context
const core = wasmCore<EngineExports>('engine');

// a scope on the core with some of its exports recorded (the arguments of each call), and a store of it as the
// one of a worklet (made before the calls are recorded)
const counted = <K extends keyof EngineExports>(names: K[]) => {
  const calls = Object.fromEntries(names.map((name) => [name, [] as unknown[][]])) as Record<K, unknown[][]>;
  const spied = Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => {
        calls[name].push(args);
        return (core[name] as (...all: unknown[]) => unknown)(...args);
      },
    ])
  );
  const scope = createOscScope({ ...core, ...spied } as EngineExports);
  const store = createTableStoreWasm(scope);
  names.forEach((name) => calls[name].splice(0));
  return { scope, store, calls };
};

// the voices of the warm-up in a scope of voices, what they were told and what they told
const recorded = (scope: ReturnType<typeof createOscScope>) => {
  const made: { store: TableStoreWasm; shared: VoiceSharedWasm }[] = [];
  const log: string[] = [];
  const applied: VoiceEvent[][] = [];
  const frames: number[] = [];
  const told: VoicesReportMessage[] = [];
  const factory: WarmVoicesFactory = (store, shared) => {
    made.push({ store, shared });
    const voices = createVoiceScopeWasm(scope, RATE, store, shared);
    return {
      apply: (events) => {
        log.push('apply');
        applied.push(events);
        voices.apply(events);
      },
      process: (frame, outL, outR) => {
        log.push('process');
        frames.push(frame);
        expect(outL).toHaveLength(128);
        expect(outR).toHaveLength(128);
        voices.process(frame, outL, outR);
      },
      reports: () => {
        log.push('reports');
        const report = voices.reports();
        if (report) told.push(report);
      },
      free: () => {
        log.push('free');
        voices.free();
      },
    };
  };
  return { factory, made, log, applied, frames, told };
};

describe('the warm-up of the voices', () => {
  it('renders a voice alone, one warped, one of Quantize, one of Sync, one of PD and one of PWM swept, then the voices of a scope of its own, and frees what it made', () => {
    const { scope, store, calls } = counted([
      'osc_store_new',
      'osc_store_free',
      'osc_shared_new',
      'osc_shared_free',
      'osc_voice_new',
      'osc_voice_process',
      'osc_voice_free',
      'osc_scope_new',
      'osc_scope_process',
      'osc_scope_fail',
      'osc_scope_free',
    ]);
    const before = store.stats();
    prewarmVoices(scope, store, RATE);
    expect(Object.fromEntries(Object.entries(calls).map(([name, all]) => [name, all.length]))).toEqual({
      osc_store_new: 1,
      osc_store_free: 1,
      osc_shared_new: 1,
      osc_shared_free: 1,
      osc_voice_new: 6,
      osc_voice_process: 52,
      osc_voice_free: 6,
      osc_scope_new: 1,
      osc_scope_process: 6,
      osc_scope_fail: 0,
      osc_scope_free: 1,
    });
    // (the same blocks of 128 frames of each voice alone: the warped one and those of Quantize, Sync and PD across
    // the frames at the same pitches; then two of PWM, its pitch swept up and down)
    expect(calls.osc_voice_process.map(([, , , frame, frames]) => [frame, frames])).toEqual([
      ...[0, 1, 2, 3, 4].flatMap(() => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((index) => [index * 128, 128])),
      [0, 128],
      [128, 128],
    ]);
    // (the blocks of the scope of 128 frames, one after another)
    expect(calls.osc_scope_process.map(([, , , frame, frames]) => [frame, frames])).toEqual(
      [0, 1, 2, 3, 4, 5].map((index) => [index * 128, 128])
    );
    // (on a store and a shared of its own: the store of the scope has no table of it)
    const [[warmStore]] = calls.osc_store_free;
    expect(warmStore).not.toBe(store.handle);
    expect(calls.osc_scope_free[0].slice(1)).toEqual([warmStore, calls.osc_shared_free[0][0]]);
    expect(store.stats()).toEqual(before);
    store.free();
  });

  it('runs at the rates of a context', () => {
    const { scope, store, calls } = counted(['osc_scope_fail']);
    [44100, 96000, 192000].forEach((rate) => prewarmVoices(scope, store, rate));
    expect(calls.osc_scope_fail).toHaveLength(0);
    store.free();
  });

  it('gives the kernels of the noise its store built to the store of the scope, before it frees its own', () => {
    const { scope, store, calls } = counted(['osc_store_take_kernels', 'osc_store_free']);
    const order: string[] = [];
    const { osc_store_take_kernels: take, osc_store_free: free } = scope.exports;
    Object.assign(scope.exports, {
      osc_store_take_kernels: (...args: [number, number]) => {
        order.push('take');
        return take(...args);
      },
      osc_store_free: (handle: number) => {
        order.push('free');
        return free(handle);
      },
    });
    prewarmVoices(scope, store, RATE);
    expect(order).toEqual(['take', 'free']);
    expect(calls.osc_store_take_kernels).toEqual([[store.handle, calls.osc_store_free[0][0]]]);
    store.free();
  });

  it('renders the voices in what its factory makes, on its own store and shared: six blocks, their reports read', () => {
    const { scope, store } = counted([]);
    const { factory, made, log, applied, frames, told } = recorded(scope);
    prewarmVoices(scope, store, RATE, factory);
    expect(made).toHaveLength(1);
    expect(made[0].store.handle).not.toBe(store.handle);
    // its events, then a block and its reports six times (the knobs of the blocks 1 and 2 before them), then freed
    expect(log).toEqual([
      'apply',
      ...['process', 'reports'],
      ...['apply', 'process', 'reports'],
      ...['apply', 'process', 'reports'],
      ...['process', 'reports'],
      ...['process', 'reports'],
      ...['process', 'reports'],
      'free',
    ]);
    expect(frames).toEqual([0, 128, 256, 384, 512, 640]);
    // the voice of both oscillators, its noise and its sub, then one for each path of the filters
    const notes = applied[0].flatMap((event) => (event.kind === 'on' ? [event] : []));
    const voices = Array.from({ length: 16 }, (_, voice) => voice);
    expect(notes.map(({ voice }) => voice)).toEqual(voices);
    // (its oscillators warped: a bend and PWM, the knob of the bend routed by ENV 2; the sine panned)
    expect(notes[0].options).toMatchObject({
      osc: [
        { unison: 4, warpMode: 1, warp: 0.5 },
        { unison: 3, warpMode: 4, warp: 0.5, pan: 0.25 },
      ],
      noise: { sample: 'warm-mono', loop: false },
      sub: { contiguous: true },
    });
    expect(notes[0].options.routes).toContainEqual({
      source: 1,
      param: 'warp1',
      amount: 0.25,
      min: 0,
      max: 1,
    });
    expect(notes.slice(1).map(({ options }) => options.filter?.type)).toEqual([
      'bandpass',
      'low24',
      'low24',
      'ladder12',
      'ladder12',
      'ladder12',
      'ladder12',
      'low24',
      'low24',
      'ladder12',
      'ladder12',
      'ladder12',
      'ladder12',
      'low24',
      'lowpass',
    ]);
    // (a pluck on the cutoff of a pair, four Ladders and one alone: ENV 2 sweeps it six octaves in its attack, a
    // span in pieces, lines that step every sample; ENV 2 on the resonance of the pair with Drive and the four Ladders
    // before them: their taps on a curve; the others have no route)
    const sweep = { source: 1, param: 'cutoff', amount: 6, min: 20, max: 20000, scale: 'log' };
    const resonance = { source: 1, param: 'resonance', amount: -40, min: 0, max: 100 };
    const routesOf = (voice: number) =>
      voice >= 8 && voice <= 14 ? [sweep] : voice >= 2 && voice <= 7 ? [resonance] : [];
    expect(notes.slice(1).map(({ voice, options }) => [voice, options.routes])).toEqual(
      notes.slice(1).map(({ voice }) => [voice, routesOf(voice)])
    );
    expect(notes.slice(8, 15).map(({ options }) => options.filter?.cutoff)).toEqual(Array(7).fill(200));
    // the automation of its params, its velocity, its NOTE and the curve of the node, the bend and the LFOs (a state
    // at once, one that glides)
    const kinds = new Set(applied.flat().map(({ kind }) => kind));
    expect([...kinds].sort()).toEqual(
      [
        'bend',
        'cancel',
        'filter',
        'knobs',
        'note',
        'noteCurve',
        'on',
        'ramp',
        'set',
        'target',
        'velocity',
      ].sort()
    );
    // (NOTE: the curve of the node before the notes, of curved segments; on the gain of the sine of the first voice,
    // x gliding over two blocks, then a note that takes it over inside block 2)
    expect(applied[0][0]).toEqual({ kind: 'noteCurve', points: expect.any(Array) });
    expect(applied[0][0].kind === 'noteCurve' && applied[0][0].points.some(([, , k]) => k !== 0)).toBe(true);
    expect(notes[0].options.routes).toContainEqual({
      source: 12,
      param: 'gain2',
      amount: 0.25,
      min: 0,
      max: 1,
    });
    expect(notes[0].options.note).toEqual({
      x: 0.75,
      level: 0.5,
      glide: { from: 0.25, seconds: 256 / RATE },
    });
    expect(applied[0]).toContainEqual({
      kind: 'note',
      voices: [0],
      note: { x: 0.5, level: 1 },
      time: 320 / RATE,
    });
    expect(applied[1]).toEqual([expect.objectContaining({ kind: 'filter', voices: [4, 5, 6, 7] })]);
    expect(applied[2].map((event) => [event.kind, 'module' in event ? event.module : null])).toEqual([
      ['knobs', 'noise'],
      ['knobs', 'sub'],
      ['knobs', 'warp'],
      ['knobs', 'oscPan'],
      ['filter', null],
    ]);
    // (the knobs of its warp both glide, its PWM goes into Bend -: a new mode on a playing note crossfades)
    expect(applied[2][2]).toEqual({
      kind: 'knobs',
      voices: [0],
      module: 'warp',
      values: { mode1: 1, warp1: 0.75, mode2: 2, warp2: 0.25 },
    });
    // (the pans of both oscillators glide)
    expect(applied[2][3]).toEqual({
      kind: 'knobs',
      voices: [0],
      module: 'oscPan',
      values: { pan1: -0.3, pan2: 0.4 },
    });
    // every voice started on time; the first one, stolen in block 4, still fades when the scope is freed
    const started = told.flatMap((report) => report.started ?? []);
    expect(started.map(([voice]) => voice).sort((a, b) => a - b)).toEqual(voices);
    started.forEach(([, frame, start]) => {
      expect(frame).toBe(0);
      expect(start).toBeCloseTo(0);
    });
    expect(told.flatMap((report) => report.ended ?? [])).toEqual([]);
    expect(applied[0]).toContainEqual({
      kind: 'set',
      voice: 0,
      param: 'gate',
      value: -1,
      time: (4 * 128) / RATE,
    });
    store.free();
  });

  it('renders them in an engine: its block, the one a node calls, with every effect on', () => {
    const { scope, store, calls } = counted([
      'engine_new',
      'engine_process',
      'engine_fail',
      'engine_free',
      'osc_scope_process',
      'osc_scope_free',
      'chain_process',
      'chain_free',
    ]);
    const flags: unknown[] = [];
    prewarmVoices(scope, store, RATE, (warmStore, warmShared): WarmVoices => {
      const state = neutralState();
      FX_KINDS.forEach((kind, slot) => {
        state.slots[kind].active = true;
        state.slots[kind].mix = 0.5;
        state.order.push(slot);
      });
      const engine = createEngineWasm(scope, RATE, state, warmStore, warmShared);
      return {
        apply: engine.voices.apply,
        process: (frame, outL, outR) => flags.push(engine.process(frame, outL, outR)),
        reports: () => [engine.voices.reports(), engine.chain.reports()],
        free: engine.free,
      };
    });
    expect(Object.fromEntries(Object.entries(calls).map(([name, all]) => [name, all.length]))).toEqual({
      engine_new: 1,
      engine_process: 6,
      engine_fail: 0,
      engine_free: 1,
      // (the voices and the chain inside the block of the engine: neither is called apart)
      osc_scope_process: 0,
      osc_scope_free: 1,
      chain_process: 0,
      chain_free: 1,
    });
    expect(calls.engine_process.map(([, frame]) => frame)).toEqual([0, 128, 256, 384, 512, 640]);
    // (what there is to read: the voices that started in the first block; no stage failed)
    expect(flags).toHaveLength(6);
    expect(flags[0]).toBe(1);
    flags.forEach((flag) => expect([0, 1]).toContain(flag));
    store.free();
  });

  // the voices of the scope, LFO 1 heard on the gain of the sine of the first one (the table of the warm-up is
  // silent) and the last state of the LFOs changed by `change` (its values as the shared is told them, LFO 1 first)
  const heard = (change: (values: Float64Array) => void = () => undefined) => {
    const states: { at: number; values: number[] }[] = [];
    const scope = createOscScope({
      ...core,
      osc_shared_lfos: (handle: number, at: number, instantly: number) => {
        const values = scope.command().subarray(0, 4 * LFO_STATE);
        states.push({ at, values: Array.from(values) });
        if (states.length === 6) change(values);
        return core.osc_shared_lfos(handle, at, instantly);
      },
    } as EngineExports);
    const store = createTableStoreWasm(scope);
    const blocks: Float32Array[] = [];
    prewarmVoices(scope, store, RATE, (warmStore, warmShared) => {
      const voices = createVoiceScopeWasm(scope, RATE, warmStore, warmShared);
      return {
        ...voices,
        apply: (events) =>
          voices.apply(
            events.map((event) =>
              event.kind === 'on' && event.voice === 0
                ? {
                    ...event,
                    options: {
                      ...event.options,
                      routes: [
                        ...event.options.routes,
                        { source: 4, param: 'gain2', amount: -0.5, min: 0, max: 1 },
                      ],
                    },
                  }
                : event
            )
          ),
        process: (frame, outL, outR) => {
          voices.process(frame, outL, outR);
          blocks.push(outL.slice());
        },
      };
    });
    store.free();
    return { states, blocks };
  };

  it('moves the gain of the sine of the voice of the scope by NOTE in every block it sounds', () => {
    // the blocks of the scope, with its route of NOTE or without it (source 12)
    const blocksOf = (noted: boolean) => {
      const scope = createOscScope(core);
      const store = createTableStoreWasm(scope);
      const blocks: Float32Array[] = [];
      prewarmVoices(scope, store, RATE, (warmStore, warmShared) => {
        const voices = createVoiceScopeWasm(scope, RATE, warmStore, warmShared);
        return {
          ...voices,
          apply: (events) =>
            voices.apply(
              events.map((event) =>
                event.kind === 'on' && !noted
                  ? {
                      ...event,
                      options: {
                        ...event.options,
                        routes: event.options.routes.filter(({ source }) => source !== 12),
                      },
                    }
                  : event
              )
            ),
          process: (frame, outL, outR) => {
            voices.process(frame, outL, outR);
            blocks.push(outL.slice());
          },
        };
      });
      store.free();
      return blocks;
    };
    const [noted, plain] = [blocksOf(true), blocksOf(false)];
    expect(noted.map((block, k) => block.some((value, i) => value !== plain[k][i]))).toEqual(
      Array(6).fill(true)
    );
  });

  it('switches the LFO of the voice of the scope into Env with a loopback point: its pass over at once, it loops', () => {
    const { states, blocks } = heard();
    // (three states of the voices alone, the last S&H, three of the scope: the last one Env in block 3, the shape kept)
    expect(states).toHaveLength(6);
    // (S&H: the value before the turns of its anchor)
    expect(states[2].values.slice(0, LFO_STATE).at(-2)).toBe(1);
    const last = states[5];
    expect(last.at).toBe((3 * 128) / RATE);
    expect(last.values.slice(0, LFO_STATE)).toEqual(
      lfoStateValues({
        mode: ENV,
        delay: 0.003,
        rise: 0.005,
        smooth: 0.002,
        phase: 0.9,
        loopback: 0.5,
        anchor: { time: 0, phase: 0, period: 0.05 },
      })
    );
    // the same with no loopback (the end held): the blocks before it alike, those from it not, the loop plays
    const held = heard((values) => values.set([NO_LOOPBACK], LFO_STATE - 3));
    const apart = blocks.map((block, k) => block.some((value, i) => value !== held.blocks[k][i]));
    expect(apart).toEqual([false, false, false, true, true, true]);
  });

  it('throws what its factory throws: the kernels it built by then go to the store of the scope all the same', () => {
    const { scope, store, calls } = counted(['osc_store_take_kernels', 'osc_store_new', 'osc_voice_process']);
    expect(() =>
      prewarmVoices(scope, store, RATE, () => {
        throw new Error('a trap of the prewarm');
      })
    ).toThrow('a trap of the prewarm');
    // (after the voices alone: the noise of the first has built them)
    expect(calls.osc_voice_process).toHaveLength(52);
    expect(calls.osc_store_take_kernels).toHaveLength(1);
    expect(calls.osc_store_take_kernels[0][0]).toBe(store.handle);
    // (what it made is left where it is; the scope and its store play all the same)
    const voices = recorded(scope);
    prewarmVoices(scope, store, RATE, voices.factory);
    expect(voices.told.flatMap((report) => report.started ?? [])).toHaveLength(16);
    store.free();
  });

  it('throws when the block of its voices does: its kernels still given', () => {
    const { scope, store, calls } = counted(['osc_store_take_kernels']);
    const { factory } = recorded(scope);
    const failing: WarmVoicesFactory = (warmStore, warmShared) => ({
      ...factory(warmStore, warmShared),
      process: () => {
        throw new Error('a block that traps');
      },
    });
    expect(() => prewarmVoices(scope, store, RATE, failing)).toThrow('a block that traps');
    expect(calls.osc_store_take_kernels).toHaveLength(1);
    store.free();
  });
});
