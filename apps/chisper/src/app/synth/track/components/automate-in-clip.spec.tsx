import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ControlActionsApi, ControlActionsContext, MIDI_TARGET_ATTR } from '@chisper/ui-kit';
import { withElementSize } from '@chisper/ui-kit/test-utils';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { createMidiLearn, createTrack, stopModels } from '../../../../test-utils/models';
import { queryWrapper } from '../../../../test-utils/query-client';
import { recordAnalytics } from '../../../../test-utils/analytics';
import { AppProvider } from '../../../app';
import { SynthCoreContext } from '../../common/modules/synth-core';
import { TransportContext } from '../../common/modules/transport';
import { EnvelopesContext } from '../../common/modules/envelopes';
import { LfoContext } from '../../common/modules/lfos';
import { ModulationContext } from '../../common/modules/modulation';
import { Oscillator1Context, Oscillator2Context } from '../../common/modules/oscillator';
import { SynthContext } from '../../common/modules/synth';
import { InputControllerContext } from '../../common/modules/input-controller';
import { MidiControllerContext } from '../../common/modules/midi-controller';
import { FxContext } from '../../fx/modules/fx';
import { MidiLearnModelContext } from '../../common/midi-learn/midi-learn';
import { MOD_TARGETS } from '../../common/modulation/modulation-targets';
import { Oscillator1 } from '../../synth/components';
import { MidiLearnLayer } from '../../midi-learn/midi-learn-layer';
import { TrackContext, useTrack } from '../modules/track';
import { AutomateInClip } from './automate-in-clip';
import { RollWindow } from './roll-window';

jest.mock('../services/clips-api', () => ({
  fetchClip: jest.fn(() => Promise.reject(new Error('none'))),
  saveClip: jest.fn(),
  updateClip: jest.fn(),
}));

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve)));

let restoreSize: () => unknown = () => undefined;

// the values of the context of the items as a component under the provider has them, one a render
const seen: unknown[] = [];
const Reader = () => {
  seen.push(React.useContext(ControlActionsContext));
  return null;
};

// the roll while it is open (as the desktop layout has it)
const Roll = () => {
  const [{ $rollOpen }] = useTrack();
  return useBehaviorSubject($rollOpen) ? <RollWindow bottom={101} presetId={() => null} /> : null;
};

// OSC 1 and the roll under Automate in clip and MIDI Learn (the names of the knobs), on the models of the track too
const setup = async () => {
  restoreSize = withElementSize(1000, 420);
  const modules = createMidiLearn();
  await flush();
  const { track } = createTrack(modules);
  const contexts = [
    [SynthCoreContext, modules.synthCore],
    [TransportContext, modules.transport],
    [InputControllerContext, modules.inputController],
    [EnvelopesContext, modules.envelopes],
    [LfoContext, modules.lfos],
    [ModulationContext, modules.modulation],
    [Oscillator1Context, modules.osc1],
    [Oscillator2Context, modules.osc2],
    [SynthContext, modules.synth],
    [FxContext, modules.fx],
    [MidiControllerContext, modules.midi],
    [MidiLearnModelContext, modules.learn],
    [TrackContext, track],
  ] as unknown as [React.Context<unknown>, unknown][];
  const ui = contexts.reduceRight<React.ReactNode>(
    (children, [Context, value]) => <Context.Provider value={value}>{children}</Context.Provider>,
    <MidiLearnLayer>
      <AutomateInClip>
        <Reader />
        <Oscillator1 />
        <Roll />
      </AutomateInClip>
    </MidiLearnLayer>
  );
  const { wrapper: Queries } = queryWrapper();
  render(
    <Queries>
      <AppProvider initial={{}}>{ui}</AppProvider>
    </Queries>
  );
  const knob = (id: string) => document.querySelector(`[${MIDI_TARGET_ATTR}='${id}']`) as HTMLElement;
  // the menu of a knob opened, its item of Automate in clip
  const item = (id: string) => {
    fireEvent.contextMenu(knob(id));
    return within(screen.getByRole('dialog')).getByRole('button', {
      name: /Automate in clip/,
    }) as HTMLButtonElement;
  };
  const [modulationModel, modulationActions] = modules.modulation;
  const [model, actions] = track;
  return { ...modules, model, actions, modulationModel, modulationActions, knob, item };
};

afterEach(() => {
  seen.length = 0;
  restoreSize();
  stopModels();
  sessionStorage.clear();
  localStorage.clear();
});

describe('Automate in clip', () => {
  it('routes a free macro to the knob, named by it, and opens the roll on its line, the keys on it', async () => {
    const { item, modulationModel, model } = await setup();
    const automate = item('osc1.wave');
    expect(automate.textContent).toBe('Automate in clipMACRO 1');
    fireEvent.click(automate);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(modulationModel.$routes.value).toEqual([{ source: 'macro1', target: 'osc1.wave', amount: 0.5 }]);
    expect(modulationModel.$macroNames.value).toEqual(['Osc 1 Wave', '', '', '']);
    expect(model.$rollOpen.value).toBe(true);
    const tab = screen.getByTestId('lane-tab-macro1');
    expect(tab.textContent).toMatch('Osc 1 Wave');
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('roll-line').classList.contains('focused')).toBe(true);
    expect(model.$shownLine.value).toBeNull();
  });

  it('a macro whose routes are gone is free again: by its number in the item, named by the new knob', async () => {
    const { item, modulationModel, modulationActions } = await setup();
    fireEvent.click(item('osc1.wave'));
    act(() => modulationActions.removeRoute('macro1', 'osc1.wave'));
    const automate = item('osc1.pan');
    expect(automate.textContent).toBe('Automate in clipMACRO 1');
    fireEvent.click(automate);
    expect(modulationModel.$routes.value).toEqual([{ source: 'macro1', target: 'osc1.pan', amount: 0.5 }]);
    expect(modulationModel.$macroNames.value).toEqual(['Osc 1 Pan', '', '', '']);
  });

  it('leaves a centered knob where it is (uni at a level of 0)', async () => {
    const { item, modulationModel, osc1 } = await setup();
    const pan = osc1[0].$pan.value;
    fireEvent.click(item('osc1.pan'));
    expect(modulationModel.$routes.value).toEqual([{ source: 'macro1', target: 'osc1.pan', amount: 0.5 }]);
    expect(osc1[0].$pan.value).toBe(pan);
  });

  it('the one macro on the knob: its line opens while the roll is open, its name the value of the item', async () => {
    const { item, modulationModel, modulationActions, actions } = await setup();
    modulationActions.addRoute('macro2', 'osc1.wave', 0.3);
    modulationActions.setMacroName('macro2', 'Sweep');
    act(() => actions.setRollOpen(true));
    expect(screen.queryByTestId('lane-tab-macro2')).toBeNull();
    const routes = modulationModel.$routes.value;
    const automate = item('osc1.wave');
    expect(automate.textContent).toBe('Automate in clipSweep');
    fireEvent.click(automate);
    expect(modulationModel.$routes.value).toBe(routes);
    expect(screen.getByTestId('lane-tab-macro2').getAttribute('aria-selected')).toBe('true');
  });

  it('disabled and says why: no free macro, a knob of 4 sources, 64 routes', async () => {
    const { item, modulationModel, modulationActions, actions, model } = await setup();
    modulationActions.addRoute('macro1', 'filter.cutoff');
    modulationActions.setMacro('macro2', 0.4);
    modulationActions.setMacro('macro3', 0.1);
    actions.setLine('macro4', [[0, 500]]);
    const automate = item('osc1.wave');
    expect(automate.disabled).toBe(true);
    expect(automate.textContent).toBe('Automate in clip');
    expect(screen.getByText('Every macro has routes, a level or a line')).toBeTruthy();
    fireEvent.click(automate);
    expect(model.$rollOpen.value).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    actions.setLine('macro4', null);
    for (const source of ['env2', 'env3', 'lfo1', 'lfo2'] as const)
      modulationActions.addRoute(source, 'osc1.gain');
    expect(item('osc1.gain').disabled).toBe(true);
    expect(screen.getByText('This knob has 4 sources')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    // 64 routes (the routes past them refused), none on the knob
    const knobs = Object.keys(MOD_TARGETS).filter((id) => !id.startsWith('lfo') && id !== 'osc1.wave');
    for (const target of knobs)
      for (const source of ['env2', 'env3', 'lfo1', 'lfo2'] as const)
        modulationActions.addRoute(source, target);
    expect(modulationModel.$routes.value).toHaveLength(64);
    expect(item('osc1.wave').disabled).toBe(true);
    expect(screen.getByText('The preset has 64 routes')).toBeTruthy();
  });

  it('is a use of the track, of a route of the macro; its name is not one typed', async () => {
    const { item } = await setup();
    const { features } = recordAnalytics();
    fireEvent.click(item('osc1.wave'));
    expect(features()).toEqual(['track:automate', 'route:macro1']);
  });

  it('renders nothing as the macros, the routes, their names and the lines change: a menu reads them as it opens', async () => {
    const { modulationActions, actions } = await setup();
    const renders = seen.length;
    act(() => modulationActions.setMacro('macro2', 0.5));
    act(() => modulationActions.addRoute('macro3', 'filter.cutoff', 0.2));
    act(() => modulationActions.setMacroName('macro4', 'Wide'));
    act(() => actions.setLine('macro1', [[0, 500]]));
    expect(seen.length).toBe(renders);
    expect(new Set(seen).size).toBe(1);
  });

  it('tells a menu as it subscribes: a change between its render and its subscription is not lost', async () => {
    const { modulationActions } = await setup();
    const api = seen[seen.length - 1] as ControlActionsApi;
    expect(api.items('osc1.wave')[0].detail).toBe('MACRO 1');
    act(() => modulationActions.setMacro('macro1', 0.3));
    const listener = jest.fn();
    const unsubscribe = api.subscribe(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(api.items('osc1.wave')[0].detail).toBe('MACRO 2');
    unsubscribe();
    act(() => modulationActions.setMacro('macro2', 0.3));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('an open menu follows them', async () => {
    const { item, modulationActions, actions } = await setup();
    expect(item('osc1.wave').textContent).toBe('Automate in clipMACRO 1');
    const open = () =>
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /Automate in clip/,
      }) as HTMLButtonElement;
    act(() => modulationActions.setMacro('macro1', 0.3));
    expect(open().textContent).toBe('Automate in clipMACRO 2');
    act(() => {
      modulationActions.setMacro('macro2', 0.1);
      modulationActions.addRoute('macro3', 'filter.cutoff');
      actions.setLine('macro4', [[0, 500]]);
    });
    expect(open().disabled).toBe(true);
    expect(screen.getByText('Every macro has routes, a level or a line')).toBeTruthy();
  });
});
