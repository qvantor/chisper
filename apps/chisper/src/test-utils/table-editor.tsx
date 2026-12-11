import React from 'react';
import { act, render } from '@testing-library/react';
import type { TableFrame } from '../app/synth/common/modules/oscillator';
import { OscillatorContext } from '../app/synth/oscillator/hooks';
import { DrawEditor } from '../app/synth/wave-table-editor/draw';
import { useEditorKeys } from '../app/synth/wave-table-editor/hooks/use-editor-keys';
import {
  TableEditorModule,
  TableEditorProvider,
  useTableEditor,
} from '../app/synth/wave-table-editor/modules/table-editor';
import { createOscillator, createSynthCore } from './models';

// a frame of `n` samples of a sine of this harmonic and level
export const sineFrame = (level = 1, harmonic = 1, n = 2048) =>
  Float32Array.from({ length: n }, (_, i) => level * Math.sin((2 * Math.PI * harmonic * i) / n));

// the drawing tab of the editor over an oscillator whose path loaded `frames` (the sends of its table to the engine
// spied, none counted yet); its session as it is now
export const renderDrawEditor = async (
  frames: TableFrame[] = [sineFrame(), sineFrame(0.5), sineFrame(0.25)],
  morph = false,
  // the commits of React under the session (a React.Profiler around it)
  onRender?: React.ProfilerOnRenderCallback
) => {
  const synthCore = createSynthCore();
  const setTable = jest.spyOn(synthCore[0].wavetables, 'setTable');
  const osc = createOscillator(synthCore, 'osc1', { active: true, initialWavePath: ['a.wav'] }, () =>
    Promise.resolve({ frames: frames.map((frame) => Array.from(frame)), morph })
  );
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  setTable.mockClear();
  const session: { current: TableEditorModule | null } = { current: null };
  const Probe = () => {
    session.current = useTableEditor();
    const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
    useEditorKeys(session.current, { shortcutsOpen, setShortcutsOpen });
    return null;
  };
  const view = render(
    <OscillatorContext.Provider value={osc}>
      <TableEditorProvider initial={undefined} oscillator={osc}>
        <Probe />
        <React.Profiler id='editor' onRender={onRender ?? (() => undefined)}>
          <DrawEditor />
        </React.Profiler>
      </TableEditorProvider>
    </OscillatorContext.Provider>
  );
  const table = () => osc[0].$waveTable.value.map(({ value }) => value);
  return {
    ...view,
    osc,
    model: osc[0],
    actions: osc[1],
    setTable,
    table,
    session: () => session.current as TableEditorModule,
  };
};

// what a pointer event is made of: its id (1 unless another finger) and its type (none unless given: a mouse)
type PointerInit = MouseEventInit & { pointerId?: number; pointerType?: string };

// a pointer event of one pointer (jsdom has no PointerEvent: a mouse event with its id and its type)
const pointer = (target: EventTarget, type: string, { pointerId = 1, pointerType, ...init }: PointerInit) =>
  act(() => {
    target.dispatchEvent(
      Object.assign(
        new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }),
        { pointerId },
        pointerType === undefined ? null : { pointerType }
      )
    );
  });

// a press of one pointer on an element, its moves and its release (on the document, as the controls follow it)
export const press = (element: Element, clientX = 0, clientY = 0, init: PointerInit = {}) =>
  pointer(element, 'pointerdown', { buttons: 1, clientX, clientY, ...init });
export const move = (clientX: number, clientY = 0, init: PointerInit = {}) =>
  pointer(document, 'pointermove', { buttons: 1, clientX, clientY, ...init });
export const release = (init: PointerInit = {}) => pointer(document, 'pointerup', { buttons: 0, ...init });
// the press cancelled (a gesture of the system took the finger)
export const cancel = (init: PointerInit = {}) => pointer(document, 'pointercancel', { buttons: 0, ...init });
export const click = (element: Element, init: PointerInit = {}) => {
  press(element, 0, 0, init);
  release(init);
};

// an element laid out at this box (jsdom lays nothing out)
export const layOut = (element: Element, width: number, height: number) =>
  jest.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width,
    height,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  } as DOMRect);

// the elements measured `width` × `height` px while `run` goes (jsdom measures none: a strip, a screen is then of no
// size)
export const laidOut = async (width: number, run: () => Promise<void>, height = 100) => {
  const Observer = globalThis.ResizeObserver;
  class Sized {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe = () =>
      this.callback(
        [{ contentRect: { width, height } }] as unknown as ResizeObserverEntry[],
        this as unknown as ResizeObserver
      );
    unobserve = jest.fn();
    disconnect = jest.fn();
  }
  globalThis.ResizeObserver = Sized as unknown as typeof ResizeObserver;
  try {
    await run();
  } finally {
    globalThis.ResizeObserver = Observer;
  }
};
