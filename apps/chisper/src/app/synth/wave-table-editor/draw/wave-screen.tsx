import React from 'react';
import { BehaviorSubject, merge, skip } from 'rxjs';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { singlePointerTracker, theme, useCanvas, useElementSize } from '@chisper/ui-kit';
import { useOscillatorContext } from '../../oscillator/hooks';
import type { TableFrame } from '../../common/modules/oscillator';
import {
  addPoint,
  bendSegment,
  CurvePoint,
  curveOf,
  fitAround,
  hitCurve,
  movePoint,
  POINT_HIT,
  pointsAlong,
  removePoint,
  renderAround,
  renderSegments,
  ringOf,
  RING_MIN_WIDTH,
  seedOf,
} from '../table/curve';
import { FRAME_SIZE } from '../table/frame';
import {
  brushRadius,
  fillColumns,
  levelOf,
  lineInto,
  nodesInto,
  smoothAt,
  symmetrize,
} from '../table/strokes';
import { StrokeAt, Tool, useTableEditor } from '../modules/table-editor';
import { scheduleDraw, useDrawOn } from './schedule';

const { colors } = theme;
// px of the screen above the top and under the bottom of the wave
const MARGIN = 10;
// the lines of the grid no closer than this (where they would be, every 2nd, 4th… of them: those drawn stay on it)
const GRID_PITCH = 6;
// the zone of Smooth: its shade at the middle (none at its edges, as Smooth weighs its samples) and its edges
const ZONE = colors.secondAccent;
const ZONE_SHADE = 0.22;
export const ZONE_EDGE = hexToRgba(ZONE, 0.7);
// a turn of Brush shows the zone of Smooth this long
export const BRUSH_SHOWN_MS = 1000;

const Root = styled.div`
  position: relative;
  flex: 1 1;
  min-height: 0;
  touch-action: none;

  canvas {
    position: absolute;
    inset: 0;
  }
`;

// the points a frame starts Curve with: those Curve drew on it, else points on its wave as it is now, as close to it
// as they can be (seeded again once a stroke on the harmonics changes the frame in place)
export const pointsOf = (frame: TableFrame) => curveOf(frame) ?? seedOf(frame);
const clonePoints = (points: readonly CurvePoint[]) => points.map((p) => ({ ...p }));

interface Geometry {
  width: number;
  height: number;
}
const yOf = (value: number, { height }: Geometry) => height / 2 - value * (height / 2 - MARGIN);
const valueOf = (y: number, { height }: Geometry) =>
  Math.max(-1, Math.min(1, (height / 2 - y) / (height / 2 - MARGIN)));

// the wave of a frame: a line through every sample, back to the first one, of one width on its flats, slopes and
// jumps alike (columns of pixels from their lowest to their highest sample left a flat without a line)
export const drawWave = (context: CanvasRenderingContext2D, frame: TableFrame, geometry: Geometry) => {
  const { width } = geometry;
  const n = frame.length;
  context.strokeStyle = colors.accent;
  context.lineWidth = 1.5;
  context.lineJoin = 'round';
  context.lineCap = 'round';
  context.beginPath();
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * width;
    const y = yOf(frame[i % n], geometry);
    if (i === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
};

// the grid of `columns` × `rows` the tools draw on, the ±1 lines with it, at `alpha` (the frame shown on the Audio file
// tab too)
export const drawGrid = (
  context: CanvasRenderingContext2D,
  columns: number,
  rows: number,
  geometry: Geometry,
  alpha: number
) => {
  const { width, height } = geometry;
  context.fillStyle = colors.primaryDarkMediumContrast;
  context.globalAlpha = alpha;
  let every = 1;
  while ((width / columns) * every < GRID_PITCH && every < columns) every *= 2;
  for (let c = every; c < columns; c += every)
    context.fillRect(Math.round((c / columns) * width), 0, 1, height);
  const half = rows / 2;
  every = 1;
  while (((height / 2 - MARGIN) / half) * every < GRID_PITCH && every < half) every *= 2;
  for (let l = every; l <= half; l += every) {
    context.fillRect(0, Math.round(yOf(l / half, geometry)), width, 1);
    context.fillRect(0, Math.round(yOf(-l / half, geometry)), width, 1);
  }
  context.globalAlpha = 1;
};

// the samples Smooth reaches around `centre` (0..1) at a Brush of `brush` %: shaded as it weighs them (a raised
// cosine), its edges lines; around the cycle as it smooths
export const drawZone = (
  context: CanvasRenderingContext2D,
  centre: number,
  brush: number,
  { width, height }: Geometry
) => {
  const reach = (brushRadius(brush, FRAME_SIZE) / FRAME_SIZE) * width;
  for (const shift of [-width, 0, width]) {
    const x0 = centre * width + shift - reach;
    const x1 = centre * width + shift + reach;
    if (x1 < 0 || x0 > width) continue;
    const shade = context.createLinearGradient(x0, 0, x1, 0);
    for (let s = 0; s <= 8; s++)
      shade.addColorStop(s / 8, hexToRgba(ZONE, (ZONE_SHADE * (1 - Math.cos((Math.PI * s) / 4))) / 2));
    context.fillStyle = shade;
    context.fillRect(x0, 0, x1 - x0, height);
    context.fillStyle = ZONE_EDGE;
    context.fillRect(Math.round(x0), 0, 1, height);
    context.fillRect(Math.round(x1), 0, 1, height);
  }
};

// how a tool takes the point of the pointer: on a crossing of the grid (Pencil, Line, the points of Curve), on a row
// (Steps: the column is the one under the pointer) or as it is (Smooth, a ring of Curve, and any tool with ⌥)
type Grip = 'node' | 'row' | 'free';
const gripOf = (tool: Tool, free: boolean): Grip =>
  free || tool === 'smooth' ? 'free' : tool === 'steps' ? 'row' : 'node';

// a stroke under way: where it was pressed, the frame it works on (in place), what it started from and where. Its
// points are samples of FRAME_SIZE: its copy is of that size (a frame of another is brought to it as the stroke begins)
interface Stroke {
  at: StrokeAt;
  work: Float32Array | null;
  // off the grid (⌥ held as it was pressed)
  free: boolean;
  // Line: the frame before it (the copy as it began) and its first point; the erasing of Curve: the wave its points
  // are taken away from (the segments they leave fitted to it)
  origin?: Float32Array;
  start?: [number, number];
  // the last point of the pointer (sample, value; Steps its column)
  last: [number, number];
  // Curve: the points and what of them is dragged; the right button held: the px the pointer was at last (the points
  // it passes over taken away)
  points?: CurvePoint[];
  hit?: { kind: 'point' | 'ring'; index: number };
  erase?: [number, number];
}

// the wave of the frame shown, drawn by the tool chosen: a stroke works on a copy of the frame in place, the table
// takes it at every move (sent to the engine at most every 100 ms); the canvas drawn at the next frame as the frame
// changes, nothing of React renders while the pointer moves. A stroke of Curve renders only the segments it changes:
// the rest of the wave keeps its samples
export const WaveScreen = () => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const table = useBehaviorSubject(osc.$waveTable);
  const current = useBehaviorSubject(model.$current);
  const tool = useBehaviorSubject(model.$tool);
  const gridX = useBehaviorSubject(model.$gridX);
  const gridY = useBehaviorSubject(model.$gridY);
  const [ref, [width, height]] = useElementSize<HTMLDivElement>();
  const { canvas, begin } = useCanvas(width, height);
  const [trackPointer] = React.useState(singlePointerTracker);
  const stroke = React.useRef<Stroke | null>(null);
  // where the pointer was over the wave last (a share of the cycle): a turn of Brush shows the zone there
  const lastX = React.useRef(0.5);
  // a turn of Brush (Smooth's alone) shows its zone for a while where the pointer was
  const [$brushShown] = React.useState(() => new BehaviorSubject(false));
  const $frame = table[Math.min(current, table.length - 1)];
  const columns = 2 ** gridX;
  const rows = 2 ** gridY;
  const geometry = React.useMemo(() => ({ width, height }), [width, height]);

  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscription = model.$brush.pipe(skip(1)).subscribe(() => {
      $brushShown.next(true);
      clearTimeout(timer);
      timer = setTimeout(() => $brushShown.next(false), BRUSH_SHOWN_MS);
    });
    return () => {
      subscription.unsubscribe();
      clearTimeout(timer);
      $brushShown.next(false);
    };
  }, [model, $brushShown]);

  const draw = React.useCallback(() => {
    const context = begin();
    if (!context || !width || !height) return;
    const frame = $frame.value;
    const point = model.$pointer.value;
    if (point) lastX.current = point[0];
    // the grid the tools draw on (Smooth draws on none), the middle line
    drawGrid(context, columns, rows, geometry, tool === 'smooth' ? 0.3 : 0.6);
    context.fillStyle = colors.primaryDarkMediumContrast;
    context.fillRect(0, Math.round(height / 2), width, 1);
    const zone = point ? point[0] : $brushShown.value ? lastX.current : null;
    if (tool === 'smooth' && zone !== null) drawZone(context, zone, model.$brush.value, geometry);
    drawWave(context, frame, geometry);
    // the point the tool would take: a crossing of the grid, the row of a column of Steps
    if (point && (tool === 'pencil' || tool === 'line' || tool === 'steps')) {
      context.fillStyle = colors.white;
      context.globalAlpha = 0.75;
      if (tool === 'steps') {
        const c = Math.min(columns - 1, Math.floor(point[0] * columns));
        context.fillRect((c / columns) * width, Math.round(yOf(point[1], geometry)) - 1, width / columns, 2);
      } else {
        context.beginPath();
        context.arc(point[0] * width, yOf(point[1], geometry), 2.5, 0, 2 * Math.PI);
        context.fill();
      }
      context.globalAlpha = 1;
    }
    const now = stroke.current;
    if (tool === 'line' && now?.start) {
      context.fillStyle = colors.white;
      for (const [i, v] of [now.start, now.last]) {
        context.beginPath();
        context.arc((i / FRAME_SIZE) * width, yOf(v, geometry), 3.5, 0, 2 * Math.PI);
        context.fill();
      }
    }
    if (tool === 'curve') {
      const points = now?.points ?? pointsOf(frame);
      context.fillStyle = colors.white;
      context.strokeStyle = colors.white;
      context.lineWidth = 1.5;
      points.forEach((p, j) => {
        context.beginPath();
        context.arc(
          p.x * width,
          yOf(p.y, geometry),
          j === 0 || j === points.length - 1 ? 4.5 : 4,
          0,
          2 * Math.PI
        );
        context.fill();
        const q = points[j + 1];
        if (!q || (q.x - p.x) * width < RING_MIN_WIDTH) return;
        const ring = ringOf(p, q);
        context.beginPath();
        context.arc(ring.x * width, yOf(ring.y, geometry), 3.5, 0, 2 * Math.PI);
        context.stroke();
      });
      // the right button held: what it takes away around the pointer
      if (now?.erase && point) {
        context.globalAlpha = 0.6;
        context.lineWidth = 1;
        context.beginPath();
        context.arc(point[0] * width, yOf(point[1], geometry), POINT_HIT, 0, 2 * Math.PI);
        context.stroke();
        context.globalAlpha = 1;
      }
    }
  }, [begin, width, height, $frame, model, $brushShown, tool, columns, rows, geometry]);

  // drawn again as the frame changes, the pointer moves and Brush turns
  const $drawn = React.useMemo(
    () => merge($frame, model.$pointer, $brushShown),
    [$frame, model, $brushShown]
  );
  useDrawOn($drawn, draw);

  // the point of the pointer as the tool takes it (`grip`): its sample (of FRAME_SIZE) and value
  const pointOf = (e: { clientX: number; clientY: number }, box: DOMRect, grip: Grip): [number, number] => {
    const n = FRAME_SIZE;
    let x = Math.max(0, Math.min(1, (e.clientX - box.left) / (box.width || 1)));
    let value = valueOf(e.clientY - box.top, box.height ? box : geometry);
    if (grip === 'node') x = Math.round(x * columns) / columns;
    if (grip !== 'free') value = levelOf(value, rows);
    return [Math.min(n - 1, Math.round(x * n)), value];
  };
  // the crossing of the grid at a sample (the last sample: the end of the cycle, `columns`)
  const nodeOf = (i: number) => Math.round((i / FRAME_SIZE) * columns);

  // the copy of the frame a stroke draws on, made at its first change (a press that changes nothing is no step); none
  // on a table that came since the press
  const workOf = (now: Stroke) => {
    if (!now.work) now.work = actions.beginStroke(now.at, now.points);
    return now.work;
  };
  const done = (now: Stroke, x: number) => {
    const work = now.work;
    if (!work) return;
    // (Curve: its points are those of the copy, taken with it as the stroke began)
    if (!now.points) symmetrize(work, x, model.$symmetry.value);
    actions.strokeMoved(work);
  };

  const apply = (now: Stroke, [i, value]: [number, number]) => {
    const n = FRAME_SIZE;
    const [li, lv] = now.last;
    const work = workOf(now);
    if (!work) return;
    if (tool === 'pencil') {
      if (now.free) lineInto(work, li, lv, i, value);
      else nodesInto(work, nodeOf(li), lv, nodeOf(i), value, columns);
    } else if (tool === 'line' && now.start) {
      if (!now.origin) now.origin = Float32Array.from(work);
      work.set(now.origin);
      lineInto(work, now.start[0], now.start[1], i, value);
    } else if (tool === 'steps') {
      fillColumns(work, Math.floor((li / n) * columns), Math.floor((i / n) * columns), columns, value);
    } else if (tool === 'smooth') {
      const radius = brushRadius(model.$brush.value, n);
      const steps = Math.max(1, Math.ceil(Math.abs(i - li) / Math.max(1, radius / 2)));
      for (let s = 1; s <= steps; s++) smoothAt(work, li + ((i - li) * s) / steps, radius);
    }
    now.last = [i, value];
    done(now, i / n);
  };

  // a point dragged (the segments either side of it), a ring (its own, off the grid)
  const applyCurve = (now: Stroke, e: PointerEvent | React.PointerEvent, box: DOMRect) => {
    const points = now.points;
    if (!points || !now.hit) return;
    const work = workOf(now);
    if (!work) return;
    const { kind, index } = now.hit;
    const [i, value] = pointOf(e, box, kind === 'ring' ? 'free' : gripOf('curve', now.free));
    if (kind === 'point') {
      movePoint(points, index, i / FRAME_SIZE, value);
      renderAround(points, work, index);
    } else {
      bendSegment(points, index, value);
      renderSegments(points, work, index);
    }
    done(now, i / FRAME_SIZE);
  };

  // the right button: the points the pointer passed over from (ax, ay) to (bx, by) taken away (not the ends), each
  // segment left fitted to the wave before the stroke
  const eraseAlong = (now: Stroke, [ax, ay]: [number, number], [bx, by]: [number, number], box: DOMRect) => {
    const points = now.points;
    if (!points) return;
    const hits = pointsAlong(points, ax, ay, bx, by, box.width || width, box.height || height, MARGIN);
    if (hits.length === 0) return;
    const work = workOf(now);
    if (!work) return;
    if (!now.origin) now.origin = Float32Array.from(work);
    for (const index of hits) {
      removePoint(points, index, now.origin);
      renderSegments(points, work, index - 1);
    }
    done(now, 0);
  };

  return (
    <Root
      ref={ref}
      aria-label='Wave of the frame'
      style={{ cursor: tool === 'smooth' ? 'cell' : 'crosshair' }}
      onContextMenu={(e) => {
        // (the right button takes points of Curve away)
        if (tool === 'curve') e.preventDefault();
      }}
      onPointerDown={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        const at = actions.pressStroke();
        const frame = $frame.value;
        const free = e.altKey;
        const grip = gripOf(tool, free);
        let now: Stroke;
        const pxOf = (event: { clientX: number; clientY: number }): [number, number] => [
          event.clientX - box.left,
          event.clientY - box.top,
        ];
        if (tool === 'curve' && e.button === 2) {
          const from = pxOf(e);
          now = { at, work: null, free, last: [0, 0], points: clonePoints(pointsOf(frame)), erase: from };
          const tracked = trackPointer(
            e,
            (move) => {
              const to = pxOf(move);
              eraseAlong(now, now.erase ?? to, to, box);
              now.erase = to;
            },
            () => {
              stroke.current = null;
              actions.endStroke(now.work);
              scheduleDraw(draw);
            },
            2
          );
          if (!tracked) return;
          stroke.current = now;
          eraseAlong(now, from, from, box);
          scheduleDraw(draw);
          return;
        }
        if (tool === 'curve') {
          const points = clonePoints(pointsOf(frame));
          const [px, py] = pxOf(e);
          const hit = hitCurve(points, px, py, box.width || width, box.height || height, MARGIN);
          // a press on no point nor ring adds a point there (a change at once)
          const adding = hit ? null : pointOf(e, box, grip);
          now = { at, work: null, free, last: [0, 0], points, hit: hit ?? undefined };
          if (
            !trackPointer(
              e,
              (move) => applyCurve(now, move, box),
              () => {
                stroke.current = null;
                actions.endStroke(now.work);
              }
            )
          )
            return;
          stroke.current = now;
          if (!adding) return;
          const [i, value] = adding;
          const added = addPoint(points, i / FRAME_SIZE, value);
          // (no room: a press on nothing)
          const work = added < 0 ? null : workOf(now);
          if (!work) return;
          fitAround(points, added, work);
          now.hit = { kind: 'point', index: added };
          renderAround(points, work, added);
          done(now, i / FRAME_SIZE);
          return;
        }
        const point = pointOf(e, box, grip);
        now = { at, work: null, free, last: point };
        if (tool === 'line') now.start = point;
        const ended = () => {
          stroke.current = null;
          actions.endStroke(now.work);
          if (tool === 'line') scheduleDraw(draw);
        };
        if (!trackPointer(e, (move) => apply(now, pointOf(move, box, grip)), ended)) return;
        stroke.current = now;
        if (tool !== 'line') apply(now, point);
      }}
      onDoubleClick={(e) => {
        if (tool !== 'curve') return;
        const box = e.currentTarget.getBoundingClientRect();
        const points = clonePoints(pointsOf($frame.value));
        const hit = hitCurve(
          points,
          e.clientX - box.left,
          e.clientY - box.top,
          box.width || width,
          box.height || height,
          MARGIN
        );
        // (not an end)
        if (hit?.kind !== 'point' || hit.index === 0 || hit.index === points.length - 1) return;
        const now: Stroke = { at: actions.pressStroke(), work: null, free: false, last: [0, 0], points };
        const work = workOf(now);
        if (work && removePoint(points, hit.index, work)) {
          renderSegments(points, work, hit.index - 1);
          done(now, 0);
        }
        actions.endStroke(now.work);
      }}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        const [i, value] = pointOf(e, box, gripOf(tool, e.altKey));
        model.$pointer.next([i / FRAME_SIZE, value]);
      }}
      onPointerLeave={() => model.$pointer.next(null)}
    >
      <canvas {...canvas} style={{ width, height }} />
    </Root>
  );
};
