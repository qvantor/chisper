import React from 'react';
import { merge } from 'rxjs';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { number } from '@chisper/math';
import { theme, useCanvas, useElementSize } from '@chisper/ui-kit';
import { useTableEditor } from '../../modules/table-editor';
import { useDrawOn } from '../../draw/schedule';
import { useAudiofile } from '../modules';

const { colors } = theme;
// px of the screen above the top and under the bottom of the sound
const MARGIN = 8;
const CUT = colors.thirdAccent;

const Root = styled.div`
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

// the samples of the file as columns of pixels, from the lowest to the highest sample of each, around its middle
export const drawSound = (
  context: CanvasRenderingContext2D,
  samples: Float32Array,
  width: number,
  height: number
) => {
  const half = height / 2;
  const scale = half - MARGIN;
  context.fillStyle = colors.primaryDarkMediumContrast;
  context.fillRect(0, Math.round(half), width, 1);
  const n = samples.length;
  if (n === 0) return;
  context.fillStyle = hexToRgba(colors.accent, 0.8);
  for (let x = 0; x < width; x++) {
    const from = Math.floor((x * n) / width);
    const to = Math.max(from + 1, Math.floor(((x + 1) * n) / width));
    let low = samples[from];
    let high = low;
    for (let i = from + 1; i < to && i < n; i++) {
      const v = samples[i];
      if (v < low) low = v;
      else if (v > high) high = v;
    }
    const top = half - Math.min(1, high) * scale;
    const bottom = half - Math.max(-1, low) * scale;
    context.fillRect(x, top, 1, Math.max(1, bottom - top));
  }
};

// where each wave is cut from the file, shaded, the frame shown brighter, a line at its start
export const drawCuts = (
  context: CanvasRenderingContext2D,
  cuts: readonly number[],
  size: number,
  length: number,
  current: number,
  width: number,
  height: number
) => {
  if (length === 0) return;
  const w = Math.max(1, (size / length) * width);
  cuts.forEach((cut, i) => {
    const x = (cut / length) * width;
    const shown = i === current;
    context.fillStyle = hexToRgba(CUT, shown ? 0.28 : 0.1);
    context.fillRect(x, 0, w, height);
    context.fillStyle = hexToRgba(CUT, shown ? 1 : 0.45);
    context.fillRect(Math.round(x), 0, 1, height);
  });
};

// the file cut into waves: its sound drawn once a size, the windows of its cuts over it as the knobs move and as
// another frame is shown
export const SoundScreen = () => {
  const [{ audioBuffer, $wavePickers, $waveSize }] = useAudiofile();
  const [model] = useTableEditor();
  const [ref, [width, height]] = useElementSize<HTMLDivElement>();
  const { canvas: sound, begin: beginSound } = useCanvas(width, height);
  const { canvas: cuts, begin: beginCuts } = useCanvas(width, height);

  React.useEffect(() => {
    const context = beginSound();
    if (context && width && height) drawSound(context, audioBuffer, width, height);
  }, [beginSound, audioBuffer, width, height]);

  const drawWindows = React.useCallback(() => {
    const context = beginCuts();
    if (!context || !width || !height) return;
    const size = number.powerOfTwo($waveSize.value);
    drawCuts(context, $wavePickers.value, size, audioBuffer.length, model.$current.value, width, height);
  }, [beginCuts, $wavePickers, $waveSize, model, audioBuffer, width, height]);
  const $windows = React.useMemo(
    () => merge($wavePickers, $waveSize, model.$current),
    [$wavePickers, $waveSize, model]
  );
  useDrawOn($windows, drawWindows);

  return (
    <Root ref={ref} aria-label='The sound of the file and its cuts' role='img'>
      <canvas {...sound} data-testid='sound' />
      <canvas {...cuts} data-testid='sound-cuts' />
    </Root>
  );
};
