import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { theme, useCanvas, useElementSize } from '@chisper/ui-kit';
import { STRIP_LINE } from '../../../../common/components';
import { useOscillatorContext } from '../../../oscillator/hooks';
import { useTableEditor } from '../../modules/table-editor';
import { ScreenText } from '../../draw/parts';
import { useDrawOn } from '../../draw/schedule';
import { drawGrid, drawWave } from '../../draw/wave-screen';

const { colors } = theme;
// the grid of the Draw tab as it opens (Grid X 4, Grid Y 3)
const COLUMNS = 16;
const ROWS = 8;

const Wave = styled.div`
  position: relative;
  flex: 1 1;
  min-height: 0;

  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`;

// under the wave, as the line under the wave of the Draw tab
const Status = styled.div`
  flex: none;
  height: 28px;
  border-top: ${STRIP_LINE};
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 10px;
`;

// the frame shown, as the Draw tab draws it (no tool: the next cut replaces it), and where it is
export const FramePreview = () => {
  const [osc] = useOscillatorContext();
  const [model] = useTableEditor();
  const table = useBehaviorSubject(osc.$waveTable);
  const current = useBehaviorSubject(model.$current);
  const [ref, [width, height]] = useElementSize<HTMLDivElement>();
  const { canvas, begin } = useCanvas(width, height);
  const $frame = table[Math.min(current, table.length - 1)];
  const draw = React.useCallback(() => {
    const context = begin();
    if (!context || !width || !height || !$frame) return;
    const geometry = { width, height };
    drawGrid(context, COLUMNS, ROWS, geometry, 0.6);
    context.fillStyle = colors.primaryDarkMediumContrast;
    context.fillRect(0, Math.round(height / 2), width, 1);
    drawWave(context, $frame.value, geometry);
  }, [begin, $frame, width, height]);
  useDrawOn($frame ?? osc.$waveTable, draw);
  const samples = $frame?.value.length ?? 0;
  return (
    <>
      <Wave ref={ref} role='img' aria-label='The frame shown'>
        <canvas {...canvas} data-testid='frame-preview' />
      </Wave>
      <Status>
        <ScreenText>
          Frame {current + 1} of {table.length}
        </ScreenText>
        <ScreenText>{samples} samples</ScreenText>
      </Status>
    </>
  );
};
