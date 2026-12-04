import {
  ClipAuto,
  cutName,
  isMacro,
  MACRO_NAME_MAX_LENGTH,
  MacroId,
  MACROS,
  MOD_KNOB_SOURCES_MAX,
  MOD_ROUTES_MAX,
  normalizeName,
} from '@chisper/preset-schema';
import { knobFull, ModRoute, routesFull } from '../common/modules/modulation';

// what Automate in clip (the menu of a knob) does with the knob: opens the line of a macro, the one on it or a free one
// it routes to it first (`add`), or can't (why)
export type AutomateBlock = 'knob' | 'routes' | 'macros';
export type AutomatePlan = { macro: MacroId; add: boolean } | { blocked: AutomateBlock };

export const AUTOMATE_BLOCKED: Record<AutomateBlock, string> = {
  knob: `This knob has ${MOD_KNOB_SOURCES_MAX} sources`,
  routes: `The preset has ${MOD_ROUTES_MAX} routes`,
  macros: 'Every macro has routes, a level or a line',
};

interface AutomateState {
  routes: readonly ModRoute[];
  // the levels of the macros of the preset (in the order of MACROS)
  levels: readonly number[];
  // the lines of the clip
  auto?: ClipAuto;
}

// a macro is free: no route, its level 0, no line in the clip (one switched off is a line too). Its name doesn't
// count: a macro without routes shows none and the preset keeps none (one left from its routes, gone since, too)
const isFree = ({ routes, levels, auto }: AutomateState, id: MacroId, k: number) =>
  !routes.some((route) => route.source === id) && levels[k] === 0 && !auto?.[id]?.points.length;

// the macro a knob is automated by: the one macro on it (its route on or off), else the first free one routed to it
// (none past the sources of the knob, the routes of the preset, or without a free macro: why)
export const automatePlan = (state: AutomateState, target: string): AutomatePlan => {
  const own = state.routes.filter((route) => route.target === target && isMacro(route.source));
  if (own.length === 1) return { macro: own[0].source as MacroId, add: false };
  if (knobFull(state.routes, target)) return { blocked: 'knob' };
  if (routesFull(state.routes)) return { blocked: 'routes' };
  const free = MACROS.find((id, k) => isFree(state, id, k));
  return free ? { macro: free, add: true } : { blocked: 'macros' };
};

// the name a macro gets from its knob (Osc 1 Wave): within the longest name of a macro, a word cut off left out
export const macroNameOf = (knob: string) => {
  const whole = normalizeName(knob);
  const cut = cutName(whole, MACRO_NAME_MAX_LENGTH);
  if (cut.length === whole.length || whole[cut.length] === ' ') return cut;
  const space = cut.lastIndexOf(' ');
  return space > 0 ? cut.slice(0, space) : cut;
};
