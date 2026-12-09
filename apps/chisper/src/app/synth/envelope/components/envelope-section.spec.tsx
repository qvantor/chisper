import React from 'react';
import { BehaviorSubject } from 'rxjs';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AdsrEnvelope, formatTime, LONG_PRESS, VelocityCurve, VelocityDot } from '@chisper/ui-kit';
import { sizedElements } from '@chisper/ui-kit/test-utils';
import {
  divisionIndex,
  ENVELOPE_DIVISIONS,
  ENVELOPE_TIME_DIVISIONS,
  MOD_SOURCES,
} from '@chisper/preset-schema';
import { EnvelopesProvider, ModulationProvider, useEnvelopes, useModulation } from '../../common/modules';
import { EnvelopesModule, envelopeSeconds } from '../../common/modules/envelopes';
import { ModulationModule } from '../../common/modules/modulation';
import { SynthContext, SynthModule } from '../../common/modules/synth';
import type { FxNote } from '../../fx/effects/fx-modulation';
import { MOD_TARGETS } from '../../common/modulation/modulation-targets';
import { createTransport } from '../../../../test-utils/models';
import { TransportContext } from '../../common/modules/transport';
import { EnvelopeSection } from './envelope-section';
import { VelocitySection } from './velocity-section';
import { EnvelopeDot } from './envelope-dot';

jest.mock('@chisper/ui-kit', () => ({
  ...jest.requireActual('@chisper/ui-kit'),
  AdsrEnvelope: jest.fn(() => null),
  VelocityCurve: jest.fn(() => null),
  VelocityDot: jest.fn(() => null),
}));

const Capture = ({ onModel }: { onModel: (modules: [EnvelopesModule, ModulationModule]) => void }) => {
  onModel([useEnvelopes(), useModulation()]);
  return null;
};

const setup = () => {
  let envelopes: EnvelopesModule | undefined;
  let modulation: ModulationModule | undefined;
  const transport = createTransport();
  render(
    <TransportContext.Provider value={transport}>
      <EnvelopesProvider initial={undefined} transport={transport}>
        <ModulationProvider initial={undefined}>
          <Capture onModel={(modules) => ([envelopes, modulation] = modules)} />
          <EnvelopeSection />
          <VelocitySection />
          <div data-mod-target='osc1.wave' data-testid='knob' />
        </ModulationProvider>
      </EnvelopesProvider>
    </TransportContext.Provider>
  );
  if (!envelopes || !modulation) throw new Error('the models are not initialized');
  // the props of the chart and the knobs in the last render
  const props = () =>
    (AdsrEnvelope as jest.Mock).mock.lastCall?.[0] as React.ComponentProps<typeof AdsrEnvelope>;
  const velocityProps = () =>
    (VelocityCurve as jest.Mock).mock.lastCall?.[0] as React.ComponentProps<typeof VelocityCurve>;
  return { envelopes, modulation, props, velocityProps, transport };
};

// jsdom has no PointerEvent: a mouse event with the pointer type name, a pointerId and a pointerType (a mouse, or a
// finger: 'touch') works for React and the document listeners of the drag
const pointer = (
  type: string,
  target: EventTarget,
  [clientX, clientY]: [number, number],
  pointerType = 'mouse'
) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  act(() => {
    target.dispatchEvent(event);
  });
};

// drags a tab onto the element at the end (jsdom has no layout: elementFromPoint gives it)
const dragTab = (name: string, onto: Element | null) => {
  Object.assign(document, { elementFromPoint: () => onto });
  pointer('pointerdown', screen.getByRole('tab', { name }), [0, 0]);
  pointer('pointermove', document, [50, 50]);
  pointer('pointerup', document, [50, 50]);
  Reflect.deleteProperty(document, 'elementFromPoint');
};

describe('EnvelopeSection and VelocitySection', () => {
  afterEach(() => {
    (AdsrEnvelope as jest.Mock).mockClear();
    (VelocityCurve as jest.Mock).mockClear();
    (VelocityDot as jest.Mock).mockClear();
  });

  it('has the tabs ENV 1 | ENV 2 | ENV 3 in its header, VELO and NOTE a section of their own, ENV 1 selected', () => {
    setup();
    const tabs = (name: string) =>
      within(screen.getByRole('tablist', { name }))
        .getAllByRole('tab')
        .map((tab) => tab.textContent);
    expect(tabs('Envelopes')).toEqual(['ENV 1', 'ENV 2', 'ENV 3']);
    expect(tabs('Velocity and note')).toEqual(['VELO', 'NOTE']);
    expect(screen.getByRole('tab', { name: 'ENV 1' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'ENV 1' })).toHaveClass('selected');
    // the tab its section shows: VELO first
    expect(screen.getByRole('tab', { name: 'VELO' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'VELO' })).not.toHaveClass('selected');
    expect(screen.getByRole('tab', { name: 'NOTE' })).toHaveAttribute('aria-selected', 'false');
  });

  it('a tab selects the envelope the knobs show and edit', () => {
    const { envelopes, props } = setup();
    const [{ $envelopes }] = envelopes;
    act(() => envelopes[1].setEnvelopeValue('env2', 'decay', 2.5));
    expect(props().decay).toBe(0);

    fireEvent.click(screen.getByRole('tab', { name: 'ENV 2' }));

    expect(screen.getByRole('tab', { name: 'ENV 2' })).toHaveAttribute('aria-selected', 'true');
    expect(props()).toMatchObject({ ...envelopeSeconds($envelopes.value.env2, 120), decay: 2.5 });
    act(() => props().onChange('attack', 1.25));
    expect($envelopes.value.env2.attack).toBe(1.25);
    expect($envelopes.value.env1.attack).toBe(0.005);
  });

  it('in BPM steps its times through the divisions, the chart and the dot draw their seconds at the tempo', () => {
    const { envelopes, props, transport } = setup();
    const [{ $envelopes }] = envelopes;
    expect(props().timeSteps).toBeUndefined();
    // the key right of Release: BPM alone on its plate
    render(props().aside as React.ReactElement);
    const plate = screen.getByRole('group', { name: 'Tempo' });
    expect(plate).toHaveClass('stack');
    expect(
      within(plate)
        .getAllByRole('button')
        .map((key) => key.textContent)
    ).toEqual(['BPM']);
    fireEvent.click(screen.getByRole('button', { name: 'Tempo sync' }));
    expect($envelopes.value.env1.bpm).toBe(true);
    const steps = props().timeSteps;
    expect(steps).toMatchObject({
      steps: ENVELOPE_TIME_DIVISIONS,
      values: ENVELOPE_DIVISIONS.env1,
      defaults: ENVELOPE_DIVISIONS.env1,
    });
    expect(steps?.format(divisionIndex('1/16'))).toBe('1/16');
    act(() => steps?.onChange('release', divisionIndex('1 bar')));
    expect($envelopes.value.env1.divs.release).toBe(divisionIndex('1 bar'));
    // a bar at 120: 2 s; at 60: 4 s
    expect(props().release).toBe(2);
    act(() => transport[1].setBpm(60));
    expect(props().release).toBe(4);
    expect(
      (props().children as React.ReactElement<{ env: ReturnType<typeof envelopeSeconds> }>).props.env.release
    ).toBe(4);
  });

  it('the chart draws the curves of the selected tab, its points change them up to ±10, from the defaults', () => {
    const { envelopes, props } = setup();
    const [{ $envelopes }, { setEnvelopeCurve }] = envelopes;
    act(() => setEnvelopeCurve('env3', 'decay', -4));
    expect(props().curves).toEqual({ attack: 0, decay: 3.49, release: 3.49 });
    expect(props()).toMatchObject({ curveMax: 10, defaultCurves: { attack: 0, decay: 3.49, release: 3.49 } });

    fireEvent.click(screen.getByRole('tab', { name: 'ENV 3' }));
    expect(props().curves).toEqual({ attack: 0, decay: -4, release: 3.49 });
    act(() => props().onCurveChange?.('attack', 2.5));
    expect($envelopes.value.env3.curves).toEqual({ attack: 2.5, decay: -4, release: 3.49 });
    expect($envelopes.value.env1.curves.attack).toBe(0);
    // the dot of the note follows them
    expect(
      (props().children as React.ReactElement<{ env: ReturnType<typeof envelopeSeconds> }>).props.env
    ).toEqual(envelopeSeconds($envelopes.value.env3, 120));
  });

  it('the chart has the dot of the note on the envelope of the selected tab, one of its own per tab', () => {
    const { props } = setup();
    const dot = () => props().children as React.ReactElement;
    expect(dot()).toMatchObject({ type: EnvelopeDot, key: 'env1', props: { id: 'env1' } });
    fireEvent.click(screen.getByRole('tab', { name: 'ENV 3' }));
    expect(dot()).toMatchObject({ type: EnvelopeDot, key: 'env3', props: { id: 'env3' } });
  });

  it('only the selected tab has the grip of a drag', () => {
    setup();
    const grips = () =>
      screen.getAllByRole('tab').map((tab) => within(tab).queryByTestId('env-grip') !== null);
    expect(grips()).toEqual([true, false, false, false, false]);
    fireEvent.click(screen.getByRole('tab', { name: 'ENV 2' }));
    expect(grips()).toEqual([false, true, false, false, false]);
  });

  it('the grip only where it fits right of the label (centered: as much room on each side)', () => {
    // jsdom has no layout: every label 50 px wide, every tab `width`
    let width = 70;
    const sized = sizedElements(0, 0);
    const labels = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(50);
    const tabs = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    try {
      setup();
      const grip = () => within(screen.getByRole('tab', { name: 'ENV 1' })).queryByTestId('env-grip');
      // 10 px either side of the label: the dots of the grip would touch it
      expect(grip()).toBeNull();
      width = 90;
      act(() => sized.resize(0, 0));
      expect(grip()).not.toBeNull();
    } finally {
      sized.restore();
      labels.mockRestore();
      tabs.mockRestore();
    }
  });

  it('VELO selected, the ENV section shows the last envelope: its tab a translucent key, the grip on VELO', () => {
    const { envelopes, props } = setup();
    const tab = (name: string) => screen.getByRole('tab', { name });
    fireEvent.click(tab('ENV 2'));
    fireEvent.click(tab('VELO'));
    expect(envelopes[0].$selected.value).toBe('velo');
    expect(props()).toMatchObject(envelopeSeconds(envelopes[0].$envelopes.value.env2, 120));
    expect(tab('ENV 2')).toHaveAttribute('aria-selected', 'true');
    expect(tab('ENV 2')).toHaveClass('shown');
    expect(tab('ENV 2')).not.toHaveClass('selected');
    expect(tab('VELO')).toHaveClass('selected');
    expect(within(tab('VELO')).queryByTestId('env-grip')).not.toBeNull();
    expect(within(tab('ENV 2')).queryByTestId('env-grip')).toBeNull();

    fireEvent.click(tab('ENV 3'));
    expect(envelopes[0].$selected.value).toBe('env3');
    expect(tab('ENV 3')).toHaveClass('selected');
    expect(tab('ENV 3')).not.toHaveClass('shown');
    expect(tab('VELO')).not.toHaveClass('selected');
  });

  it('the VELO section shows the curve of the velocity and Amp, they edit its knobs, the dot of a note on it', () => {
    const { envelopes, velocityProps } = setup();
    expect(velocityProps()).toMatchObject({ k: 0, amp: 1, curveMax: 10 });
    // a child of the chart on its curve: a note renders it alone
    expect(velocityProps().children).toMatchObject({ props: { k: 0 } });
    act(() => velocityProps().onCurveChange(-2.5));
    act(() => velocityProps().onAmpChange(0.4));
    expect(envelopes[0].$velocity.value).toEqual({ amp: 0.4, k: -2.5 });
    expect(velocityProps()).toMatchObject({ k: -2.5, amp: 0.4 });
  });

  it('the dot of the last note on the curve: none before a note, then at its velocity on the curve of k', () => {
    const { velocityProps } = setup();
    const $fxNote = new BehaviorSubject<FxNote | null>(null);
    const synth = [{ $fxNote }, {}] as unknown as SynthModule;
    // the child of the chart alone: a note renders it, not the chart
    render(<SynthContext.Provider value={synth}>{velocityProps().children}</SynthContext.Provider>);
    expect(VelocityDot).not.toHaveBeenCalled();
    const renders = (VelocityCurve as jest.Mock).mock.calls.length;
    act(() => $fxNote.next({ envelopes: [], start: 1, release: null, velo: 0.6, velocity: 0.6 }));
    expect((VelocityDot as jest.Mock).mock.lastCall?.[0]).toEqual({ k: 0, velocity: 0.6 });
    expect((VelocityCurve as jest.Mock).mock.calls).toHaveLength(renders);
  });

  it('the VELO tab dragged onto a knob assigns the velocity to it', () => {
    const { modulation } = setup();
    dragTab('VELO', screen.getByTestId('knob'));
    expect(modulation[0].$routes.value).toEqual([{ source: 'velo', target: 'osc1.wave', amount: 0.5 }]);
    expect(screen.getByRole('tab', { name: 'VELO' })).toHaveClass('selected');
  });

  it('the NOTE tab shows the curve of NOTE (VELO a translucent key then), VELO shows the velocity again', async () => {
    const { envelopes } = setup();
    const tab = (name: string) => screen.getByRole('tab', { name });
    expect(screen.queryByTestId('note-chart')).toBeNull();
    // (the click a drag of a test before swallows is let go after its task)
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    fireEvent.click(tab('NOTE'));
    expect(envelopes[0].$selected.value).toBe('note');
    expect(envelopes[0].$velocityTab.value).toBe('note');
    expect(screen.getByTestId('note-chart')).toBeInTheDocument();
    expect(tab('NOTE')).toHaveClass('selected');
    expect(tab('NOTE')).toHaveAttribute('aria-selected', 'true');
    expect(tab('VELO')).toHaveAttribute('aria-selected', 'false');
    // another source selected: the section keeps NOTE, a translucent key
    fireEvent.click(tab('ENV 2'));
    expect(screen.getByTestId('note-chart')).toBeInTheDocument();
    expect(tab('NOTE')).toHaveClass('shown');
    fireEvent.click(tab('VELO'));
    expect(screen.queryByTestId('note-chart')).toBeNull();
    expect(envelopes[0].$velocityTab.value).toBe('velo');
  });

  it('the NOTE tab dragged onto a knob assigns NOTE to it and selects it', () => {
    const { envelopes, modulation } = setup();
    dragTab('NOTE', screen.getByTestId('knob'));
    expect(modulation[0].$routes.value).toEqual([{ source: 'note', target: 'osc1.wave', amount: 0.5 }]);
    expect(envelopes[0].$selected.value).toBe('note');
    expect(screen.getByRole('tab', { name: 'NOTE' })).toHaveClass('selected');
  });

  it('the menu of the NOTE tab (a right click): Legato (Portamento Time) switches it, Init Graph the diagonal', async () => {
    const { envelopes } = setup();
    const [{ $note }, { setNotePoints }] = envelopes;
    act(() =>
      setNotePoints([
        [0, 0.2, 0],
        [0.5, 1, 3],
        [1, 0.4, 0],
      ])
    );
    const open = async () => {
      fireEvent.contextMenu(screen.getByRole('tab', { name: 'NOTE' }));
      return within(await screen.findByRole('menu'));
    };
    let menu = await open();
    expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Legato (Portamento Time)',
      'Init Graph',
    ]);
    fireEvent.click(menu.getByText('Legato (Portamento Time)'));
    expect($note.value.legato).toBe(false);
    menu = await open();
    fireEvent.click(menu.getByText('Init Graph'));
    // (the points alone: Legato stays off)
    expect($note.value).toEqual({
      points: [
        [0, 0, 0],
        [1, 1, 0],
      ],
      legato: false,
    });
    // VELO has no menu
    expect(screen.getByRole('tab', { name: 'VELO' }).closest('.ant-dropdown-trigger')).toBeNull();
  });

  describe('the menu of the NOTE tab on a touch screen (a long press)', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(async () => {
      // (the swallowed click of a drag is let go after its task, a menu ends its motion)
      await act(async () => jest.runOnlyPendingTimers());
      jest.useRealTimers();
    });

    const tab = (name: string) => screen.getByRole('tab', { name });
    const label = () => screen.queryByTestId('mod-drag-label');
    // the menu shown, once its motion is over (a menu closed stays in the document, hidden)
    const shownMenu = async () => {
      await act(async () => jest.runOnlyPendingTimers());
      return document.querySelector('.ant-dropdown:not(.ant-dropdown-hidden) [role="menu"]');
    };

    it('a finger held still on it opens the menu; the rest of the press does not close it, an item chosen does', async () => {
      const { envelopes } = setup();
      pointer('pointerdown', tab('NOTE'), [10, 5], 'touch');
      // (within 3 px: still)
      pointer('pointermove', document, [12, 6], 'touch');
      act(() => jest.advanceTimersByTime(LONG_PRESS - 1));
      expect(screen.queryByRole('menu')).toBeNull();
      act(() => jest.advanceTimersByTime(1));
      const menu = within(await screen.findByRole('menu'));
      expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
        'Legato (Portamento Time)',
        'Init Graph',
      ]);
      // (the menu of Android for the same press)
      fireEvent.contextMenu(tab('NOTE'));
      pointer('pointerup', document, [12, 6], 'touch');
      // (what iOS may send as the finger is let go: the mousedown and the click of a tap)
      fireEvent.mouseDown(tab('NOTE'));
      fireEvent.click(tab('NOTE'));
      expect(await shownMenu()).not.toBeNull();
      expect(label()).toBeNull();
      pointer('pointerdown', menu.getByText('Legato (Portamento Time)'), [10, 30], 'touch');
      fireEvent.click(menu.getByText('Legato (Portamento Time)'));
      expect(envelopes[0].$note.value.legato).toBe(false);
      expect(await shownMenu()).toBeNull();
    });

    it('a finger that moves past 3 px opens no menu, past 4 px it drags the tab', async () => {
      setup();
      pointer('pointerdown', tab('NOTE'), [10, 5], 'touch');
      pointer('pointermove', document, [13.5, 5], 'touch');
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      expect(await shownMenu()).toBeNull();
      expect(label()).toBeNull();
      pointer('pointermove', document, [20, 5], 'touch');
      expect(label()).not.toBeNull();
      pointer('pointerup', document, [20, 5], 'touch');
      expect(label()).toBeNull();
      expect(await shownMenu()).toBeNull();
    });

    it('once the menu is open the finger drags the tab no more', async () => {
      const { modulation } = setup();
      Object.assign(document, { elementFromPoint: () => screen.getByTestId('knob') });
      pointer('pointerdown', tab('NOTE'), [10, 5], 'touch');
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      await screen.findByRole('menu');
      pointer('pointermove', document, [60, 60], 'touch');
      expect(label()).toBeNull();
      pointer('pointerup', document, [60, 60], 'touch');
      Reflect.deleteProperty(document, 'elementFromPoint');
      expect(modulation[0].$routes.value).toEqual([]);
      expect(await shownMenu()).not.toBeNull();
    });

    it('a mouse held still opens no menu, nor a finger held on VELO (it has none)', async () => {
      setup();
      pointer('pointerdown', tab('NOTE'), [10, 5]);
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      pointer('pointerup', document, [10, 5]);
      expect(await shownMenu()).toBeNull();
      pointer('pointerdown', tab('VELO'), [10, 5], 'touch');
      act(() => jest.advanceTimersByTime(LONG_PRESS));
      pointer('pointerup', document, [10, 5], 'touch');
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  it('a tab dragged onto a knob assigns its envelope to it at +50%, once, and selects it', () => {
    const { modulation } = setup();
    const [{ $routes }, { setAmount }] = modulation;
    dragTab('ENV 2', screen.getByTestId('knob'));
    expect($routes.value).toEqual([{ source: 'env2', target: 'osc1.wave', amount: 0.5 }]);
    setAmount('env2', 'osc1.wave', 0.2);
    dragTab('ENV 2', screen.getByTestId('knob'));
    dragTab('ENV 3', document.body);
    expect($routes.value).toEqual([{ source: 'env2', target: 'osc1.wave', amount: 0.2 }]);
    // the drop selected it: the knobs show its routes
    expect(screen.getByRole('tab', { name: 'ENV 2' }).getAttribute('aria-selected')).toBe('true');
  });

  it('with 64 routes a dragged tab adds none', () => {
    const { modulation } = setup();
    const [{ $routes }, { addRoute }] = modulation;
    // every envelope on every knob but ENV 3 on Wave of OSC 1, up to 64
    act(() =>
      MOD_SOURCES.flatMap((source) => Object.keys(MOD_TARGETS).map((target) => [source, target] as const))
        .filter(([source, target]) => source !== 'env3' || target !== 'osc1.wave')
        .slice(0, 64)
        .forEach(([source, target]) => addRoute(source, target))
    );
    const routes = $routes.value;
    expect(routes).toHaveLength(64);
    dragTab('ENV 3', screen.getByTestId('knob'));
    expect($routes.value).toBe(routes);
  });

  it('has stages up to 32 s', () => {
    const { props } = setup();
    expect(props().maxTime).toBe(32);
    expect(formatTime(0.0005)).toBe('0.5ms');
    expect(formatTime(0.25)).toBe('250ms');
    expect(formatTime(1.234)).toBe('1.23s');
    expect(formatTime(12.34)).toBe('12.3s');
  });
});
