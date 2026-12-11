import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { theme, useCanvas } from '@chisper/ui-kit';
import { STRIP_LINE } from '../../../common/components';
import { useOscillatorContext } from '../../oscillator/hooks';
import type { TableFrame } from '../../common/modules/oscillator';
import { CLIP_PEAK, dcOf, peakOf } from '../table/frame';
import { dropPlace } from '../table/table-ops';
import { StripDrop, useTableEditor } from '../modules/table-editor';
import { ScreenText } from './parts';
import { useDrawOn } from './schedule';

const FONT = '12px Roboto, sans-serif';
const CLIPS = '#ff8a7a';
const LEVELS_WIDTH = 330;
const POINTER_WIDTH = 120;

const signed = (value: number, digits: number) =>
  `${value > 0.5 * 10 ** -digits ? '+' : value < -0.5 * 10 ** -digits ? '−' : ''}${Math.abs(value).toFixed(digits)}`;

// the levels of a frame: its peak (over 0 dB: clips) and its DC
export const levelsText = (frame: TableFrame) => {
  const peak = peakOf(frame);
  const db = 20 * Math.log10(peak);
  return {
    samples: `${frame.length} samples`,
    peak: `Peak ${Number.isFinite(db) ? signed(db, 1) : '−∞'} dB`,
    clips: peak > CLIP_PEAK,
    dc: `DC ${signed(dcOf(frame), 3)}`,
  };
};

export const pointerText = ([x, y]: [number, number]) => `x ${Math.round(x * 100)}%   y ${signed(y, 2)}`;

export const STATUS_HEIGHT = 28;

// under the wave, a line between them as between the strip of the roll and its notes
const Root = styled.div`
  flex: none;
  height: ${STATUS_HEIGHT}px;
  border-top: ${STRIP_LINE};
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 10px;
  min-width: 0;
`;

const Message = styled(ScreenText)`
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
`;

// what a drag of frames would do
export const dropText = ({ block, slot, copy, still }: StripDrop) => {
  const what = block.length > 1 ? `${block.length} frames` : `frame ${block[0] + 1}`;
  if (still) return `Drag ${what} between two others · ⌥ copies`;
  const place = dropPlace(block, slot, copy) + 1;
  return `${copy ? 'Copy' : 'Move'} ${what} to place ${place}${copy ? '' : ' · ⌥ copies'}`;
};

// the levels of the frame shown, drawn as it changes (a stroke: at the next frame), no render
const FrameLevels = () => {
  const [osc] = useOscillatorContext();
  const [model] = useTableEditor();
  const table = useBehaviorSubject(osc.$waveTable);
  const current = useBehaviorSubject(model.$current);
  const { canvas, begin } = useCanvas(LEVELS_WIDTH, STATUS_HEIGHT);
  const $frame = table[Math.min(current, table.length - 1)];
  const draw = React.useCallback(() => {
    const context = begin();
    if (!context) return;
    const text = levelsText($frame.value);
    context.font = FONT;
    context.textBaseline = 'middle';
    const y = STATUS_HEIGHT / 2;
    let x = 0;
    const put = (words: string, color: string) => {
      context.fillStyle = color;
      context.fillText(words, x, y);
      x += context.measureText(words).width + 14;
    };
    put(text.samples, theme.colors.primaryDarkHighContrast);
    put(
      text.clips ? `${text.peak} · clips: Normalize` : text.peak,
      text.clips ? CLIPS : theme.colors.primaryDarkHighContrast
    );
    put(text.dc, theme.colors.primaryDarkHighContrast);
  }, [$frame, begin]);
  useDrawOn($frame, draw);
  return (
    <canvas {...canvas} aria-hidden style={{ width: LEVELS_WIDTH, height: STATUS_HEIGHT, flex: 'none' }} />
  );
};

// where the pointer is over the wave, drawn as it moves
const PointerReadout = () => {
  const [model] = useTableEditor();
  const { canvas, begin } = useCanvas(POINTER_WIDTH, STATUS_HEIGHT);
  const draw = React.useCallback(() => {
    const context = begin();
    const point = model.$pointer.value;
    if (!context || !point) return;
    context.font = FONT;
    context.textBaseline = 'middle';
    context.textAlign = 'right';
    context.fillStyle = theme.colors.primaryDarkHighContrast;
    context.fillText(pointerText(point), POINTER_WIDTH, STATUS_HEIGHT / 2);
  }, [model, begin]);
  useDrawOn(model.$pointer, draw);
  return (
    <canvas {...canvas} aria-hidden style={{ width: POINTER_WIDTH, height: STATUS_HEIGHT, flex: 'none' }} />
  );
};

// under the wave: the frame shown, those selected, Morph; on the right what a drag would do or what the last edit did
export const StatusLine = () => {
  const [osc] = useOscillatorContext();
  const [model] = useTableEditor();
  const count = useBehaviorSubject(osc.$waveTable).length;
  const morph = useBehaviorSubject(osc.$morph);
  const current = useBehaviorSubject(model.$current);
  const { selected } = useBehaviorSubject(model.$selection);
  const drop = useBehaviorSubject(model.$drop);
  const message = useBehaviorSubject(model.$message);
  const frame =
    `Frame ${current + 1} of ${count}` +
    (selected.length > 1 ? ` · ${selected.length} selected` : '') +
    (morph && count > 1 ? ' · Morph: plays 256' : '');
  return (
    <Root>
      <ScreenText>{frame}</ScreenText>
      <FrameLevels />
      <Message role='status'>{drop ? dropText(drop) : message}</Message>
      {!drop && !message && <PointerReadout />}
    </Root>
  );
};
