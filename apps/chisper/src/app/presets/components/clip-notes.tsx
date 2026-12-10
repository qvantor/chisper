import React from 'react';
import { styled } from 'styled-components';
import { CLIP_BAR, Clip } from '@chisper/preset-schema';
import { onFrame, theme, useCanvas, useElementSize } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { useTrack } from '../../synth/track/modules/track';
import { drawPreview } from '../../synth/track/roll-draw';
import { usePlayhead } from '../../synth/track/components/use-playhead';

// the bars of a clip (a part of one counts)
export const barsOf = (length: number) => Math.max(1, Math.ceil(length / CLIP_BAR));

// the bar of the loop the output plays (from 1) while `on` (the clip of the preset heard) and the track plays, set as
// it changes (a bar, not a frame: no render a frame); null else
export const usePlayingBar = (on: boolean) => {
  const [{ $playing, positionAt }] = useTrack();
  const playing = useBehaviorSubject($playing) && on;
  const [bar, setBar] = React.useState(1);
  React.useEffect(() => {
    if (!playing) {
      setBar(1);
      return undefined;
    }
    return onFrame(() => {
      const position = positionAt();
      setBar(position === null ? 1 : Math.floor(position / CLIP_BAR) + 1);
    });
  }, [playing, positionAt]);
  return playing ? bar : null;
};

const Chart = styled.div`
  position: relative;
  min-width: 0;
  min-height: 0;

  & > canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`;

// the line where the output plays over the notes (a canvas drawn every frame it moved)
const Playhead = ({ width, height, length }: { width: number; height: number; length: number }) => {
  const xOf = React.useCallback((tick: number) => (tick / length) * width, [length, width]);
  return <canvas {...usePlayhead(width, height, xOf)} />;
};

interface NotesProps {
  // its notes (null: none, or not known yet: the bars of a loop of one)
  clip: Clip | null | undefined;
  // its notes play (the clip of the preset heard): where the output plays over them
  playing: boolean;
  className?: string;
}

// the notes of the clip of a preset over its bars, as the preview of the clip of the track draws them
export const ClipNotes = ({ clip, playing, className }: NotesProps) => {
  const [ref, [width, height]] = useElementSize<HTMLDivElement>();
  const { canvas, begin } = useCanvas(width, height);
  const length = clip?.length ?? CLIP_BAR;
  const notes = clip?.notes;
  React.useEffect(() => {
    const context = begin();
    if (context) drawPreview(context, width, height, notes ?? [], length);
  }, [begin, notes, length, width, height]);
  return (
    <Chart ref={ref} className={className}>
      <canvas {...canvas} data-testid='preset-clip' />
      {playing && <Playhead width={width} height={height} length={length} />}
    </Chart>
  );
};

const Bar = styled.div`
  position: relative;
  height: 2px;

  & > canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
`;

// how far the output is in the loop of the clip heard (`on`): a line of the green of Play over the player, drawn every
// frame it grew by a pixel
export const ClipProgress = ({ length, on }: { length: number; on: boolean }) => {
  const [{ $playing, positionAt }] = useTrack();
  const playing = useBehaviorSubject($playing) && on;
  const [ref, [width, height]] = useElementSize<HTMLDivElement>();
  const { canvas, begin } = useCanvas(width, height);
  React.useEffect(() => {
    begin();
    if (!playing) return undefined;
    let last = NaN;
    return onFrame(() => {
      const position = positionAt();
      const x = position === null ? 0 : Math.round((position / length) * width);
      if (x === last) return;
      last = x;
      const context = begin();
      if (!context) return;
      context.fillStyle = theme.colors.accent;
      context.fillRect(0, 0, x, height);
    });
  }, [playing, begin, positionAt, length, width, height]);
  return (
    <Bar ref={ref} aria-hidden>
      <canvas {...canvas} />
    </Bar>
  );
};
