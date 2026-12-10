import { Subject } from 'rxjs';
import { isEqual } from 'lodash';
import { ArrayBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import {
  cutName,
  isLfo,
  isLfoKnob,
  MACRO_KEYS,
  MACRO_NAME_KEYS,
  MACRO_NAME_MAX_LENGTH,
  MacroId,
  MACROS,
  MOD_KNOB_SOURCES_MAX,
  MOD_ROUTES_MAX,
  MOD_SOURCES,
  ModSource,
  ModValue,
} from '@chisper/preset-schema';
import { urlSnapshotPlugin } from '../../../app';
import { featureUsed } from '../../../common/services/analytics';
import { bipolarByDefault, isModTarget } from '../modulation/modulation-targets';

// a source (ENV 1–3, VELO, LFO 1–4, MACRO 1–4) moves a knob (a target of modulation-targets.ts) by amount × its level: amount
// is a share of the range of the knob in its scale, -1..1; a bipolar route moves it around its value, amount ×
// (level - ½); one switched off (the menu of the knob) is kept with its amount and moves nothing
export interface ModRoute {
  source: ModSource;
  target: string;
  amount: number;
  bipolar?: boolean;
  off?: boolean;
}

// a route of `source` reads it (its dot shows the note): not one switched off (it still counts in the limits)
export const readsSource = (routes: ModRoute[], source: ModSource) =>
  routes.some((route) => route.source === source && !route.off);

// a route dropped on a knob: half its range, audible at once
export const DEFAULT_AMOUNT = 0.5;

// no route can be added (MOD_ROUTES_MAX): the knobs take no tab
export const routesFull = (routes: readonly ModRoute[]) => routes.length >= MOD_ROUTES_MAX;
// the knob takes no other source (MOD_KNOB_SOURCES_MAX)
export const knobFull = (routes: readonly ModRoute[], target: string) =>
  routes.filter((route) => route.target === target).length >= MOD_KNOB_SOURCES_MAX;
// a source can move the knob: a knob of the app, no LFO on a knob of an LFO
export const takesSource = (source: ModSource, target: string) =>
  isModTarget(target) && !(isLfo(source) && isLfoKnob(target));
// the first routes within the limits: of all of them and of each knob
const withinLimits = (routes: ModRoute[]) =>
  routes.reduce<ModRoute[]>(
    (kept, route) => (routesFull(kept) || knobFull(kept, route.target) ? kept : [...kept, route]),
    []
  );

// the step of the knob of a macro (a knob rounds to 1 / precision)
export const MACRO_PRECISION = 100;

const clampAmount = (amount: number) => Math.min(1, Math.max(-1, amount));
const clampLevel = (level: number) => Math.min(1, Math.max(0, level));

// who moved a macro (setMacro): a hand on its knob, a CC of a MIDI input (MIDI Learn); the track moves only the
// engine (automate)
export type MacroSource = 'hand' | 'midi';
// the levels of the macros the engine is told (null: that macro as it is) from `at` (seconds of the context; none:
// the next block); with `until` a piece of a line of the track: from `at` linearly from where the macro is to its
// level there
export interface MacroMove {
  levels: (number | null)[];
  at?: number;
  until?: number;
}
// the lines of the track (it tells the model as it is made, after it): whether one holds macro `index` now (it plays
// it: the level of the preset waits), its level where the output plays (null: none known yet); a move of a hand or a
// CC, which while REC records it writes into the line of its macro (true: taken, the level of the preset stays), else
// takes the macro from the line that holds it; the knob of a macro pressed and let go (a hand writes while it holds it)
export interface MacroAutomation {
  holds: (index: number) => boolean;
  level: (index: number) => number | null;
  record?: (index: number, level: number) => boolean;
  touch?: (index: number, active: boolean) => void;
}
// a level of the snapshot: within 0..1, anything else 0 (a missing key too)
const levelOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? clampLevel(value) : 0;

interface PresetLevels {
  $macros: ArrayBS<number[]>;
  $macroMoves: Subject<readonly MacroMove[]>;
  automation: { current: MacroAutomation | null };
}
// the levels of the preset (null: that macro as it is), the engine told in one message: not those of the macros a line
// of the track holds (it plays them: their levels wait for it to let them go)
const setPresetLevels = (
  { $macros, $macroMoves, automation }: PresetLevels,
  levels: readonly (number | null)[]
) => {
  $macros.next($macros.value.map((level, k) => levels[k] ?? level));
  $macroMoves.next([
    { levels: MACROS.map((_, k) => (automation.current?.holds(k) ? null : (levels[k] ?? null))) },
  ]);
};
// a name of the snapshot: trimmed, whitespace collapsed, within its length; anything else none (a missing key too)
const nameOf = (value: unknown) => (typeof value === 'string' ? cutName(value, MACRO_NAME_MAX_LENGTH) : '');
const routeKey = ({ source, target }: Pick<ModRoute, 'source' | 'target'>) => `${source}:${target}`;
const isSource = (value: string): value is ModSource => (MOD_SOURCES as readonly string[]).includes(value);
// a route of the snapshot: a uni one is its amount, a bipolar one { a, bi: true }, one switched off has off: true
const routeValue = ({ amount, bipolar, off }: ModRoute): ModValue =>
  bipolar || off ? { a: amount, ...(bipolar && { bi: true }), ...(off && { off: true }) } : amount;
const fromValue = (value: unknown): Pick<ModRoute, 'amount' | 'bipolar' | 'off'> | null => {
  if (typeof value === 'number') return { amount: clampAmount(value) };
  if (typeof value !== 'object' || value === null) return null;
  const { a, bi, off } = value as { a?: unknown; bi?: unknown; off?: unknown };
  if (typeof a !== 'number') return null;
  return {
    amount: clampAmount(a),
    ...(bi === true && { bipolar: true }),
    ...(off === true && { off: true }),
  };
};

// the routes of the modulation, one per source and knob; saved as { 'env2:osc1.wave': 0.5 }, a bipolar one as
// { 'lfo1:filter.gain': { a: 0.5, bi: true } }, one switched off as { a: 0.5, off: true } (snapshot mod). The levels
// of the macros MACRO 1–4 (0..1, in the order of MACROS) of the preset, saved as { m1: 0.5 } without the levels of 0
// (snapshot mac); every move of them goes to the engine with its time ($macroMoves, the moves of a task at once: the
// synth tells the node, the routes stay). A line of the track that holds a macro plays it, its level of the preset
// waits (sent once the line lets it go: the track releases it); while REC records a hand or a CC writes the line
// ($written: its knob shows that level, the preset's stays); liveMacro is the level as it sounds. The names of
// the macros as typed (in the order of MACROS, none: ''), saved as { n1: 'Bright' } only of a macro that has routes
// (one that lost its last keeps its name in the tab, a route added again shows it)
export const modulation = () =>
  rxModel(() => {
    const $routes = new ArrayBS<ModRoute[]>([]);
    const $macros = new ArrayBS<number[]>(MACROS.map(() => 0));
    const $macroNames = new ArrayBS<string[]>(MACROS.map(() => ''));
    const $macroMoves = new Subject<readonly MacroMove[]>();
    // the levels a hand or a CC writes the macros at into the lines of the track while REC records (null: none)
    const $written = new ArrayBS<(number | null)[]>(MACROS.map(() => null));
    // the macros a line of the track plays now (the track tells them; their knobs mark the level it plays while it does)
    const $linesPlaying = new ArrayBS<boolean[]>(MACROS.map(() => false));
    const automation = { current: null as MacroAutomation | null };
    // the level of the line of the track that holds macro `index` where the output plays, or the one written into it
    // (null: none)
    const lineMacro = (index: number) => $written.value[index] ?? automation.current?.level(index) ?? null;
    // the level of macro `index` as it sounds: of the line of the track that holds it, where the output plays (or
    // written into it); else the preset's (the marks of the knobs, the LFOs and the sums of the main thread)
    const liveMacro = (index: number) => lineMacro(index) ?? $macros.value[index];
    // the levels of all of them as they sound, written into one array at each call (the LFOs of the main thread read
    // them at every point: no garbage; read at once, never kept)
    const live = MACROS.map(() => 0);
    const liveMacros = () => {
      for (let k = 0; k < live.length; k++) live[k] = liveMacro(k);
      return live;
    };
    return {
      $routes,
      $macros,
      $macroNames,
      $macroMoves,
      $written,
      $linesPlaying,
      automation,
      liveMacro,
      liveMacros,
      // (the mark of the level as it sounds on its knobs)
      lineMacro,
    };
  })
    .actions(({ $routes, $macros, $macroNames, $macroMoves, $written, $linesPlaying, automation }) => {
      const setWritten = (index: number, level: number | null) => {
        if ($written.value[index] !== level)
          $written.next($written.value.map((other, k) => (k === index ? level : other)));
      };
      const find = (source: ModSource, target: string) =>
        $routes.value.find((route) => route.source === source && route.target === target);
      const update = (source: ModSource, target: string, change: (route: ModRoute) => ModRoute) =>
        $routes.next(
          $routes.value.map((route) =>
            route.source === source && route.target === target ? change(route) : route
          )
        );
      // a flag of a route: set, or left out of it
      const setFlag = (flag: 'bipolar' | 'off') => (source: ModSource, target: string, value: boolean) => {
        const route = find(source, target);
        if (!route || !!route[flag] === value) return;
        update(source, target, ({ [flag]: _, ...rest }) => (value ? { ...rest, [flag]: value } : rest));
      };
      return {
        // a source already on the knob keeps its amount, none is added past the limits; an LFO bipolar by default
        // on a knob centered on 0 (around its value), a macro, an envelope and VELO uni (up from it: at rest the knob
        // is its value)
        addRoute: (
          source: ModSource,
          target: string,
          amount = DEFAULT_AMOUNT,
          bipolar = bipolarByDefault(source, target)
        ) => {
          if (find(source, target) || !takesSource(source, target)) return;
          if (routesFull($routes.value) || knobFull($routes.value, target)) return;
          const route: ModRoute = { source, target, amount: clampAmount(amount) };
          featureUsed('route', source);
          $routes.next([...$routes.value, bipolar ? { ...route, bipolar } : route]);
        },
        setAmount: (source: ModSource, target: string, amount: number) => {
          if (!find(source, target)) return;
          update(source, target, (route) => ({ ...route, amount: clampAmount(amount) }));
        },
        // uni (up from the knob) or bipolar (around it)
        setPolarity: setFlag('bipolar'),
        // switched off a route keeps its amount and polarity, moving nothing
        setOff: setFlag('off'),
        removeRoute: (source: ModSource, target: string) =>
          $routes.next($routes.value.filter((route) => route.source !== source || route.target !== target)),
        // every route of a knob at once
        removeRoutes: (target: string) => {
          if (!$routes.value.some((route) => route.target === target)) return;
          $routes.next($routes.value.filter((route) => route.target !== target));
        },
        // the level of a macro (within 0..1; not a number: nothing) from `at` on (seconds of the context; none: the
        // next block), moved by `source` (the knob of the macro: a hand). The engine glides to it, the routes stay.
        // It moves the level of the preset (the track takes the macro from its line), or while REC records it is
        // written into the line ($written)
        setMacro: (id: MacroId, level: number, at?: number, source: MacroSource = 'hand') => {
          const index = MACROS.indexOf(id);
          if (index < 0 || !Number.isFinite(level)) return;
          const value = clampLevel(level);
          if (source === 'hand') featureUsed('macro', id);
          if (automation.current?.record?.(index, value)) setWritten(index, value);
          else if ($macros.value[index] !== value)
            $macros.next($macros.value.map((other, k) => (k === index ? value : other)));
          $macroMoves.next([{ levels: MACROS.map((_, k) => (k === index ? value : null)), at }]);
        },
        // the levels of the preset again (the macros of a null, or not a number: as they are; RESET of the card of the
        // browser): neither written into a line while REC records nor taken from one that holds its macro (it plays it,
        // the level waits for it as a preset's does); a use of the caller's
        setPresetMacros: (levels: readonly (number | null)[]) =>
          setPresetLevels(
            { $macros, $macroMoves, automation },
            MACROS.map((_, k) => {
              const level = levels[k];
              return typeof level === 'number' && Number.isFinite(level) ? clampLevel(level) : null;
            })
          ),
        // the knob of a macro pressed (true) and let go: while REC records a hand writes its line as long as it holds it
        touchMacro: (id: MacroId, active: boolean) => {
          const index = MACROS.indexOf(id);
          if (index >= 0) automation.current?.touch?.(index, active);
        },
        // the track writes macro `index` into its line no more: its knob shows the level of the preset again
        endWritten: (index: number) => setWritten(index, null),
        // the pieces of the lines of the track (one message to the node)
        automate: (moves: readonly MacroMove[]) => {
          if (moves.length) $macroMoves.next(moves);
        },
        // the lines of the track let these macros go: their levels of the preset from the next block, gliding
        releaseMacros: (indexes: readonly number[]) => {
          if (!indexes.length) return;
          $macroMoves.next([
            { levels: MACROS.map((_, k) => (indexes.includes(k) ? $macros.value[k] : null)) },
          ]);
        },
        // the lines of the track (null: none, it is gone: it writes nothing, plays none)
        setAutomation: (lines: MacroAutomation | null) => {
          automation.current = lines;
          if (lines) return;
          MACROS.forEach((_, k) => setWritten(k, null));
          if ($linesPlaying.value.some(Boolean)) $linesPlaying.next(MACROS.map(() => false));
        },
        // the macros a line of the track plays now
        setLinesPlaying: (playing: readonly boolean[]) => {
          if (!isEqual(playing, $linesPlaying.value)) $linesPlaying.next([...playing]);
        },
        // the name of a macro as typed (its field under it; the snapshot keeps it trimmed); `typed` false: the app
        // named it (Automate in clip: the name of its knob), no use of the feature
        setMacroName: (id: MacroId, name: string, typed = true) => {
          const index = MACROS.indexOf(id);
          if (index < 0 || $macroNames.value[index] === name) return;
          if (typed) featureUsed('macro_name', id);
          $macroNames.next($macroNames.value.map((other, k) => (k === index ? name : other)));
        },
      };
    })
    .plugins([
      urlSnapshotPlugin({
        modelToSnap: ({ $routes }) =>
          Object.fromEntries($routes.value.map((route) => [routeKey(route), routeValue(route)])) as Record<
            string,
            ModValue
          >,
        // a missing key is no route; an unknown source or knob (a newer preset), an LFO on a knob of an LFO and a
        // value that is neither an amount nor an object with one are left out, the routes past the limits too (an
        // edited url: the state stays one a preset can save)
        applySnap: (snap, { $routes }) =>
          $routes.next(
            withinLimits(
              Object.entries(snap).flatMap(([key, value]): ModRoute[] => {
                const [source, target] = key.split(':');
                const route = fromValue(value);
                if (!route || !isSource(source) || !target || !takesSource(source, target)) return [];
                return [{ source, target, ...route }];
              })
            )
          ),
      }),
      // mac: { m1: 0.5, n1: 'Bright' }, a level of 0 left out (the presets without macros keep their hashes), a name
      // only of a macro with routes and not empty; a missing key is 0, no name
      urlSnapshotPlugin({
        prefix: 'mac',
        modelToSnap: ({ $macros, $macroNames, $routes }) =>
          Object.fromEntries(
            MACROS.flatMap((id, k) => {
              const level = $macros.value[k];
              // (cut as the schema takes it: a name longer would make the whole state one no preset can save)
              const name = cutName($macroNames.value[k], MACRO_NAME_MAX_LENGTH);
              const routed = $routes.value.some((route) => route.source === id);
              return [
                ...(level !== 0 ? [[MACRO_KEYS[id], level]] : []),
                ...(name && routed ? [[MACRO_NAME_KEYS[id], name]] : []),
              ];
            })
          ) as Record<string, number | string>,
        // (a macro a line of the track holds keeps playing it: its level waits for the line to let it go)
        applySnap: (snap, model) => {
          setPresetLevels(
            model,
            MACROS.map((id) => levelOf(snap[MACRO_KEYS[id]]))
          );
          model.$macroNames.next(MACROS.map((id) => nameOf(snap[MACRO_NAME_KEYS[id]])));
        },
      }),
    ]);

export const {
  ModelProvider: ModulationProvider,
  useModel: useModulation,
  Context: ModulationContext,
} = rxModelReact('mod', modulation);

export type ModulationModule = ReturnType<typeof useModulation>;
