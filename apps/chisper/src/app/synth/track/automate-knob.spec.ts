import { MOD_ROUTES_MAX } from '@chisper/preset-schema';
import type { ModRoute } from '../common/modules/modulation';
import { AUTOMATE_BLOCKED, automatePlan, macroNameOf } from './automate-knob';

const route = (source: ModRoute['source'], target: string, props: Partial<ModRoute> = {}): ModRoute => ({
  source,
  target,
  amount: 0.5,
  ...props,
});

// the state of a fresh preset and clip: no routes, every macro at 0, no lines
const state = (props: Partial<Parameters<typeof automatePlan>[0]> = {}) => ({
  routes: [],
  levels: [0, 0, 0, 0],
  ...props,
});

describe('automatePlan: the macro Automate in clip takes', () => {
  it('a fresh preset: MACRO 1', () => {
    expect(automatePlan(state(), 'osc1.wave')).toEqual({ macro: 'macro1', add: true });
  });

  it('the first free one: no route, a level of 0, no line (one switched off too)', () => {
    const plan = automatePlan(
      state({
        routes: [route('macro1', 'filter.cutoff'), route('lfo1', 'osc1.wave')],
        levels: [0, 0.3, 0.1, 0],
        auto: { macro4: { points: [[0, 0]], off: true } },
      }),
      'osc1.wave'
    );
    expect(plan).toEqual({ blocked: 'macros' });
    expect(automatePlan(state({ levels: [0.2, 0.3, 0, 0] }), 'osc1.wave')).toEqual({
      macro: 'macro3',
      add: true,
    });
  });

  it('the one macro on the knob, its route on or off: its line opens', () => {
    const routes = [route('env2', 'osc1.wave'), route('macro3', 'osc1.wave', { off: true })];
    expect(automatePlan(state({ routes }), 'osc1.wave')).toEqual({ macro: 'macro3', add: false });
    // two of them: a free one again
    expect(automatePlan(state({ routes: [...routes, route('macro2', 'osc1.wave')] }), 'osc1.wave')).toEqual({
      macro: 'macro1',
      add: true,
    });
  });

  it('none past the sources of the knob, the routes of the preset', () => {
    const full = ['env2', 'env3', 'lfo1', 'lfo2'].map((source) =>
      route(source as ModRoute['source'], 'osc1.wave')
    );
    expect(automatePlan(state({ routes: full }), 'osc1.wave')).toEqual({ blocked: 'knob' });
    // (its one macro among four opens)
    expect(
      automatePlan(state({ routes: [...full.slice(1), route('macro2', 'osc1.wave')] }), 'osc1.wave')
    ).toEqual({ macro: 'macro2', add: false });
    const many = Array.from({ length: MOD_ROUTES_MAX }, (_, k) => route(k % 2 ? 'env2' : 'lfo1', `knob${k}`));
    expect(automatePlan(state({ routes: many }), 'osc1.wave')).toEqual({ blocked: 'routes' });
  });

  it('says why', () => {
    expect(AUTOMATE_BLOCKED).toEqual({
      knob: 'This knob has 4 sources',
      routes: 'The preset has 64 routes',
      macros: 'Every macro has routes, a level or a line',
    });
  });
});

describe('macroNameOf: the name a macro gets from its knob', () => {
  it('within 20 characters, a word cut off left out', () => {
    expect(macroNameOf('Osc 1 Wave')).toBe('Osc 1 Wave');
    expect(macroNameOf('  Filter   Cutoff ')).toBe('Filter Cutoff');
    expect(macroNameOf('Compressor Threshold')).toBe('Compressor Threshold');
    expect(macroNameOf('Compressor Thresholds')).toBe('Compressor');
    expect(macroNameOf('Compressor Threshold low')).toBe('Compressor Threshold');
    expect(macroNameOf('Abcdefghijklmnopqrstuvwxyz')).toBe('Abcdefghijklmnopqrst');
  });
});
