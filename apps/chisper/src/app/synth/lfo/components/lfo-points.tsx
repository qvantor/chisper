import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import {
  CurvePoint,
  POINT_HIT_RADIUS,
  POINT_RADIUS,
  theme,
  useLineChartContext,
  useLongPress,
} from '@chisper/ui-kit';
import { ENVELOPE_CURVE_MAX, LFO_POINTS_MAX, LfoPoint } from '@chisper/preset-schema';
import { segmentEnd } from '../../common/lfo/lfo-curve';
import {
  draggedLoop,
  insertPoint,
  loopAfterInsert,
  loopAfterRemove,
  movePoint,
  nearestSpot,
  removePoint,
  setCurve,
  toggleLoop,
} from '../lfo-edit';

// px from the line a press adds a point within (the spot shown while the pointer is there)
const ADD_RADIUS = 6;
// px of a segment at least that has a point of its curve: narrower ones crowd it
const HANDLE_MIN_WIDTH = 12;

// the plot: a press near the line adds a point there
const Area = styled.rect`
  fill: transparent;
  touch-action: none;

  &.near {
    cursor: copy;
  }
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

  .ring {
    fill: none;
    stroke: ${theme.colors.accent};
    stroke-width: 1;
  }
`;

// where a press adds a point: a translucent one
const Ghost = styled.circle`
  fill: ${theme.colors.accent};
  fill-opacity: 0.5;
  pointer-events: none;
`;

interface Props {
  points: readonly LfoPoint[];
  // the loopback point of env (an index of the points), edited in env alone
  loop?: number;
  env?: boolean;
  // the line of the points: [share of the cycle, level] from 0 to 1
  line: readonly (readonly [number, number])[];
  // the points and the loopback point as they are after an edit
  onChange: (points: LfoPoint[], loop: number | undefined) => void;
}

// the points of the shape of an LFO on its chart: each dragged within its neighbours (onto one: a step; the first
// stays at the start of the cycle), a right click (Ctrl+click, a long press of Android) or a long press on a touch
// screen (useLongPress: a finger moves it only once past a few px) takes it out (two stay, the first too): the press
// moves it no more (one that stays moves at once and is held on); between two the point of the curve of their segment, as the envelopes have it (the last segment
// to the start of the cycle too); a press within ADD_RADIUS of the line adds a point there (shown before,
// translucent) and drags it on. A double click takes a point out too, but in env, where it makes it the loopback
// point (a ring around it), or none again. Points added or taken out before it keep it on its point; dragged to the
// end of the cycle it loops nothing, none (back within the drag: again). No keys: a point is a place, not a value
export const LfoPoints = ({ points, loop, env = false, line, onChange }: Props) => {
  const { scaleX, scaleY } = useLineChartContext();
  // the press of a point while it is held: taken once it took the point out
  const { track, take } = useLongPress();
  const [active, setActive] = React.useState<number | null>(null);
  const [ghost, setGhost] = React.useState<[number, number] | null>(null);
  const pixels = React.useMemo(
    () => line.map(([x, y]): [number, number] => [scaleX(x), scaleY(y)]),
    [line, scaleX, scaleY]
  );

  // (a loopback point taken out with its point is none: undefined, no default)
  const emit = (next: LfoPoint[] | null, nextLoop: number | undefined) => {
    if (next) onChange(next, nextLoop);
  };

  // point i of `base` taken out (`baseLoop` its loopback point, kept on its point)
  const remove = (base: readonly LfoPoint[], baseLoop: number | undefined, i: number) =>
    emit(removePoint(base, i), loopAfterRemove(baseLoop, i));

  // point i as the loopback point, or none again
  const setLoop = (i: number) => {
    const next = toggleLoop(points, loop, i);
    if (next) onChange([...points], next.loop);
  };

  // point i of `base` (its loopback point `baseLoop`) follows the pointer from where it was pressed; `waits`: a
  // finger on a point that can go, held still it takes the point out instead
  const startDrag = (
    e: React.PointerEvent,
    base: readonly LfoPoint[],
    i: number,
    baseLoop: number | undefined,
    waits = false
  ) => {
    const [x0, y0] = base[i];
    const [startX, startY] = [e.clientX, e.clientY];
    let last = base;
    const tracked = track(e, {
      waits,
      onLongPress: () => remove(base, baseLoop, i),
      onMove: (move) => {
        const next = movePoint(
          last,
          i,
          scaleX.invert(scaleX(x0) + move.clientX - startX),
          scaleY.invert(scaleY(y0) + move.clientY - startY)
        );
        if (!next) return;
        last = next;
        onChange(next, draggedLoop(next, baseLoop));
      },
      onEnd: () => setActive(null),
    });
    if (!tracked) return;
    setActive(i);
    setGhost(null);
  };

  // the spot of the line a press at the pointer adds a point at: none while a point is dragged, near one or at
  // LFO_POINTS_MAX
  const spotAt = (e: React.PointerEvent<SVGRectElement>) => {
    if (active !== null || points.length >= LFO_POINTS_MAX) return null;
    const box = e.currentTarget.getBoundingClientRect();
    const spot = nearestSpot(pixels, e.clientX - box.left, e.clientY - box.top, ADD_RADIUS);
    if (!spot) return null;
    // none within the hit area of a point: it takes the press anyway
    const near = points.some(
      ([x, y]) => Math.hypot(scaleX(x) - spot[0], scaleY(y) - spot[1]) < POINT_HIT_RADIUS
    );
    return near ? null : spot;
  };

  const onAreaMove = (e: React.PointerEvent<SVGRectElement>) => {
    const spot = spotAt(e);
    if (spot?.[0] !== ghost?.[0] || spot?.[1] !== ghost?.[1]) setGhost(spot);
  };

  const onAreaDown = (e: React.PointerEvent<SVGRectElement>) => {
    if (e.button !== 0) return;
    // the spot at the press itself: a touch hovers nothing
    const spot = spotAt(e);
    if (!spot) return;
    const next = insertPoint(points, scaleX.invert(spot[0]));
    if (!next) return;
    const nextLoop = loopAfterInsert(loop, next.index);
    onChange(next.points, nextLoop);
    startDrag(e, next.points, next.index, nextLoop);
  };

  const onRightClick = (e: React.MouseEvent, i: number) => {
    // (no menu of the page or of MIDI Learn)
    e.preventDefault();
    // (the press it comes with, Ctrl+click or a long press of Android, moves the point no more, but one that stays; a
    // long press took it out: the menu of Android after it takes nothing out again)
    if (removePoint(points, i) !== null && take()) remove(points, loop, i);
  };

  return (
    <>
      <Area
        data-testid='lfo-area'
        className={cls({ near: ghost !== null })}
        width={scaleX.range()[1]}
        height={scaleY.range()[1]}
        onPointerMove={onAreaMove}
        onPointerLeave={() => setGhost(null)}
        onPointerDown={onAreaDown}
      />
      {points.map(([x0, y0, k], j) => {
        const [x1, y1] = segmentEnd(points, j);
        if (y0 === y1 || scaleX(x1) - scaleX(x0) < HANDLE_MIN_WIDTH) return null;
        return (
          <CurvePoint
            key={j}
            label={`Segment ${j + 1} curve`}
            from={[x0, y0]}
            to={[x1, y1]}
            k={k}
            max={ENVELOPE_CURVE_MAX}
            fallback={0}
            onChange={(next) => emit(setCurve(points, j, next), loop)}
          />
        );
      })}
      {points.map(([x, y], i) => {
        const looped = env && loop === i;
        return (
          <Dot
            key={i}
            className={cls({ active: active === i })}
            transform={`translate(${scaleX(x)}, ${scaleY(y)})`}
            role='button'
            aria-label={looped ? `Point ${i + 1}, loopback` : `Point ${i + 1}`}
            onPointerDown={(e) =>
              startDrag(
                e,
                points,
                i,
                loop,
                (e.pointerType === 'touch' || e.pointerType === 'pen') && removePoint(points, i) !== null
              )
            }
            onDoubleClick={() => (env ? setLoop(i) : remove(points, loop, i))}
            onContextMenu={(e) => onRightClick(e, i)}
          >
            <circle r={POINT_HIT_RADIUS} fill='transparent' />
            {looped && <circle className='ring' r={POINT_RADIUS + 2.5} />}
            <circle className='dot' r={POINT_RADIUS} />
          </Dot>
        );
      })}
      {ghost && <Ghost data-testid='lfo-ghost' r={POINT_RADIUS} cx={ghost[0]} cy={ghost[1]} />}
    </>
  );
};
