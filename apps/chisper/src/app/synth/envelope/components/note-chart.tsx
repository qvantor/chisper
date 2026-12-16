import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import { number } from '@chisper/math';
import {
  CurvePoint,
  Line,
  LineChart,
  NOTE_DOT_COLOR,
  NOTE_DOT_RADIUS,
  onFrame,
  POINT_HIT_RADIUS,
  POINT_RADIUS,
  theme,
  useLineChartContext,
  useLiveCanvas,
  useLongPress,
  XAxis,
  YAxis,
} from '@chisper/ui-kit';
import { NOTE_CURVE_MAX, NotePoint } from '@chisper/preset-schema';
import { SynthContext } from '../../common/modules/synth';
import { useSounding } from '../../modulation/use-sounding';
import { SynthCoreContext } from '../../common/modules/synth-core';
import { noteCurveLevel } from '../../common/envelope/note-curve';
import { insertPoint, movePoint, noteLine, removePoint, setCurve } from '../note-edit';

// the keys (x of NOTE)
const DOMAIN_X: [number, number] = [0, 1];
// levels up
const DOMAIN_Y: [number, number] = [1, 0];
// a point of the editor in on every side (its radius in whole px): the points at the ends whole
const INSET = Math.ceil(POINT_RADIUS);
const PADDING: [number, number] = [INSET, INSET];
// px of a segment at least that has a point of its curve: narrower ones crowd it
const HANDLE_MIN_WIDTH = 12;

const Root = styled.div`
  height: 100%;
  display: flex;
  flex-direction: column;
`;

const Chart = styled(LineChart)`
  flex: 1 1;
  border-radius: 3px;
`;

// the plot: a double click adds a point there
const Area = styled.rect`
  fill: transparent;
  touch-action: none;
`;

// a point is filled (the point of a curve is hollow), white while held or hovered
const Dot = styled.g`
  cursor: move;
  touch-action: none;
  outline: none;
  -webkit-touch-callout: none;
  user-select: none;

  .dot {
    fill: ${theme.colors.accent};
    transition: fill 150ms;
  }

  &:hover .dot,
  &.active .dot {
    fill: ${theme.colors.white};
  }
`;

// the dots of the voices that sound, each at its NOTE on the curve (x as its key glides there with the pitch): on a
// canvas over the chart, painted again every frame they moved, without a render; cleared once none sounds (and
// without the synth: a spec of the section)
const VoiceDots = ({ points }: { points: readonly NotePoint[] }) => {
  const { scaleX, scaleY } = useLineChartContext();
  const [canvas, begin] = useLiveCanvas('note-dots');
  const synth = React.useContext(SynthContext);
  const core = React.useContext(SynthCoreContext);
  const sounds = useSounding();
  React.useEffect(() => {
    if (!sounds || !synth || !core) return;
    const [{ audioCtx }] = core;
    const { voicing } = synth[0];
    let drawn = '';
    const draw = () => {
      // to 0.1 px: the dots are painted again only when one moved that much
      const dots = voicing
        .noteXs(audioCtx.currentTime)
        .map((x) => [number.round(scaleX(x), 10), number.round(scaleY(noteCurveLevel(points, x)), 10)]);
      const key = dots.join(';');
      if (key === drawn) return;
      drawn = key;
      const context = begin();
      if (!context) return;
      context.fillStyle = NOTE_DOT_COLOR;
      dots.forEach(([x, y]) => {
        context.beginPath();
        context.arc(x, y, NOTE_DOT_RADIUS, 0, 2 * Math.PI);
        context.fill();
      });
    };
    draw();
    const stop = onFrame(draw);
    return () => {
      stop();
      begin();
    };
  }, [points, sounds, synth, core, scaleX, scaleY, begin]);
  return canvas;
};

interface Props {
  points: readonly NotePoint[];
  onChange: (points: NotePoint[]) => void;
}

// the points of the curve: each dragged (the first and the last up and down only, the others within their
// neighbours: onto one a step), a right click (Ctrl+click, a long press of Android), a long press on a touch screen
// (useLongPress: a finger moves it only once past a few px) or a double click takes one out (not the ends): the press
// moves it no more (an end moves at once and is held on); between two the point of the curve of their segment
// (Alt/Option: every segment by as much); a double click on the plot adds a point there
const NotePoints = ({ points, onChange }: Props) => {
  const { scaleX, scaleY } = useLineChartContext();
  // the press of a point while it is held: taken once it took the point out
  const { track, take } = useLongPress();
  const [active, setActive] = React.useState<number | null>(null);
  const emit = (next: NotePoint[] | null) => {
    if (next) onChange(next);
  };

  const startDrag = (e: React.PointerEvent, i: number) => {
    const [x0, y0] = points[i];
    const [startX, startY] = [e.clientX, e.clientY];
    const base = points;
    let last: readonly NotePoint[] = base;
    const tracked = track(e, {
      waits: (e.pointerType === 'touch' || e.pointerType === 'pen') && removePoint(base, i) !== null,
      onLongPress: () => emit(removePoint(base, i)),
      onMove: (move) => {
        const next = movePoint(
          last,
          i,
          scaleX.invert(scaleX(x0) + move.clientX - startX),
          scaleY.invert(scaleY(y0) + move.clientY - startY)
        );
        if (!next) return;
        last = next;
        onChange(next);
      },
      onEnd: () => setActive(null),
    });
    if (tracked) setActive(i);
  };

  const onRightClick = (e: React.MouseEvent, i: number) => {
    // (no menu of the page or of MIDI Learn)
    e.preventDefault();
    // (the press it comes with, Ctrl+click or a long press of Android, moves the point no more, but of an end; a long
    // press took it out: the menu of Android after it takes nothing out again)
    const next = removePoint(points, i);
    if (next && take()) emit(next);
  };

  const onAreaDoubleClick = (e: React.MouseEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const next = insertPoint(points, scaleX.invert(e.clientX - box.left), scaleY.invert(e.clientY - box.top));
    if (next) onChange(next.points);
  };

  return (
    <>
      <Area
        data-testid='note-area'
        width={scaleX.range()[1]}
        height={scaleY.range()[1]}
        onDoubleClick={onAreaDoubleClick}
      />
      {points.slice(0, -1).map(([x0, y0, k], j) => {
        const [x1, y1] = points[j + 1];
        if (y0 === y1 || scaleX(x1) - scaleX(x0) < HANDLE_MIN_WIDTH) return null;
        return (
          <CurvePoint
            key={j}
            label={`Segment ${j + 1} curve`}
            from={[x0, y0]}
            to={[x1, y1]}
            k={k}
            max={NOTE_CURVE_MAX}
            fallback={0}
            onChange={(next, alt) => emit(setCurve(points, j, next, alt))}
          />
        );
      })}
      {points.map(([x, y], i) => (
        <Dot
          key={i}
          className={cls({ active: active === i })}
          transform={`translate(${scaleX(x)}, ${scaleY(y)})`}
          role='button'
          aria-label={`Point ${i + 1}`}
          onPointerDown={(e) => startDrag(e, i)}
          onDoubleClick={() => emit(removePoint(points, i))}
          onContextMenu={(e) => onRightClick(e, i)}
        >
          <circle r={POINT_HIT_RADIUS} fill='transparent' />
          <circle className='dot' r={POINT_RADIUS} />
        </Dot>
      ))}
    </>
  );
};

// NOTE: its level over the keys (x: the MIDI note / 128), the curve of its points filled as the curve of the
// velocity, the dots of the voices that sound on it
export const NoteChart = ({ points, onChange }: Props) => {
  const line = React.useMemo(() => noteLine(points), [points]);
  // closed along the bottom: the fill under the curve (no stroke there)
  const area = React.useMemo((): [number, number][] => [...line, [1, 0], [0, 0]], [line]);
  return (
    <Root>
      <Chart
        domainX={DOMAIN_X}
        domainY={DOMAIN_Y}
        padding={PADDING}
        overlay={<VoiceDots points={points} />}
        data-testid='note-chart'
      >
        <YAxis ticks={2} />
        <XAxis ticks={4} />
        <Line data={area} style={{ stroke: 'none', fill: theme.colors.accent, fillOpacity: 0.1 }} />
        <Line data={line} style={{ strokeWidth: 1 }} />
        <NotePoints points={points} onChange={onChange} />
      </Chart>
    </Root>
  );
};
