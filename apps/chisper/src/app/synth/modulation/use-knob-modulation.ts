import React from 'react';
import { BehaviorSubject, combineLatest, distinctUntilChanged, map } from 'rxjs';
import { HandleModulation, HandleProps } from '@chisper/ui-kit';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import { number } from '@chisper/math';
import { ENVELOPES, isLfo, isMacro, MacroId, MACROS, MOD_SOURCES, ModSource } from '@chisper/preset-schema';
import { knobFull, ModRoute, ModulationContext, routesFull } from '../common/modules/modulation';
import { EnvelopesContext } from '../common/modules/envelopes';
import { SynthContext } from '../common/modules/synth';
import { SynthCoreContext } from '../common/modules/synth-core';
import { FxContext } from '../fx/modules/fx';
import { amountInUnits, MOD_TARGETS, ModScale } from '../common/modulation/modulation-targets';
import { isLfoSource, LFO_SOURCE } from '../common/chain/chain-params';
import { noteLevel } from '../fx/effects/fx-modulation';
import { SOURCE_COLORS, sourceLabel } from '../envelope/envelope-colors';

const NO_ROUTES = new BehaviorSubject<ModRoute[]>([]);
const NO_NAMES = new BehaviorSubject<string[]>([]);
const NO_LABELS = new BehaviorSubject('');
const NOT_LIVE = new BehaviorSubject(false);
const LIVE = new BehaviorSubject(true);
// without the envelopes model (a spec of a section) the tab the model starts with
const FIRST_TAB = new BehaviorSubject<ModSource>(ENVELOPES[0]);

// the labels of the macros of a key (macro1,macro3), one a line (a name has no line break: its whitespace is
// collapsed)
const labelsOf = (key: string, names: readonly string[]) =>
  key &&
  key
    .split(',')
    .map((id) => sourceLabel(id as MacroId, names))
    .join('\n');

const sign = (value: number) => (value > 0 ? '+' : value < 0 ? '-' : '');

// the amount of a route in the units of its knob: octaves for a log one (+2.4 oct), a share of the range of a
// linear one or of the travel of a pow one (+35%)
export const formatAmount = (amount: number, scale: ModScale, range: [number, number]) =>
  scale === 'log'
    ? `${sign(amount)}${Math.abs(number.round(amountInUnits(amount, scale, range), 10))} oct`
    : `${sign(amount)}${Math.round(Math.abs(amount) * 100)}%`;

// the scale and the range of a knob whose amounts depend on its state (the knobs of the filter: the type)
interface KnobScale {
  scale: ModScale;
  range: [number, number];
}

// the modulation props of the knob of a target (modulation-targets.ts): the drop target of the tabs (none once
// the routes or the sources of the knob are full), the routes on it (a section of the amount dot each, the arc of
// the one of the selected tab, the dot changes it, Shift+Alt+click on the knob switches its polarity; the menu of
// the knob switches each on or off, its polarity, removes it, or all of them at once), and its id of MIDI Learn (the
// target: a CC moves the knob). Without the modulation model (a spec of a section) the knob has none
export type KnobModulation = Pick<
  HandleProps,
  'modTarget' | 'modulations' | 'onClearModulations' | 'midiTarget'
>;

export const useKnobModulation = (target: string, knob?: KnobScale): KnobModulation => {
  const module = React.useContext(ModulationContext);
  const $routes = module?.[0].$routes ?? NO_ROUTES;
  const routes = useBehaviorSubject($routes);
  const actions = module?.[1];
  // the selected tab: only its route shows its arc on the knob and the dot changes it, every route moves the
  // mark
  const $selected = React.useContext(EnvelopesContext)?.[0].$selected ?? FIRST_TAB;
  const selected = useBehaviorSubject($selected);
  // the live mark of the knob (the sum of its routes): the level of each source in the last note (as the fx
  // follow it), while voices sound: only a knob with routes renders, when the first voice starts and the last
  // one ends. The knob of an effect an LFO or a macro moves moves without a note too (the LFOs of the fx run on
  // their clocks), while the effect is in the chain and on (else nothing moves it: without the fx model, a spec of
  // a section, always); the route of a macro on any other knob always (its level is the node's: the mark shows
  // where the knob is, without a note too), the other routes of that knob while voices sound; a route switched off
  // moves nothing
  const synth = React.useContext(SynthContext);
  const core = React.useContext(SynthCoreContext);
  const fx = React.useContext(FxContext)?.[0];
  const $voices = synth?.[0].$voicesCount;
  const own = routes.filter((route) => route.target === target && !route.off);
  const routed = own.length > 0;
  const knobTarget = MOD_TARGETS[target];
  const noteless = own.some(({ source }) => isLfo(source) || isMacro(source));
  const effect = knobTarget?.kind === 'fx' && noteless ? knobTarget.fx : null;
  const $live = React.useMemo(
    () =>
      effect && fx
        ? combineLatest([fx.$chain, fx.$effects]).pipe(
            map(([chain, effects]) => chain.includes(effect) && effects[effect].on),
            distinctUntilChanged()
          )
        : effect
          ? LIVE
          : $voices && routed
            ? $voices.pipe(
                map((count) => count > 0),
                distinctUntilChanged()
              )
            : NOT_LIVE,
    [$voices, routed, effect, fx]
  );
  const live = useObservable(
    $live,
    effect
      ? !fx || (fx.$effects.value[effect].added && fx.$effects.value[effect].on)
      : routed && ($voices?.value ?? 0) > 0
  );
  // the labels of the routes, a macro under its name: a name typed renders the knobs its macro moves, not the others.
  // Its macros as a key: an amount moved or a route of another knob keeps the stream, a knob without one has none
  const $macroNames = module?.[0].$macroNames ?? NO_NAMES;
  const macrosOn = MACROS.filter((id) =>
    routes.some((route) => route.target === target && route.source === id)
  ).join(',');
  const $macroLabels = React.useMemo(
    () =>
      macrosOn
        ? $macroNames.pipe(
            map((names) => labelsOf(macrosOn, names)),
            distinctUntilChanged()
          )
        : NO_LABELS,
    [$macroNames, macrosOn]
  );
  const macroLabels = useObservable($macroLabels, labelsOf(macrosOn, $macroNames.value));
  const liveMacro = module?.[0].liveMacro;
  const level = React.useCallback(
    (source: ModSource) => () => {
      // (the level of a macro is the model's, as it sounds, a line of the track too: with a note or without, without
      // the synth too)
      if (isMacro(source)) return liveMacro?.(MACROS.indexOf(source)) ?? null;
      if (!synth || !core) return null;
      const { audioCtx } = core[0];
      const index = MOD_SOURCES.indexOf(source);
      if (isLfoSource(index)) {
        return synth[0].noteLfos.level(index - LFO_SOURCE, audioCtx.currentTime * audioCtx.sampleRate);
      }
      const note = synth[0].$fxNote.value;
      if (!note) return null;
      return noteLevel(note, index, audioCtx.currentTime - note.start);
    },
    [synth, core, liveMacro]
  );
  const scale = knob?.scale;
  const [min, max] = knob?.range ?? [];
  return React.useMemo(() => {
    const definition = MOD_TARGETS[target];
    if (!module || !definition) return {};
    const units: KnobScale | undefined =
      scale && min !== undefined && max !== undefined
        ? { scale, range: [min, max] }
        : // the knobs of the voice and of the LFOs carry their own (those of the filter and the fx: none here)
          definition.kind === 'filter' || definition.kind === 'fx'
          ? undefined
          : definition;
    // in the order of the sources: each has its section of the dot in the same place
    const modulations = routes
      .filter((route) => route.target === target)
      .sort((a, b) => MOD_SOURCES.indexOf(a.source) - MOD_SOURCES.indexOf(b.source))
      .map(({ source, amount, bipolar, off }): HandleModulation => ({
        id: source,
        color: SOURCE_COLORS[source],
        amount,
        label: sourceLabel(source, $macroNames.value),
        onChange: (value) => actions?.setAmount(source, target, value),
        onRemove: () => actions?.removeRoute(source, target),
        formatAmount: units && ((value) => formatAmount(value, units.scale, units.range)),
        level: level(source),
        live: live || (!effect && isMacro(source)),
        selected: source === selected,
        ...(bipolar && { bipolar }),
        onPolarity: (value) => actions?.setPolarity(source, target, value),
        ...(off && { off }),
        onOff: (value) => actions?.setOff(source, target, value),
      }));
    const full = routesFull(routes) || knobFull(routes, target);
    return {
      modTarget: full ? undefined : target,
      modulations,
      onClearModulations: () => actions?.removeRoutes(target),
      midiTarget: target,
    };
    // (macroLabels: the names of its macros changed)
  }, [module, actions, routes, target, scale, min, max, level, live, selected, $macroNames, macroLabels]);
};
