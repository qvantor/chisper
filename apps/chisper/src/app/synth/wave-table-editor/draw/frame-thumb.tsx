import React from 'react';
import { styled } from 'styled-components';
import type { BehaviorSubject } from 'rxjs';
import hexToRgba from 'hex-to-rgba';
import { theme, useCanvas } from '@chisper/ui-kit';
import type { TableFrame } from '../../common/modules/oscillator';
import { THUMB, thumbX, useDrawOn } from './schedule';

const { colors } = theme;
// inside its border
const SIZE = THUMB - 2;
// a frame selected: the accent dimmed on its edge, faint over the screen
const SELECTED_LINE = hexToRgba(colors.accent, 0.55);
const SELECTED_FILL = hexToRgba(colors.accent, 0.1);

const Button = styled.button`
  position: absolute;
  top: 9px;
  box-sizing: border-box;
  width: ${THUMB}px;
  height: ${THUMB}px;
  padding: 0;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  background: ${colors.primaryDark};
  cursor: grab;
  transition: border-color 120ms;

  &:hover {
    border-color: ${colors.primaryDarkHighContrast};
  }

  .read &,
  .read &:hover {
    cursor: pointer;
  }
  touch-action: none;

  &.selected,
  &.selected:hover {
    border-color: ${SELECTED_LINE};
    background: ${SELECTED_FILL};
  }

  &.current,
  &.current:hover {
    border-color: ${colors.accent};
    box-shadow: 0 0 6px ${hexToRgba(colors.accent, 0.35)};
  }

  &.moved {
    opacity: 0.35;
  }

  &:focus {
    outline: none;
  }

  canvas {
    display: block;
    width: ${SIZE}px;
    height: ${SIZE}px;
  }
`;

// the line of a frame: the lowest and the highest sample of each column, as the wave is drawn
export const drawThumb = (context: CanvasRenderingContext2D, frame: TableFrame, color: string) => {
  const n = frame.length;
  const half = SIZE / 2;
  const scale = half - 3;
  context.fillStyle = colors.primaryDarkMediumContrast;
  context.fillRect(0, half, SIZE, 0.5);
  context.strokeStyle = color;
  context.lineWidth = 1;
  context.beginPath();
  let last = 0;
  for (let c = 0; c < SIZE; c++) {
    const from = Math.floor((c * n) / SIZE);
    const to = Math.max(from + 1, Math.floor(((c + 1) * n) / SIZE));
    let low = frame[from];
    let high = low;
    for (let i = from + 1; i < to; i++) {
      const v = frame[i];
      if (v < low) low = v;
      else if (v > high) high = v;
    }
    // joined to the column before: no gap where the wave jumps
    if (c > 0) {
      if (low > last) low = last;
      if (high < last) high = last;
    }
    last = frame[to - 1];
    context.moveTo(c + 0.5, half - high * scale - 0.5);
    context.lineTo(c + 0.5, half - low * scale + 0.5);
  }
  context.stroke();
};

interface Props {
  index: number;
  $frame: BehaviorSubject<TableFrame>;
  current: boolean;
  selected: boolean;
  moved: boolean;
  // of a strip that only shows the frames (a table of an audio file)
  readOnly?: boolean;
}

// a frame of the strip: its canvas drawn as its frame changes (in place during a stroke), not as the strip renders
export const FrameThumb = React.memo(({ index, $frame, current, selected, moved, readOnly }: Props) => {
  const { canvas, begin } = useCanvas(SIZE, SIZE);
  const lit = current || selected;
  const draw = React.useCallback(() => {
    const context = begin();
    if (context) drawThumb(context, $frame.value, lit ? colors.accent : colors.primaryDarkHighContrast);
  }, [$frame, begin, lit]);
  useDrawOn($frame, draw);
  const n = index + 1;
  return (
    <Button
      type='button'
      tabIndex={-1}
      data-frame={index}
      className={[current && 'current', selected && 'selected', moved && 'moved'].filter(Boolean).join(' ')}
      style={{ left: thumbX(index) }}
      aria-pressed={selected}
      aria-current={current || undefined}
      aria-label={
        readOnly
          ? `Frame ${n}: show it`
          : `Frame ${n}: ⇧ click selects a range, ⌘ click adds a frame, drag to move, ⌥ drag to copy, right click for more`
      }
      title={readOnly ? `Frame ${n}` : `Frame ${n} · drag to move, ⌥ copies · ⇧ ⌘ select`}
    >
      <canvas {...canvas} />
    </Button>
  );
});
FrameThumb.displayName = 'FrameThumb';
