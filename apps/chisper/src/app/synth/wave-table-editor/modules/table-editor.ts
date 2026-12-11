import { BehaviorSubject, combineLatest, distinctUntilChanged, filter, map } from 'rxjs';
import { ObjectBS, PrimitiveBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import { featureUsed } from '../../../common/services/analytics';
import type { OscillatorModule, TableFrame } from '../../common/modules/oscillator';
import { frameIndex, framePosition } from '../../common/modules/oscillator';
import { MAX_FRAMES } from '../../common/wavetable/wavetable-mipmap';
import type { TableSelection } from '../../common/wavetable/table-history';
import { keepCurve, type CurvePoint } from '../table/curve';
import { fitFrame, fullTable } from '../table/frame';
import {
  amountFrame,
  AmountProcess,
  clearAbove as clearAboveOf,
  normalizeTogether,
  OnceProcess,
  processFrame,
  QuickSpectrum,
  Shape,
  shapeFrame,
  spectrumFrame,
} from '../table/frame-ops';
import type { HarmonicRange } from '../table/harmonic-axis';
import type { Symmetry } from '../table/strokes';
import {
  copyFrames,
  deleteFrames,
  dropPlace,
  fillFrames,
  FillMode,
  moveFrames,
  resizeTable,
  reverseFrames,
  span,
  stays,
  TableEdit,
} from '../table/table-ops';

// the drawing editor of a table while it is open: its tools and choices (kept while it is open), the frames selected,
// the message of the last edit; every edit goes to the table of the oscillator as one step of its undo

// the tabs of the editor: drawing the frames, a table of an audio file
export type EditorTab = 'draw' | 'audio';
export type Tool = 'pencil' | 'line' | 'curve' | 'steps' | 'smooth';
export type HarmonicMode = 'amp' | 'phase';
export type HarmonicScale = 'db' | 'lin';
// what Process works on
export type Scope = 'frame' | 'sel' | 'all';

// Grid X: 2^gridX columns across the cycle, Grid Y: 2^gridY rows across the height (0 always on a line); the
// points of every tool but Smooth go on it
export const GRID_X_RANGE: [number, number] = [1, 7];
export const GRID_Y_RANGE: [number, number] = [1, 7];
// Brush: its width, % of the cycle
export const BRUSH_RANGE: [number, number] = [2, 40];
// a message of an edit shows this long
export const MESSAGE_MS = 3500;
// the message of a frame an edit of its harmonics took over 0 dB, brought back
export const FITTED = 'over 0 dB: normalized to −0.1 dB';
// Fill: frames to add at most
export const FILL_MAX = 64;

export interface AmountSpec {
  min: number;
  max: number;
  step: number;
  // the first and the last frame of a run (one frame: the first)
  initial: [number, number];
}
export const AMOUNT_SPECS: Record<AmountProcess, AmountSpec> = {
  fold: { min: 0, max: 100, step: 1, initial: [0, 100] },
  drive: { min: 0, max: 100, step: 1, initial: [0, 80] },
  smooth: { min: 0, max: 100, step: 1, initial: [0, 60] },
  lowpass: { min: 0, max: 100, step: 1, initial: [0, 90] },
  tilt: { min: -12, max: 12, step: 0.5, initial: [0, -6] },
};

// a drag of frames along the strip: the frames dragged, the gap they go into (before frame `slot`), copies or not,
// and whether they would stay where they are
export interface StripDrop {
  block: number[];
  slot: number;
  copy: boolean;
  still: boolean;
}

// where a stroke pressed draws: the frame shown then, in the table as it was then (its first change copies that frame,
// none if the table has been replaced since: an undo, a preset, a table loaded)
export interface StrokeAt {
  index: number;
  table: readonly BehaviorSubject<TableFrame>[];
}

interface Dependencies {
  oscillator: OscillatorModule;
}

const sorted = (list: Iterable<number>) => Array.from(new Set(list)).sort((a, b) => a - b);

// "3–10, 14": a list of frames, its runs joined
export const runsText = (indexes: readonly number[]) => {
  const out: string[] = [];
  let a = indexes[0];
  let b = indexes[0];
  for (let j = 1; j <= indexes.length; j++) {
    if (indexes[j] === b + 1) {
      b = indexes[j];
      continue;
    }
    out.push(a === b ? String(a + 1) : `${a + 1}–${b + 1}`);
    a = b = indexes[j];
  }
  return out.join(', ');
};

export const tableEditor = ({ oscillator: [osc, oscActions] }: Dependencies) =>
  rxModel(() => {
    const $tab = new PrimitiveBS<EditorTab>('draw');
    const $tool = new PrimitiveBS<Tool>('pencil');
    const $symmetry = new PrimitiveBS<Symmetry>('off');
    // 32 × 32
    const $gridX = new PrimitiveBS<number>(5);
    const $gridY = new PrimitiveBS<number>(5);
    const $brush = new PrimitiveBS<number>(10);
    const $harmonicMode = new PrimitiveBS<HarmonicMode>('amp');
    const $harmonicScale = new PrimitiveBS<HarmonicScale>('db');
    const $range = new PrimitiveBS<HarmonicRange>(64);
    const $scope = new PrimitiveBS<Scope>('frame');
    const $amountId = new PrimitiveBS<AmountProcess>('fold');
    const $amounts = new ObjectBS<Record<AmountProcess, [number, number]>>({
      fold: AMOUNT_SPECS.fold.initial,
      drive: AMOUNT_SPECS.drive.initial,
      smooth: AMOUNT_SPECS.smooth.initial,
      lowpass: AMOUNT_SPECS.lowpass.initial,
      tilt: AMOUNT_SPECS.tilt.initial,
    });
    const $fill = new ObjectBS<{ count: number; mode: FillMode }>({ count: 6, mode: 'spectral' });
    // the frames selected (sorted; the current one, the frame of the Wave knob, among them) and the frame a ⇧ click
    // selects from
    const current0 = frameIndex(osc.$position.value, osc.$waveTable.value.length, osc.$morph.value);
    const $selection = new BehaviorSubject<TableSelection>({ selected: [current0], anchor: current0 });
    // what the last edit did (the status line), for a while
    const $message = new PrimitiveBS<string>('');
    const $drop = new BehaviorSubject<StripDrop | null>(null);
    // the point of the pointer over the wave (a share of the cycle, a value), null off it
    const $pointer = new BehaviorSubject<[number, number] | null>(null);
    // the frame the editors show: the one of the Wave knob (the nearest of a morph's)
    const $current = new PrimitiveBS<number>(current0);
    // a menu of the strip open: its frames, the box it opens under
    const $menu = new BehaviorSubject<{ anchor: DOMRect } | null>(null);
    // the timer of the message
    const messageTimer: { id?: ReturnType<typeof setTimeout> } = {};
    // a stroke under way (its working copy `work` in the table at `index`, changed in place; `table` the table it is
    // in; one at a time: another pointer draws nothing meanwhile), frames held on the strip (a drag drops them at
    // places of the table they were taken from, `table`): no undo nor edit meanwhile
    const stroke: {
      on: boolean;
      index: number;
      work?: Float32Array;
      table?: readonly BehaviorSubject<TableFrame>[];
    } = {
      on: false,
      index: 0,
    };
    const held: { on: boolean; table?: readonly BehaviorSubject<TableFrame>[] } = { on: false };
    return {
      messageTimer,
      stroke,
      held,
      $tab,
      $tool,
      $symmetry,
      $gridX,
      $gridY,
      $brush,
      $harmonicMode,
      $harmonicScale,
      $range,
      $scope,
      $amountId,
      $amounts,
      $fill,
      $selection,
      $message,
      $drop,
      $pointer,
      $current,
      $menu,
    };
  })
    .actions((model) => {
      const { $selection, $message, $scope, $fill, $amounts, $amountId, messageTimer, stroke, held } = model;
      const say = (message: string) => {
        clearTimeout(messageTimer.id);
        $message.next(message);
        messageTimer.id = setTimeout(() => $message.next(''), MESSAGE_MS);
      };
      // a message of an edit that moved frames: with a morph the Wave knob finds them elsewhere
      const moved = (message: string) =>
        say(osc.$morph.value ? `${message} · Morph: the Wave knob finds frames at new places` : message);
      // the runs of Random phases: each a new seed, one for every frame of it
      let phaseRuns = 0;
      const frames = () => osc.$waveTable.value.map(($frame) => $frame.value);
      const current = () => frameIndex(osc.$position.value, osc.$waveTable.value.length, osc.$morph.value);
      // the frame the Wave knob shows (where it plays alone)
      const show = (index: number) => {
        const count = osc.$waveTable.value.length;
        if (current() !== index) oscActions.setPosition(framePosition(index, count, osc.$morph.value));
      };
      // Apply to as the frames about to be selected leave it, from the frames selected before and its choice: Selection
      // once two are, This frame at one
      const scopeFor = (
        selected: readonly number[],
        before: readonly number[] = $selection.value.selected,
        scope: Scope = $scope.value
      ): Scope =>
        selected.length > 1 && before.length < 2
          ? 'sel'
          : selected.length < 2 && scope === 'sel'
            ? 'frame'
            : scope;
      const setScope = (scope: Scope) => {
        if (scope !== $scope.value) $scope.next(scope);
      };
      const followScope = (selected: readonly number[]) => setScope(scopeFor(selected));
      // the selection and the frame shown
      const select = (list: Iterable<number>, shown: number, anchor = $selection.value.anchor) => {
        const selected = sorted(list);
        followScope(selected);
        $selection.next({ selected, anchor });
        show(shown);
      };
      // the frames a block edit works on: those selected, or the current one
      const block = () => {
        const { selected } = $selection.value;
        return selected.length > 1 ? selected : [current()];
      };
      // the frames Process works on
      const scope = () => {
        const { selected } = $selection.value;
        const now = $scope.value === 'sel' && selected.length < 2 ? 'frame' : $scope.value;
        return now === 'all' ? frames().map((_, i) => i) : now === 'sel' ? selected.slice() : [current()];
      };
      const scopeText = (indexes: readonly number[]) => {
        const count = osc.$waveTable.value.length;
        return indexes.length === 1
          ? `frame ${indexes[0] + 1}`
          : indexes.length === count
            ? `all ${count} frames`
            : `${indexes.length} frames (${runsText(indexes)})`;
      };
      // the table of the edits: every frame at the size the editor makes them (before the first edit a table of
      // another size is brought to it, in the step of that edit)
      const base = () => fullTable(frames());
      // one step of the undo: the state before, then the table of the edit, its selection and Apply to (set after the
      // table, Apply to from the selection before it: on the way the knob may show a frame out of it or of the old
      // count, which leaves a selection and an Apply to of their own)
      const commit = ({ frames: next, selected, current: shown }: TableEdit, morph = osc.$morph.value) => {
        oscActions.recordTable($selection.value);
        const scope = scopeFor(selected);
        oscActions.editTable(next, { morph, current: shown });
        setScope(scope);
        $selection.next({ selected, anchor: selected[0] ?? shown });
      };
      // frames replaced at their places in the table of the edits (the selection as it is)
      const replace = (changed: Map<number, TableFrame>, table = base()) => {
        const next = table.slice();
        changed.forEach((frame, i) => (next[i] = frame));
        commit({ frames: next, selected: $selection.value.selected.slice(), current: current() });
      };
      // the frames selected given back after a change of the table, Apply to from the frames selected before it and
      // its choice then (on the way the knob may have left a selection of its own)
      const restored = (selection: TableSelection | undefined, before: readonly number[], scope: Scope) => {
        const now = current();
        const count = osc.$waveTable.value.length;
        const valid =
          selection && selection.selected.every((i) => i < count) && selection.selected.includes(now);
        const next = valid ? selection : { selected: [now], anchor: now };
        setScope(scopeFor(next.selected, before, scope));
        $selection.next(next);
      };
      // a step of the undo or the redo, the frames selected then given back
      const travel = (step: typeof oscActions.undoTable) => {
        if (stroke.on || held.on) return;
        const before = $selection.value;
        const scope = $scope.value;
        const state = step(before);
        if (!state) return;
        featureUsed('wavetable_editor', 'undo');
        restored(state.selection, before.selected, scope);
      };
      // a table edit waits for no stroke and no frames held (a stroke writes its copy at its place, a drop puts the
      // frames it took at places of the table they were taken from): one meanwhile is nothing
      const idle =
        <A extends unknown[]>(edit: (...args: A) => void) =>
        (...args: A) => {
          if (!stroke.on && !held.on) edit(...args);
        };

      return {
        say,
        current,
        followScope,
        frameCount: () => osc.$waveTable.value.length,
        // a stroke pressed: where it draws
        pressStroke: (): StrokeAt => ({ index: current(), table: osc.$waveTable.value }),
        // a stroke begins (its first change) on the frame it was pressed on, however the Wave knob moved since: its
        // state before kept to undo, its working copy in the table (changed in place as the stroke goes on:
        // `strokeMoved`); Curve gives the points of the copy. None (null) on a table that came since the press, nor
        // while another stroke goes on (another finger, on the wave or the bars: its copy would go to the frame of this
        // one, and the first of them let go would end both)
        beginStroke: (at: StrokeAt, points?: CurvePoint[]) => {
          if (stroke.on || osc.$waveTable.value !== at.table) return null;
          stroke.on = true;
          oscActions.recordTable($selection.value);
          const now = frames();
          const table = fullTable(now);
          // a table of another size brought to the size of the editor first, in the same step
          if (table !== now) oscActions.editTable(table);
          const work = Float32Array.from(table[at.index]);
          if (points) keepCurve(work, points);
          stroke.index = at.index;
          stroke.work = work;
          stroke.table = osc.$waveTable.value;
          oscActions.editFrame(at.index, work);
          return work;
        },
        // (a table that replaced the one of the stroke takes nothing of it)
        strokeMoved: (work: Float32Array) => {
          if (stroke.on && work === stroke.work && osc.$waveTable.value === stroke.table)
            oscActions.editFrame(stroke.index, work);
        },
        // the stroke of this copy over: its copy is a frame of the table like any other from now on (a press that
        // began none, `null`, ends nothing); `fit` (the bars of the harmonics, which may take the wave over 0 dB as
        // they go: scaled as it goes the bar would leave the pointer) brings it back within the edges, in the same step
        endStroke: (work: Float32Array | null, fit = false) => {
          if (!work || work !== stroke.work) return;
          if (fit && osc.$waveTable.value === stroke.table && fitFrame(work)) {
            oscActions.editFrame(stroke.index, work);
            say(`The wave went ${FITTED}`);
          }
          stroke.on = false;
          stroke.work = undefined;
          stroke.table = undefined;
        },
        // frames pressed on the strip (a drag may drop them at places of this table) and let go
        holdFrames: (on: boolean) => {
          held.on = on;
          if (on) held.table = osc.$waveTable.value;
        },

        // selection
        select,
        // a click on frame i: alone, ⇧ the frames from the anchor, ⌘/Ctrl in or out of the selection
        clickFrame: (i: number, { shift = false, toggle = false } = {}) => {
          const { selected, anchor } = $selection.value;
          if (shift) return select(span(anchor, i), i, anchor);
          if (toggle) {
            if (selected.includes(i) && selected.length > 1) {
              const rest = selected.filter((j) => j !== i);
              return select(rest, i === current() ? rest[0] : current(), i);
            }
            return select([...selected, i], i, i);
          }
          select([i], i, i);
        },
        selectAll: () =>
          select(
            frames().map((_, i) => i),
            current(),
            0
          ),
        setDrop: (drop: StripDrop | null) => model.$drop.next(drop),
        openMenu: (anchor: DOMRect | null) => model.$menu.next(anchor && { anchor }),

        // the frames
        // "+" and Copy: copies of the selected frames (or of this one) after the last of them
        addCopies: idle(() => {
          const frameBlock = block();
          const from = current();
          const edit = copyFrames(base(), frameBlock, frameBlock[frameBlock.length - 1] + 1, from);
          if (!edit) return say(`A table holds ${MAX_FRAMES} frames at most`);
          featureUsed('wavetable_editor', 'frame_add');
          commit(edit);
          moved(
            `${frameBlock.length > 1 ? `${frameBlock.length} frames copied` : `Frame ${from + 1} copied`} to place ${edit.selected[0] + 1}`
          );
        }),
        deleteSelected: idle(() => {
          const frameBlock = block();
          const edit = deleteFrames(base(), frameBlock);
          if (!edit) return say('A table keeps one frame at least');
          featureUsed('wavetable_editor', 'frame_delete');
          const what =
            frameBlock.length > 1
              ? `${frameBlock.length} frames deleted`
              : `Frame ${frameBlock[0] + 1} deleted`;
          commit(edit);
          moved(what);
        }),
        reverseSelected: idle(() => {
          const { selected } = $selection.value;
          if (selected.length < 2) return;
          featureUsed('wavetable_editor', 'reverse_order');
          commit(reverseFrames(base(), selected, current()));
          moved(`The order of ${selected.length} frames reversed`);
        }),
        // the frames dragged dropped before `slot` (copies with ⌥); none on a table that came while they were held (a
        // preset, a table loaded): its places are of another table; none under a stroke (another finger): its copy
        // would go on changing the frame that took its place
        dropFrames: (frameBlock: number[], slot: number, copy: boolean) => {
          if (stroke.on || osc.$waveTable.value !== held.table || (!copy && stays(frameBlock, slot))) return;
          const what = frameBlock.length > 1 ? `${frameBlock.length} frames` : `Frame ${frameBlock[0] + 1}`;
          if (copy) {
            const edit = copyFrames(base(), frameBlock, slot, current());
            if (!edit) return say(`A table holds ${MAX_FRAMES} frames at most`);
            featureUsed('wavetable_editor', 'frame_copy');
            commit(edit);
            return moved(`${what} copied to place ${slot + 1}`);
          }
          featureUsed('wavetable_editor', 'frame_move');
          commit(moveFrames(base(), frameBlock, slot, current()));
          moved(`${what} moved to place ${dropPlace(frameBlock, slot, false) + 1}`);
        },
        resize: idle((count: number) => {
          const before = osc.$waveTable.value.length;
          if (count === before) return;
          featureUsed('wavetable_editor', 'resize');
          commit(resizeTable(base(), count, current()));
          moved(`Table resized: ${before} → ${count} frames`);
        }),
        // (Crossfade not under Morph)
        setFill: (fill: Partial<{ count: number; mode: FillMode }>) => {
          const next = { ...$fill.value, ...fill };
          $fill.next(osc.$morph.value && next.mode === 'cross' ? { ...next, mode: 'spectral' } : next);
        },
        fill: idle(() => {
          const { count, mode } = $fill.value;
          const at = current();
          const edit = fillFrames(base(), at, count, mode);
          if (!edit) return;
          featureUsed('wavetable_editor', 'fill');
          commit(edit);
          $scope.next('sel');
          moved(
            `${mode === 'copies' ? `${count} copies after frame ${at + 1}` : `${count} frames between ${at + 1} and ${at + count + 2}`}, all selected${edit.fitted ? ` · ${FITTED}` : ''}`
          );
        }),
        setMorph: idle((morph: boolean) => {
          featureUsed('wavetable_editor', 'morph');
          const selection = $selection.value;
          const scope = $scope.value;
          oscActions.recordTable(selection);
          oscActions.setMorph(morph);
          // the same frames selected (the knob on the same frame: on its way it may show another)
          restored(selection, selection.selected, scope);
        }),
        // New: one sine frame, no morph (the table before is a step of the undo)
        newTable: idle(() => {
          featureUsed('wavetable_editor', 'new');
          commit({ frames: [shapeFrame('sine')], selected: [0], current: 0 }, false);
          say('New table: one sine frame. Undo brings the old one back');
        }),

        // what changes the frame shown
        insertShape: idle((shape: Shape) => {
          featureUsed('wavetable_editor', 'insert');
          replace(new Map([[current(), shapeFrame(shape)]]));
        }),
        quickSpectrum: idle((kind: QuickSpectrum) => {
          featureUsed('wavetable_editor', 'spectrum');
          replace(new Map([[current(), spectrumFrame(kind)]]));
        }),
        clearAbove: idle((count: number) => {
          featureUsed('wavetable_editor', 'clear_above');
          const table = base();
          const frame = clearAboveOf(table[current()], count);
          const fitted = fitFrame(frame);
          replace(new Map([[current(), frame]]), table);
          say(`Harmonics above ${count} set to 0${fitted ? ` · ${FITTED}` : ''}`);
        }),

        // Process
        setScope: (scope: Scope) => $scope.next(scope),
        scope,
        scopeText,
        runProcess: idle((id: OnceProcess | 'together', label: string) => {
          featureUsed('wavetable_editor', 'process');
          const indexes = scope();
          const table = base();
          const changed = new Map<number, TableFrame>();
          if (id === 'together') {
            const out = normalizeTogether(indexes.map((i) => table[i]));
            indexes.forEach((i, j) => changed.set(i, out[j]));
          } else {
            const seed = id === 'random' ? 31 + phaseRuns++ : undefined;
            indexes.forEach((i) => changed.set(i, processFrame(id, table[i], seed)));
          }
          replace(changed, table);
          say(`${label}: ${scopeText(indexes)}`);
        }),
        setAmountId: (id: AmountProcess) => $amountId.next(id),
        setAmount: (end: 0 | 1, value: number) => {
          const pair: [number, number] = [...$amounts.value[$amountId.value]];
          pair[end] = value;
          $amounts.next({ ...$amounts.value, [$amountId.value]: pair });
        },
        // the process with an amount over the frames of Apply to: from the first to the last in a line
        runAmount: idle((label: string, text: (value: number) => string) => {
          featureUsed('wavetable_editor', 'process');
          const id = $amountId.value;
          const [from, to] = $amounts.value[id];
          const indexes = scope();
          const table = base();
          const n = indexes.length;
          const changed = new Map<number, TableFrame>();
          indexes.forEach((i, j) =>
            changed.set(i, amountFrame(id, table[i], n > 1 ? from + ((to - from) * j) / (n - 1) : from))
          );
          replace(changed, table);
          say(`${label} ${n > 1 ? `${text(from)} → ${text(to)}` : text(from)}: ${scopeText(indexes)}`);
        }),

        // the undo of the table, its selection with it (none while a stroke goes on: its copy would go on changing a
        // frame the redo keeps)
        undo: () => travel(oscActions.undoTable),
        redo: () => travel(oscActions.redoTable),
      };
    })
    .actions((model) => ({
      setTab: (tab: EditorTab) => model.$tab.next(tab),
      setTool: (tool: Tool) => {
        if (tool !== model.$tool.value) featureUsed('wavetable_editor', 'tool');
        model.$tool.next(tool);
      },
      setSymmetry: (symmetry: Symmetry) => {
        if (symmetry !== 'off') featureUsed('wavetable_editor', 'symmetry');
        model.$symmetry.next(symmetry);
      },
      setGridX: (value: number) => model.$gridX.next(value),
      setGridY: (value: number) => model.$gridY.next(value),
      setBrush: (value: number) => model.$brush.next(value),
      setHarmonicMode: (mode: HarmonicMode) => model.$harmonicMode.next(mode),
      setHarmonicScale: (scale: HarmonicScale) => model.$harmonicScale.next(scale),
      setRange: (range: HarmonicRange) => {
        if (range === 'all') featureUsed('wavetable_editor', 'harmonics_all');
        model.$range.next(range);
      },
    }))
    // the selection follows the frame shown when something else moves it (the Wave knob): alone, Apply to with it; a
    // table of fewer frames (another loaded) as well, and the anchor of ⇧ past its end goes to the frame shown (a
    // frame ⌘-clicked out of the selection stays its anchor: a range from there took frames the table has not).
    // Crossfade of Fill is of no use under Morph, however it is on (the key, an undo, a table of an audio file or
    // loaded)
    .subscriptions(({ $current, $selection, $fill }, { followScope }) => [
      combineLatest([osc.$position, osc.$waveTable, osc.$morph])
        .pipe(
          map(([position, table, morph]) => [frameIndex(position, table.length, morph), table.length]),
          distinctUntilChanged((a, b) => a[0] === b[0] && a[1] === b[1])
        )
        .subscribe(([now, count]) => {
          const { selected, anchor } = $selection.value;
          if (!selected.includes(now) || selected.some((i) => i >= count)) {
            followScope([now]);
            $selection.next({ selected: [now], anchor: now });
          } else if (anchor >= count) $selection.next({ selected, anchor: now });
          $current.next(now);
        }),
      osc.$morph.pipe(filter(Boolean)).subscribe(() => {
        if ($fill.value.mode === 'cross') $fill.next({ ...$fill.value, mode: 'spectral' });
      }),
    ])
    .destroy(({ messageTimer }) => clearTimeout(messageTimer.id));

export const { ModelProvider: TableEditorProvider, useModel: useTableEditor } = rxModelReact(
  'tableEditor',
  tableEditor
);
export type TableEditorModule = ReturnType<typeof useTableEditor>;
