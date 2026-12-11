import {
  map,
  mergeWith,
  BehaviorSubject,
  filter,
  switchMap,
  retry,
  catchError,
  of,
  combineLatest,
  throttleTime,
  distinctUntilChanged,
} from 'rxjs';
import { ObjectBS, rxModel, rxModelReact, PrimitiveBS, ArrayBS } from '@chisper/rxjs-react';
import { FINE_MAX, OSC_DEFAULTS, SEMI_MAX, WARP_MODES, withLegacyPhase } from '@chisper/preset-schema';
import { generateId, Vector2D } from '@chisper/math';
import { urlSnapshotPlugin } from '../../../app';
import { abortable } from '../../../common/services';
import { captureLoadError, featureUsed } from '../../../common/services/analytics';
import { loadWavetable, LoadWavetable, wavetableId } from '../../services';
import { UNISON_SHAPE, UnisonShape } from '../wavetable/voice-options';
import {
  crossfadeFrames,
  keyFrame,
  morphedFrame,
  playedFrame,
  playedFrames,
} from '../wavetable/wavetable-frames';
import { OscParam } from '../wavetable/wavetable-osc-params';
import {
  EMPTY_HISTORY,
  record,
  redo,
  TableHistory,
  TableSelection,
  TableState,
  undo,
} from '../wavetable/table-history';
import { tableLoads } from './load-share';
import type { SoundCoreModule } from './synth-core';

// a frame of a table: the arrays of a file as they were read, the typed arrays of the editor (never changed once in
// the table, but the working copy of a stroke of the editor while it goes on)
export type TableFrame = ArrayLike<number>;

// a table as a path loaded it or as it was at a moment: its frames (the arrays) and its morph
interface TableOf {
  frames: readonly TableFrame[];
  morph: boolean;
}
// the same frames (the arrays themselves) and the same morph
const sameTable = (table: TableOf, frames: readonly TableFrame[], morph: boolean) =>
  table.morph === morph &&
  table.frames.length === frames.length &&
  table.frames.every((frame, i) => frame === frames[i]);

// one sine cycle, played until a table loads (a wave of 2 samples has no harmonics)
const PLACEHOLDER_WAVE: TableFrame = [0, 1, 0, -1];
// ms between two versions of an edited table at most: an edit rebuilds the whole table in the worker
export const TABLE_THROTTLE = 100;
// the steps of the knobs and the values of an oscillator (a knob rounds to 1 / precision): its knobs and a CC
// (MIDI Learn) set them alike
export const OSC_PRECISION = {
  gain: 100,
  pan: 100,
  wave: 1,
  warp: 100,
  detune: 1,
  blend: 100,
  phase: 360,
  phaseRand: 100,
  unison: 1,
  octave: 1,
  semi: 1,
  fine: 1,
} as const;

interface Dependencies {
  synthCore: SoundCoreModule;
  loadWavetable?: LoadWavetable;
}

// the frame of the table the editors work on at a position (of the frames played, the knob): the nearest one;
// of a table played expanded (a morph) the nearest of its own frames
export const frameIndex = (position: number, count: number, morph: boolean) => {
  const played = playedFrames(count, morph);
  const frame = played === count ? Math.round(position) : Math.round((position * (count - 1)) / (played - 1));
  return Math.max(0, Math.min(count - 1, frame));
};

// the position (of the frames played) of frame j of the table: where it plays alone
export const framePosition = (j: number, count: number, morph: boolean) =>
  playedFrames(count, morph) === count ? j : keyFrame(j, count);

// the base of the params of the oscillator on a voice node (wavetable-osc-params.ts), from the knobs: the
// position as a share of the table, its pitch over the note in cents (Oct, Semi and Fine; the pitch of a voice is
// the note's), the unison detune as its spread (cents), the gain, the blend of the unison
type OscKnobs = { octave: number; semi: number; fine: number; detune: number; blend: number };
const baseParams = (
  position: number,
  frames: number,
  { octave, semi, fine, detune, blend }: OscKnobs,
  gain: number
): Record<OscParam, number> => ({
  position: frames > 1 ? Math.min(1, Math.max(0, position / (frames - 1))) : 0,
  detune: 1200 * octave + 100 * semi + fine,
  spread: detune,
  gain,
  blend,
});

export const oscillator = ({
  synthCore: [{ clock, wavetables }],
  loadWavetable: load = loadWavetable,
}: Dependencies) =>
  rxModel(({ active, initialWavePath }: { active: boolean; initialWavePath: string[] }) => {
    // the id of its table in the wavetable oscillator too
    const id = generateId();
    // phase: the start of every unison voice, phaseRand: the most of its random shift (0: all in phase, 1: any
    // phase), shares of a period (the knobs show degrees and percents); read when a note is pressed, as unison.
    // octave, semi, fine: the pitch over the note (octaves, semitones, cents); blend: the level of the centre voices
    // of the unison against the others (0 the centre, the others 27 dB under it; 1 the others, the centre under them)
    const ranges: Record<
      'unison' | 'detune' | 'blend' | 'phase' | 'phaseRand' | 'octave' | 'semi' | 'fine' | 'pan',
      Vector2D
    > = {
      unison: [1, 8],
      detune: [0, 100],
      blend: [0, 1],
      phase: [0, 1],
      phaseRand: [0, 1],
      octave: [-3, 3],
      semi: [-SEMI_MAX, SEMI_MAX],
      fine: [-FINE_MAX, FINE_MAX],
      pan: [-1, 1],
    };
    const $active = new PrimitiveBS<boolean>(active);
    const $osc = new ObjectBS({
      unison: OSC_DEFAULTS.u,
      detune: OSC_DEFAULTS.d,
      blend: OSC_DEFAULTS.b,
      phase: OSC_DEFAULTS.ph,
      phaseRand: OSC_DEFAULTS.pr,
      octave: OSC_DEFAULTS.o,
      semi: OSC_DEFAULTS.s,
      fine: OSC_DEFAULTS.f,
    });
    // how the unison voices sound (Width, Stack, the detune, the position spread; Blend is a knob of $osc): no
    // knobs and not in the snapshot yet (the specs and the perf hook set it), read when a note is pressed
    const $unisonShape = new ObjectBS<UnisonShape>(UNISON_SHAPE);
    const $waveTablePath = new ArrayBS<(string | number)[]>(initialWavePath);
    const $waveTable = new BehaviorSubject<BehaviorSubject<TableFrame>[]>([
      new BehaviorSubject(PLACEHOLDER_WAVE),
    ]);
    // the table as its path loaded it (the placeholder before one): an edit of the editor or the table of an audio
    // file leave it, the table is `$edited` while its frames (the arrays) or its morph are not those (an undo back to
    // them is not); a preset keeps the path alone
    const $loaded = new BehaviorSubject<TableOf>({ frames: [PLACEHOLDER_WAVE], morph: false });
    const $edited = new PrimitiveBS<boolean>(false);
    // the undo of the editor: cleared by a table loaded (the browser of the tables, a preset) and by a revert
    const $history = new BehaviorSubject<TableHistory>(EMPTY_HISTORY);
    // the table as it was when a screen let it go before a preset (asked first, or found it not drawn): the preset
    // reverts it only as it was then, one drawn since (while the preset loaded) stays, edited against the preset's
    // table; a preset no screen asked for (a restore of the tab) reverts it whatever it is
    const letGo: { table?: TableOf } = {};
    // the table plays expanded to 256 frames by crossfades (its file has a morph mark, or the editor made it:
    // wavetable-frames.ts), and the frames it plays
    const $morph = new PrimitiveBS<boolean>(false);
    const $frames = new PrimitiveBS<number>(1);
    // the Wave knob: the position in the frames played (0..$frames - 1)
    const $position = new PrimitiveBS<number>(0);
    // the frame the position is on (the nearest one), the one the editors work on: the edits of that frame only
    // (a step within it changes nothing)
    const $wave = $position.pipe(
      mergeWith($waveTable),
      map(
        () =>
          $waveTable.value[frameIndex($position.value, $waveTable.value.length, $morph.value)] ??
          new BehaviorSubject(PLACEHOLDER_WAVE)
      ),
      distinctUntilChanged(),
      switchMap((frame) => frame)
    );
    // the wave the position plays (the chart), as the voices: one frame of those played, of an expanded table the
    // crossfade of two frames of the table (the frames played of the table in hand: setWaveTable sets the morph
    // before the table, $frames follows both)
    const $playedWave = combineLatest([$position, $waveTable, $morph]).pipe(
      switchMap(([position, table, morph]) => {
        const frames = playedFrames(table.length, morph);
        const e = playedFrame(frames > 1 ? position / (frames - 1) : 0, frames);
        if (frames === table.length) return table[e] ?? new BehaviorSubject(PLACEHOLDER_WAVE);
        const { frame, share } = morphedFrame(e, table.length);
        if (share === 0) return table[frame];
        return combineLatest([table[frame], table[frame + 1]]).pipe(
          map(([a, b]) =>
            Array.from(crossfadeFrames(a, b, share, new Float64Array(Math.min(a.length, b.length))))
          )
        );
      })
    );
    const $gain = new PrimitiveBS<number>(0.5);
    // the pan (-1 left..1 right): a balance of the channels of its unison, as the pan of the noise and the sub;
    // playing notes follow it (it glides 10 ms)
    const $pan = new PrimitiveBS<number>(0);
    // the Warp: its mode (an index of WARP_MODES, 0 Off) and its knob (0..1); playing notes follow both (a new mode
    // crossfades in 10 ms, the knob glides through a one-pole of 11.3 ms: `SMOOTHING` of warp.rs; of Sync as it is)
    const $warpMode = new PrimitiveBS<number>(OSC_DEFAULTS.wm);
    const $warp = new PrimitiveBS<number>(OSC_DEFAULTS.wa);
    // its table loading, how far (load-share.ts), where it is in the wavetable oscillator (refused or failed:
    // OscillatorStatus shows why, Retry sends it again), whether its notes play it (setWaveTable sends the table
    // loaded before its load ends)
    const tableLoad = tableLoads(wavetables.$tables, id);
    const {
      $loading: $waveTableLoading,
      $progress: $tableProgress,
      $state: $tableState,
      played: tablePlayed,
    } = tableLoad;
    const $params = new BehaviorSubject<Record<OscParam, number>>(baseParams(0, 1, $osc.value, $gain.value));

    // a table of the editor in place (its morph, the frame it shows: the Wave knob onto it where it isn't); the
    // morph and the position before the table, which is what `$edited` and the send follow
    const applyTable = (frames: readonly TableFrame[], morph: boolean, current?: number) => {
      $morph.next(morph);
      const count = frames.length;
      let position = $position.value;
      if (current !== undefined && frameIndex(position, count, morph) !== current)
        position = framePosition(current, count, morph);
      position = Math.max(0, Math.min(playedFrames(count, morph) - 1, position));
      if (position !== $position.value) $position.next(position);
      $waveTable.next(frames.map((frame) => new BehaviorSubject(frame)));
    };
    const present = (selection?: TableSelection): TableState => ({
      frames: $waveTable.value.map(($frame) => $frame.value),
      morph: $morph.value,
      position: $position.value,
      ...(selection && { selection }),
    });
    const restore = (state: TableState) => {
      $morph.next(state.morph);
      const last = Math.max(0, playedFrames(state.frames.length, state.morph) - 1);
      $position.next(Math.min(last, state.position));
      $waveTable.next(state.frames.map((frame) => new BehaviorSubject(frame)));
    };
    // a step of the undo (or the redo) taken from the state now, the state it brings back (null without one)
    const travel = (step: typeof undo, selection?: TableSelection) => {
      const taken = step($history.value, present(selection));
      if (!taken) return null;
      $history.next(taken.history);
      restore(taken.state);
      return taken.state;
    };
    // the undo cleared, an edited table back to the one loaded (a preset applied, a table chosen again over an edited
    // one)
    const revertTable = () => {
      $history.next(EMPTY_HISTORY);
      if ($edited.value) applyTable($loaded.value.frames, $loaded.value.morph);
    };

    return {
      id,
      ranges,
      $active,
      $waveTable,
      $position,
      $osc,
      $unisonShape,
      $wave,
      $playedWave,
      $morph,
      $frames,
      $gain,
      $pan,
      $warpMode,
      $warp,
      $params,
      $loaded,
      $edited,
      $history,
      letGo,
      applyTable,
      present,
      travel,
      revertTable,
      $waveTablePath,
      $waveTableLoading,
      $tableProgress,
      $tableState,
      tablePlayed,
      tableLoad,
    };
  })
    .actions(
      ({ $osc, $position, $active, $gain, $waveTable, $waveTablePath, $morph, $edited, revertTable }) => ({
        setOscValue: (key: keyof typeof $osc.value, value: number) => {
          if (key === 'unison' && value > 1) featureUsed('unison');
          $osc.next({
            ...$osc.value,
            [key]: value,
          });
        },
        setPosition: (position: number) => $position.next(position),
        toggleActive: () => $active.next(!$active.value),
        setGain: (value: number) => $gain.next(value),
        // a new table (its frames played expanded with a morph); fewer frames played: the position is kept
        // within them. A table keeps one frame at least: none (a file shorter than a wave) leaves it as it is
        setWaveTable: (wavetable: readonly TableFrame[], morph = false) => {
          if (wavetable.length === 0) return;
          const last = Math.max(0, playedFrames(wavetable.length, morph) - 1);
          if (last < $position.value) $position.next(last);
          $morph.next(morph);
          $waveTable.next(wavetable.map((value) => new BehaviorSubject(value)));
        },
        // a table chosen (a preset sets the path itself: no use of the selector); over a drawn table (the screen asked
        // before) the drawing is let go: the same path plays its table as loaded again, another one loads
        setWaveTablePath: (path: (string | number)[]) => {
          featureUsed('wavetable');
          if ($edited.value) revertTable();
          $waveTablePath.next(path);
        },
      })
    )
    // the edits of the wavetable editor
    .actions(
      ({
        $waveTable,
        $morph,
        $history,
        $position,
        $loaded,
        $edited,
        letGo,
        applyTable,
        present,
        travel,
        revertTable,
      }) => ({
        // a frame changed: sent at most every TABLE_THROTTLE ms (a stroke gives the same array again as it goes on)
        editFrame: (index: number, frame: TableFrame) => $waveTable.value[index]?.next(frame),
        // the table changed (frames, the morph, the frame shown): sent at once
        editTable: (frames: readonly TableFrame[], options: { morph?: boolean; current?: number } = {}) =>
          applyTable(frames, options.morph ?? $morph.value, options.current),
        // Morph on or off, the Wave knob on the same frame
        setMorph: (morph: boolean) => {
          const frames = $waveTable.value.map(($frame) => $frame.value);
          applyTable(frames, morph, frameIndex($position.value, frames.length, $morph.value));
        },
        // the state before an edit, to undo (with the frames selected)
        recordTable: (selection?: TableSelection) =>
          $history.next(record($history.value, present(selection))),
        // the state before the last edit back (its selection given back), null without one
        undoTable: (selection?: TableSelection) => travel(undo, selection),
        redoTable: (selection?: TableSelection) => travel(redo, selection),
        revertTable,
        // a screen lets the table go as it is now before a preset replaces it (letGo)
        letGoTable: () => {
          letGo.table = { frames: present().frames, morph: $morph.value };
        },
        // a table of a path (the load of the path): what the table is edited against, the undo cleared; a table drawn
        // while it loaded (its path was chosen before, the screen asked nothing) stays, edited against it, its undo kept
        loadTable: (frames: readonly TableFrame[], morph: boolean) => {
          const drawn = $edited.value;
          $loaded.next({ frames, morph });
          if (drawn) return;
          $history.next(EMPTY_HISTORY);
          applyTable(frames, morph);
        },
      })
    )
    .actions(({ $unisonShape }) => ({
      setUnisonShape: (shape: Partial<UnisonShape>) => $unisonShape.next({ ...$unisonShape.value, ...shape }),
    }))
    .actions(({ $pan }) => ({
      setPan: (value: number) => $pan.next(value),
    }))
    .actions(({ $warpMode, $warp }) => ({
      // a mode chosen (Off is no use; a preset sets $warpMode itself)
      setWarpMode: (mode: number) => {
        if (mode !== 0) featureUsed('warp', WARP_MODES[mode]);
        $warpMode.next(mode);
      },
      setWarp: (value: number) => $warp.next(value),
    }))
    .actions(({ id }) => ({
      // its table sent again (refused by the store or failed to build)
      retryTable: () => wavetables.retryTable(id),
    }))
    // the table goes to the wavetable oscillator under the id of the model: a new table at once, an edited
    // frame at most every TABLE_THROTTLE ms (the last edit is sent too)
    // (its morph is set with it: setWaveTable)
    .subscriptions(({ id, $waveTable, $morph }) =>
      $waveTable
        .pipe(
          switchMap((waves) =>
            combineLatest(waves.filter(Boolean)).pipe(
              throttleTime(TABLE_THROTTLE, clock.scheduler, { leading: true, trailing: true })
            )
          )
        )
        .subscribe((frames) => wavetables.setTable(id, frames, $morph.value))
    )
    // edited: the table (its frames and its morph) is not the one loaded; it follows the table, which comes after its
    // morph
    .subscriptions(({ $waveTable, $morph, $loaded, $edited }) =>
      $waveTable
        .pipe(
          switchMap((waves) => combineLatest(waves)),
          map((frames) => !sameTable($loaded.value, frames, $morph.value)),
          distinctUntilChanged()
        )
        .subscribe($edited)
    )
    // the frames played follow the table and its morph
    .subscriptions(({ $waveTable, $morph, $frames }) =>
      combineLatest([$waveTable, $morph])
        .pipe(map(([table, morph]) => playedFrames(table.length, morph)))
        .subscribe($frames)
    )
    // the base of the params of the voices follows the knobs and the frames played
    .subscriptions(({ $position, $frames, $osc, $gain, $params }) =>
      combineLatest([$position, $frames, $osc, $gain])
        .pipe(map(([position, frames, osc, gain]) => baseParams(position, frames, osc, gain)))
        .subscribe($params)
    )
    // the table follows the path (also from presets) whatever screen is shown, its progress with it
    .subscriptions(({ $waveTablePath, tableLoad }, { loadTable }) => {
      // the table loaded or loading: the same path again keeps edited waves; cleared on a failure to load it again
      let tableId = '';
      return $waveTablePath
        .pipe(
          map(wavetableId),
          filter((id) => id !== '' && id !== tableId),
          // a newer path cancels the pending load (its download aborted where no oscillator waits for it), so a
          // slower response can't overwrite its table
          switchMap((id) => {
            tableId = id;
            tableLoad.start();
            return abortable((signal) => load(id, signal, tableLoad.report(signal))).pipe(
              retry({ count: 2, delay: 1000 }),
              catchError((error) => {
                console.error(`Failed to load the wavetable ${id}`, error);
                captureLoadError(error, 'wavetable', id);
                tableId = '';
                return of(null);
              })
            );
          })
        )
        .subscribe((wavetable) => {
          if (wavetable) loadTable(wavetable.frames, wavetable.morph);
          tableLoad.end(!!wavetable);
        });
    })
    .subscriptions(({ tableLoad }) => tableLoad.followStore())
    .plugins(
      urlSnapshotPlugin({
        modelToSnap: (model) => {
          const pan = model.$pan.value;
          return {
            a: model.$active.value,
            p: model.$waveTablePath.value.map(String),
            w: model.$position.value,

            o: model.$osc.value.octave,
            s: model.$osc.value.semi,
            f: model.$osc.value.fine,
            d: model.$osc.value.detune,
            b: model.$osc.value.blend,
            u: model.$osc.value.unison,
            ph: model.$osc.value.phase,
            pr: model.$osc.value.phaseRand,
            g: model.$gain.value,
            wm: model.$warpMode.value,
            wa: model.$warp.value,
            // in the centre none: the presets of before keep their hashes
            ...(pan !== 0 && { pn: pan }),
          };
        },
        // r: the Phase rand of a legacy url (seconds of a start delay), read only
        applySnap: (snap, model) => {
          const { ph, pr } = withLegacyPhase(snap);
          snap.a !== undefined && model.$active.next(snap.a);
          // a preset gives its table as loaded: a drawn one is not of it (the screen asked before, `letGo`: a revert
          // here is in the silence of the switch); one drawn since the screen let the table go stays, edited against
          // the table of the preset (it loads under it as under a drawing made while a table loads)
          if (snap.p !== undefined) {
            const { table } = model.letGo;
            model.letGo.table = undefined;
            const frames = model.$waveTable.value.map(($frame) => $frame.value);
            if (!model.$edited.value || !table || sameTable(table, frames, model.$morph.value))
              model.revertTable();
            model.$waveTablePath.next(snap.p);
          }
          snap.w !== undefined && model.$position.next(snap.w);
          snap.g !== undefined && model.$gain.next(snap.g);
          model.$warpMode.next(snap.wm ?? OSC_DEFAULTS.wm);
          model.$warp.next(snap.wa ?? OSC_DEFAULTS.wa);
          model.$pan.next(snap.pn ?? 0);
          model.$osc.next({
            octave: snap.o ?? OSC_DEFAULTS.o,
            semi: snap.s ?? OSC_DEFAULTS.s,
            fine: snap.f ?? OSC_DEFAULTS.f,
            detune: snap.d ?? OSC_DEFAULTS.d,
            blend: snap.b ?? OSC_DEFAULTS.b,
            unison: snap.u ?? OSC_DEFAULTS.u,
            phase: ph ?? OSC_DEFAULTS.ph,
            phaseRand: pr ?? OSC_DEFAULTS.pr,
          });
        },
      })
    )
    .destroy(({ id }) => {
      wavetables.removeTable(id);
    });

export const {
  ModelProvider: Oscillator1Provider,
  useModel: useOscillator1,
  Context: Oscillator1Context,
} = rxModelReact('osc1', oscillator);

export const {
  ModelProvider: Oscillator2Provider,
  useModel: useOscillator2,
  Context: Oscillator2Context,
} = rxModelReact('osc2', oscillator);

export type OscillatorModule = ReturnType<typeof useOscillator1>;
export type OscillatorModel = OscillatorModule[0];
export type OscillatorActions = OscillatorModule[1];
