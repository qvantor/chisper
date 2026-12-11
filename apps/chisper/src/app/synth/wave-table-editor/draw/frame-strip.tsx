import React from 'react';
import { styled } from 'styled-components';
import { MdAdd } from 'react-icons/md';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { theme, useCanvas, useElementSize, useLongPress } from '@chisper/ui-kit';
import { useOscillatorContext } from '../../oscillator/hooks';
import { MAX_FRAMES } from '../../common/wavetable/wavetable-mipmap';
import { stays } from '../table/table-ops';
import { useTableEditor } from '../modules/table-editor';
import { FrameThumb } from './frame-thumb';
import { PAD, PITCH, slotAt, THUMB, thumbX } from './schedule';
import { BAR_HEIGHT, contentWidth, StripScrollbar } from './strip-scrollbar';

const { colors } = theme;
export const STRIP_HEIGHT = 74;
// px a press moves before it drags the frames
const DRAG_START = 5;
// px from an edge of the strip a drag scrolls it, and the fastest it scrolls (px a frame)
const EDGE = 28;
const EDGE_SPEED = 14;
// frames rendered past each side of the view
const SPARE = 4;
// the width of the view before it is measured (jsdom)
const UNMEASURED = 1200;

const Root = styled.div`
  position: relative;
  flex: 1 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
`;

const Scroller = styled.div`
  position: relative;
  flex: none;
  height: ${STRIP_HEIGHT}px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  outline: none;
  -webkit-touch-callout: none;

  &::-webkit-scrollbar {
    display: none;
  }

  &:focus-visible {
    box-shadow: inset 0 0 0 1px ${colors.secondAccent};
  }
`;

const Content = styled.div`
  position: relative;
  height: 100%;
`;

const Add = styled.button`
  position: absolute;
  top: 9px;
  box-sizing: border-box;
  width: ${THUMB}px;
  height: ${THUMB}px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px dashed ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  background: none;
  color: ${colors.primaryDarkHighContrast};
  font-size: 20px;
  cursor: pointer;

  &:hover:not(:disabled) {
    border-color: ${colors.primaryDarkHighContrast};
    color: ${colors.white};
  }

  &:disabled {
    opacity: 0.3;
    cursor: default;
  }
`;

// the line of the gap a drag drops into, over the view
const Overlay = styled.canvas`
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
`;

interface Drag {
  index: number;
  x0: number;
  // dragging (past DRAG_START): the frames and the gap
  block?: number[];
  slot?: number;
  copy: boolean;
  clientX: number;
  // a menu opened under the press (Ctrl+click of a Mac, a finger or a pen held still): its release neither drops nor
  // clicks
  menu?: boolean;
}

interface Props {
  // the frames of a table made of an audio file (its tab): a click shows one, nothing else (no selection, drag, menu
  // nor key of a new frame: the next cut would replace them)
  readOnly?: boolean;
}

// the frames of the table: a click shows one alone, ⇧ the frames from the last one clicked, ⌘/Ctrl one more or one
// less; dragged they move (⌥ copies) into the gap the line shows; a right click, a finger or a pen held still on one
// (iOS sends no contextmenu) or the key of the menu opens their menu. Only those in view are rendered; a frame drawn
// redraws its thumbnail alone
export const FrameStrip = ({ readOnly = false }: Props) => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const table = useBehaviorSubject(osc.$waveTable);
  const { selected } = useBehaviorSubject(model.$selection);
  const current = useBehaviorSubject(model.$current);
  const drop = useBehaviorSubject(model.$drop);
  const [rootRef, [measured]] = useElementSize<HTMLDivElement>();
  const width = measured || UNMEASURED;
  const scroller = React.useRef<HTMLDivElement>(null);
  const count = table.length;
  const [range, setRange] = React.useState<[number, number]>([0, Math.ceil(width / PITCH) + SPARE]);
  // the press of a frame: a drag, a click, or held still by a finger the menu
  const press = useLongPress();
  const drag = React.useRef<Drag | null>(null);
  const autoScroll = React.useRef(0);
  const { canvas: overlay, begin: beginOverlay } = useCanvas(width, STRIP_HEIGHT);

  // the frames in view (and a few past it): a render only as that changes
  const updateRange = React.useCallback(() => {
    const scroll = scroller.current?.scrollLeft ?? 0;
    const first = Math.max(0, Math.floor((scroll - PAD) / PITCH) - SPARE);
    const last = Math.min(count - 1, Math.ceil((scroll + width) / PITCH) + SPARE);
    setRange((was) => (was[0] === first && was[1] === last ? was : [first, last]));
  }, [count, width]);
  React.useEffect(updateRange, [updateRange]);

  // the line of the gap where the frames would go, a copy or not
  const drawDrop = React.useCallback(() => {
    const context = beginOverlay();
    const now = model.$drop.value;
    if (!context || !now || now.still) return;
    const x = thumbX(now.slot) - (PITCH - THUMB) / 2 - (scroller.current?.scrollLeft ?? 0);
    context.fillStyle = colors.accent;
    context.fillRect(x - 1, 5, 2, STRIP_HEIGHT - 10);
    context.fillRect(x - 4, 5, 8, 2);
    context.fillRect(x - 4, STRIP_HEIGHT - 7, 8, 2);
  }, [beginOverlay, model]);
  React.useEffect(drawDrop, [drawDrop, drop]);

  // the frame shown kept in view (the Wave knob turned, ⌘Z, a frame added past the edge); not one chosen by a press on
  // its thumbnail, in view already (a scroll under the pointer would close the menu of a right click)
  const pressedFrame = React.useRef<number | null>(null);
  const choose = (index: number, run: () => void) => {
    const before = model.$current.value;
    run();
    pressedFrame.current = before !== index && model.$current.value === index ? index : null;
  };
  React.useEffect(() => {
    const pressed = pressedFrame.current;
    pressedFrame.current = null;
    const element = scroller.current;
    if (!element || !measured || pressed === current) return;
    const x = thumbX(current);
    if (x < element.scrollLeft || x + THUMB > element.scrollLeft + width)
      element.scrollLeft = x + THUMB / 2 - width / 2;
  }, [current, count, measured, width]);

  // the gap under the pointer while it drags, the line moved only as the gap or the copy changes
  const moveDrag = (clientX: number, copy: boolean) => {
    const now = drag.current;
    const element = scroller.current;
    if (!now?.block || !element) return;
    now.clientX = clientX;
    now.copy = copy;
    const x = clientX - element.getBoundingClientRect().left + element.scrollLeft;
    const slot = slotAt(x, count);
    const was = model.$drop.value;
    if (was && was.slot === slot && was.copy === copy) return;
    now.slot = slot;
    actions.setDrop({ block: now.block, slot, copy, still: !copy && stays(now.block, slot) });
  };

  // near an edge the strip scrolls while the drag holds there, one frame of the page at a time
  const edgeScroll = () => {
    autoScroll.current = 0;
    const now = drag.current;
    const element = scroller.current;
    if (!now?.block || !element) return;
    const box = element.getBoundingClientRect();
    // (a strip of no size, not laid out: none)
    if (box.width < 4 * EDGE) return;
    const into =
      now.clientX - box.left < EDGE ? now.clientX - box.left - EDGE : now.clientX - box.right + EDGE;
    if (now.clientX - box.left >= EDGE && box.right - now.clientX >= EDGE) return;
    element.scrollLeft += Math.max(-EDGE_SPEED, Math.min(EDGE_SPEED, into / 2));
    moveDrag(now.clientX, now.copy);
    drawDrop();
    autoScroll.current = window.requestAnimationFrame(edgeScroll);
  };

  // a press cancelled (a gesture of the system, an alert) drops nothing and clicks nothing, as one lost
  const endDrag = (lost: boolean, e?: PointerEvent) => {
    const now = drag.current;
    drag.current = null;
    actions.holdFrames(false);
    window.cancelAnimationFrame(autoScroll.current);
    autoScroll.current = 0;
    actions.setDrop(null);
    if (!now || lost || now.menu || e?.type === 'pointercancel') return;
    if (now.block && now.slot !== undefined)
      return actions.dropFrames(now.block, now.slot, e?.altKey ?? now.copy);
    // a click: alone, ⇧ a range, ⌘/Ctrl one more or less (a press on frames selected keeps them for a drag, its
    // click shows the frame alone)
    const shift = e?.shiftKey ?? false;
    const toggle = (e?.metaKey || e?.ctrlKey) ?? false;
    choose(now.index, () => actions.clickFrame(now.index, { shift, toggle }));
  };

  const openMenuAt = (index: number) => {
    const thumb = scroller.current?.querySelector(`[data-frame="${index}"]`);
    if (thumb) actions.openMenu(thumb.getBoundingClientRect());
  };
  // the menu on a frame pressed (a right click, a finger held still), the frame chosen if it is out of the selection
  const menuOn = (index: number) => {
    if (drag.current) drag.current.menu = true;
    if (!model.$selection.value.selected.includes(index))
      choose(index, () => actions.select([index], index, index));
    openMenuAt(index);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const thumb = (e.target as Element).closest<HTMLElement>('[data-frame]');
    scroller.current?.focus({ preventScroll: true });
    if (!thumb) return;
    const index = Number(thumb.dataset['frame']);
    if (readOnly) return choose(index, () => actions.select([index], index, index));
    const started = press.track(e, {
      waits: e.pointerType === 'touch' || e.pointerType === 'pen',
      onLongPress: () => menuOn(index),
      onMove: (move) => {
        const now = drag.current;
        if (!now || now.menu) return;
        if (!now.block) {
          if (Math.abs(move.clientX - now.x0) < DRAG_START) return;
          const { selected: chosen } = model.$selection.value;
          now.block = chosen.length > 1 && chosen.includes(now.index) ? chosen.slice() : [now.index];
        }
        moveDrag(move.clientX, move.altKey);
        if (!autoScroll.current) edgeScroll();
      },
      onEnd: (_, lost, end) => endDrag(lost, end),
    });
    if (!started) return;
    drag.current = { index, x0: e.clientX, copy: e.altKey, clientX: e.clientX };
    // (no undo while the frames are held: the drop would take the places of another table)
    actions.holdFrames(true);
    // a press alone on a frame out of the selection chooses it at once (one in it keeps the selection for a drag)
    const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey;
    if (plain && !model.$selection.value.selected.includes(index))
      choose(index, () => actions.select([index], index, index));
  };

  // ⌥ pressed or let go while a drag holds still: a copy or a move
  React.useEffect(() => {
    const alt = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && drag.current?.block) moveDrag(drag.current.clientX, e.type === 'keydown');
    };
    window.addEventListener('keydown', alt);
    window.addEventListener('keyup', alt);
    return () => {
      window.removeEventListener('keydown', alt);
      window.removeEventListener('keyup', alt);
    };
  });

  const moved = drop && !drop.still ? new Set(drop.copy ? [] : drop.block) : null;
  const thumbs: React.ReactNode[] = [];
  for (let i = range[0]; i <= Math.min(range[1], count - 1); i++)
    thumbs.push(
      <FrameThumb
        key={i}
        index={i}
        $frame={table[i]}
        current={i === current}
        selected={selected.includes(i)}
        moved={moved?.has(i) ?? false}
        readOnly={readOnly}
      />
    );
  const block = selected.length > 1 ? selected : [current];
  const full = count + block.length > MAX_FRAMES;
  return (
    <Root ref={rootRef} className={readOnly ? 'read' : undefined}>
      <Scroller
        ref={scroller}
        tabIndex={0}
        data-frame-strip={readOnly ? 'read' : ''}
        aria-label='Frames of the table'
        onScroll={() => {
          updateRange();
          if (drag.current?.block) drawDrop();
        }}
        onWheel={(e) => {
          if (scroller.current && e.deltaY !== 0 && e.deltaX === 0) scroller.current.scrollLeft += e.deltaY;
        }}
        onPointerDown={onPointerDown}
        onContextMenu={(e) => {
          const thumb = (e.target as Element).closest<HTMLElement>('[data-frame]');
          if (!thumb || readOnly) return;
          e.preventDefault();
          // (none again on a press the menu opened from: Android sends contextmenu as a finger is held still)
          if (press.take()) menuOn(Number(thumb.dataset['frame']));
        }}
        onKeyDown={(e) => {
          if (!readOnly && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
            e.preventDefault();
            openMenuAt(current);
          }
        }}
      >
        <Content style={{ width: contentWidth(count) }}>
          {thumbs}
          {!readOnly && (
            <Add
              type='button'
              tabIndex={-1}
              style={{ left: thumbX(count) }}
              disabled={full}
              aria-label={
                block.length > 1
                  ? `Copy the ${block.length} selected frames after them`
                  : 'Add a frame: a copy of this one, after it'
              }
              title={full ? `A table holds ${MAX_FRAMES} frames at most` : undefined}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={actions.addCopies}
            >
              <MdAdd />
            </Add>
          )}
        </Content>
      </Scroller>
      <Overlay {...overlay} style={{ width, height: STRIP_HEIGHT }} />
      <StripScrollbar strip={scroller} width={width} count={count} selected={selected} current={current} />
    </Root>
  );
};

// the row of the strip: its frames and its bar
export const STRIP_ROW = STRIP_HEIGHT + BAR_HEIGHT;
