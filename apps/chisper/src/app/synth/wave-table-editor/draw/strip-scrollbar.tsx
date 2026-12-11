import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { singlePointerTracker, theme, useCanvas } from '@chisper/ui-kit';
import { PAD, PITCH, THUMB, thumbX } from './schedule';

export const BAR_HEIGHT = 10;
const TRACK = '#1b2733';
const TICK = '#3d5468';

const Root = styled.div`
  position: relative;
  flex: none;
  height: ${BAR_HEIGHT}px;
  touch-action: none;

  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`;

// the width of the strip's content: its frames and the key after them
export const contentWidth = (count: number) => PAD + (count + 1) * PITCH;

// the window of the view on the bar: its left and its width (px of the bar), none while all of it fits
export const windowOf = (scroll: number, view: number, count: number, width: number) => {
  const content = contentWidth(count);
  if (view <= 0 || content <= view) return null;
  return { x: (scroll / content) * width, w: (view / content) * width };
};

interface Props {
  strip: React.RefObject<HTMLDivElement | null>;
  // px: of the bar, and of the view of the strip (as wide)
  width: number;
  count: number;
  selected: readonly number[];
  current: number;
}

// the frames of the table along the strip under it (a tick a frame, those selected green) and the window of the
// view: dragged scrolls the strip, a press beside it takes its middle there first, the wheel scrolls it across. The
// ticks and the window on canvases of their own: a scroll draws the window alone
export const StripScrollbar = ({ strip, width, count, selected, current }: Props) => {
  const { canvas: ticks, begin: beginTicks } = useCanvas(width, BAR_HEIGHT);
  const { canvas: view, begin: beginView } = useCanvas(width, BAR_HEIGHT);
  const root = React.useRef<HTMLDivElement>(null);
  const [trackPointer] = React.useState(singlePointerTracker);
  const content = contentWidth(count);
  const at = React.useCallback((i: number) => ((thumbX(i) + THUMB / 2) / content) * width, [content, width]);

  React.useEffect(() => {
    const context = beginTicks();
    if (!context) return;
    context.fillStyle = TRACK;
    context.fillRect(0, 0, width, BAR_HEIGHT);
    context.fillStyle = TICK;
    for (let i = 0; i < count; i++) context.fillRect(Math.round(at(i)), 3, 1, BAR_HEIGHT - 6);
    context.fillStyle = hexToRgba(theme.colors.accent, 0.55);
    selected.forEach((i) => context.fillRect(Math.round(at(i)) - 1, 2, 3, BAR_HEIGHT - 4));
    context.fillStyle = theme.colors.accent;
    context.fillRect(Math.round(at(current)) - 1, 1, 3, BAR_HEIGHT - 2);
  }, [beginTicks, width, count, selected, current, at]);

  React.useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const draw = () => {
      const context = beginView();
      const frame = windowOf(element.scrollLeft, width, count, width);
      const max = Math.max(1, content - width);
      root.current?.setAttribute('aria-valuenow', String(Math.round((100 * element.scrollLeft) / max)));
      if (!context || !frame) return;
      context.fillStyle = hexToRgba(theme.colors.white, 0.1);
      context.strokeStyle = hexToRgba(theme.colors.white, 0.45);
      context.beginPath();
      context.roundRect(frame.x + 0.5, 0.5, Math.max(6, frame.w) - 1, BAR_HEIGHT - 1, 3);
      context.fill();
      context.stroke();
    };
    draw();
    element.addEventListener('scroll', draw);
    return () => element.removeEventListener('scroll', draw);
  }, [strip, beginView, width, count, content]);

  const scrollTo = (x: number, grab: number) => {
    const element = strip.current;
    if (element) element.scrollLeft = ((x - grab) / width) * content;
  };
  return (
    <Root
      ref={root}
      role='scrollbar'
      aria-label='Frames of the table'
      aria-orientation='horizontal'
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      onPointerDown={(e) => {
        const element = strip.current;
        const frame = element && windowOf(element.scrollLeft, width, count, width);
        if (!frame) return;
        const left = e.currentTarget.getBoundingClientRect().left;
        const x = e.clientX - left;
        // on the window: where it was taken; beside it: its middle there at once
        const grab = x >= frame.x && x <= frame.x + frame.w ? x - frame.x : frame.w / 2;
        if (!trackPointer(e, (move) => scrollTo(move.clientX - left, grab))) return;
        scrollTo(x, grab);
      }}
      onWheel={(e) => {
        if (strip.current) strip.current.scrollLeft += e.deltaY + e.deltaX;
      }}
    >
      <canvas {...ticks} />
      <canvas {...view} />
    </Root>
  );
};
