import hexToRgba from 'hex-to-rgba';
import { AutoPoint, CLIP_BAR, CLIP_PPQ, ClipAuto, ClipNote, MACROS } from '@chisper/preset-schema';
import { theme } from '@chisper/ui-kit';
import { SOURCE_COLORS } from '../envelope/envelope-colors';
import { ROLL_COLORS, velocityColor } from './roll-draw';
import { RollView, tickX, xTick } from './roll-view';
import { curveHandles, lineCorners, lineY, pointXY, selectionFrame } from './lane-view';

// the canvases of the lane of the line of a macro under the roll: the screen of the roll, the line of the color of its
// macro over the others and the notes faint

const { colors } = theme;
const FONT = '"Inter Tight", sans-serif';
// the radius of a point, of the handle of a curve
const POINT_RADIUS = 3.5;
const HANDLE_RADIUS = 2.5;

// a line of other lanes behind it: its points and its color
export interface OtherLine {
  points: readonly AutoPoint[];
  color: string;
}

export interface LaneContent {
  length: number;
  // the ticks of the lines of the grid
  step: number;
  notes: readonly ClipNote[];
  others: readonly OtherLine[];
  points: readonly AutoPoint[];
  color: string;
  off: boolean;
  // the level of the macro in the preset: a dashed line while the line has no points
  presetLevel: number;
  selected: ReadonlySet<number>;
}

const trace = (context: CanvasRenderingContext2D, view: RollView, corners: readonly [number, number][]) => {
  context.beginPath();
  corners.forEach(([tick, level], i) => {
    const x = tickX(view, tick);
    const y = lineY(view.height, level);
    if (i === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
};

// the ticks of the loop the view shows
const shownSpan = (view: RollView, length: number): [number, number] => [
  Math.max(0, xTick(view, -POINT_RADIUS)),
  Math.min(length, xTick(view, view.width + POINT_RADIUS)),
];

// the lane: the lines of the grid faint (where they are 6 px apart at least; else the beats, else the bars), the middle,
// the notes faint over the height by their pitches, the lines of the other lanes faint, the part past the loop
// shaded and its end; the line (none: dashed at the level of the preset), the area under it, its points (the selected
// ones filled, in the frame of the selection with its grips), the handles of its curves; a line switched off paler
export const drawLineLane = (context: CanvasRenderingContext2D, view: RollView, content: LaneContent) => {
  const { width, height } = view;
  const { length, step, notes, others, points, color, off, presetLevel, selected } = content;
  context.fillStyle = ROLL_COLORS.background;
  context.fillRect(0, 0, width, height);
  context.fillStyle = ROLL_COLORS.octave;
  context.fillRect(0, 0, width, 1);
  const grid = [step, CLIP_PPQ, CLIP_BAR].find((ticks) => ticks * view.scale >= 6) ?? CLIP_BAR;
  const to = xTick(view, width);
  for (let tick = Math.max(0, Math.floor(xTick(view, 0) / grid) * grid); tick <= to; tick += grid) {
    context.fillStyle =
      tick % CLIP_BAR === 0
        ? ROLL_COLORS.beat
        : tick % CLIP_PPQ === 0
          ? ROLL_COLORS.line
          : hexToRgba(colors.primaryDarkMediumContrast, 0.3);
    context.fillRect(Math.round(tickX(view, tick)), 1, 1, height - 1);
  }
  context.fillStyle = hexToRgba(colors.primaryDarkMediumContrast, 0.5);
  context.fillRect(0, Math.round(lineY(height, 0.5)), width, 1);
  if (notes.length) {
    const pitches = notes.map(([, , pitch]) => pitch);
    const low = Math.min(...pitches);
    const range = Math.max(1, Math.max(...pitches) - low);
    context.globalAlpha = 0.28;
    notes.forEach(([start, duration, pitch, velocity]) => {
      const x = tickX(view, start);
      const w = Math.max(1.5, duration * view.scale - 1);
      if (x > width || x + w < 0) return;
      context.fillStyle = velocityColor(velocity);
      context.fillRect(x, lineY(height, (pitch - low) / range) - 1, w, 2);
    });
    context.globalAlpha = 1;
  }
  const [from, end] = shownSpan(view, length);
  context.lineWidth = 1;
  others.forEach((other) => {
    context.strokeStyle = hexToRgba(other.color, 0.32);
    trace(context, view, lineCorners(view, other.points, from, end));
    context.stroke();
  });
  context.globalAlpha = off ? 0.4 : 1;
  if (!points.length) {
    context.strokeStyle = hexToRgba(color, 0.7);
    context.setLineDash([4, 4]);
    context.beginPath();
    const y = Math.round(lineY(height, presetLevel)) + 0.5;
    context.moveTo(Math.max(0, tickX(view, 0)), y);
    context.lineTo(Math.min(width, tickX(view, length)), y);
    context.stroke();
    context.setLineDash([]);
  } else {
    const corners = lineCorners(view, points, from, end);
    if (corners.length) {
      trace(context, view, corners);
      context.lineTo(tickX(view, corners[corners.length - 1][0]), height);
      context.lineTo(tickX(view, corners[0][0]), height);
      context.closePath();
      context.fillStyle = hexToRgba(color, 0.14);
      context.fill();
      trace(context, view, corners);
      context.strokeStyle = color;
      context.lineWidth = 1.5;
      context.stroke();
    }
    drawSelectionFrame(context, view, points, [...selected]);
    curveHandles(view, points).forEach(({ x, y }) => {
      context.beginPath();
      context.arc(x, y, HANDLE_RADIUS, 0, 2 * Math.PI);
      context.fillStyle = ROLL_COLORS.background;
      context.fill();
      context.strokeStyle = hexToRgba(color, 0.8);
      context.lineWidth = 1;
      context.stroke();
    });
    points.forEach((point, index) => {
      const [x, y] = pointXY(view, point);
      if (x < -POINT_RADIUS || x > width + POINT_RADIUS) return;
      const chosen = selected.has(index);
      context.beginPath();
      context.arc(x, y, POINT_RADIUS, 0, 2 * Math.PI);
      context.fillStyle = chosen ? colors.white : ROLL_COLORS.background;
      context.fill();
      context.strokeStyle = chosen ? ROLL_COLORS.selected : color;
      context.lineWidth = 1.5;
      context.stroke();
    });
  }
  context.globalAlpha = 1;
  const loopEnd = tickX(view, length);
  if (loopEnd < width) {
    context.fillStyle = ROLL_COLORS.past;
    context.fillRect(Math.max(0, loopEnd), 0, width - Math.max(0, loopEnd), height);
  }
  context.fillStyle = ROLL_COLORS.loop;
  context.fillRect(Math.round(loopEnd) - 1, 0, 2, height);
};

// the frame of the selected points and its grips (lane-view: selectionFrame)
const drawSelectionFrame = (
  context: CanvasRenderingContext2D,
  view: RollView,
  points: readonly AutoPoint[],
  selected: readonly number[]
) => {
  const frame = selectionFrame(view, points, selected);
  if (!frame) return;
  const { x0, x1, top, bottom } = frame;
  context.strokeStyle = hexToRgba(ROLL_COLORS.selected, 0.6);
  context.lineWidth = 1;
  context.setLineDash([3, 3]);
  context.strokeRect(
    Math.round(x0) + 0.5,
    Math.round(top) + 0.5,
    Math.round(x1 - x0),
    Math.round(bottom - top)
  );
  context.setLineDash([]);
  context.fillStyle = ROLL_COLORS.selected;
  const middle = (x0 + x1) / 2;
  [top, bottom].forEach((y) => context.fillRect(Math.round(middle) - 6, Math.round(y) - 2, 12, 4));
};

// over the line: what a press takes under the pointer lit (a point, a handle, a segment: its index), the rectangle of
// the selection (ticks, levels), the position and the level under the pointer (px, its text)
export interface LaneHover {
  hot: { kind: 'point' | 'handle' | 'segment'; index: number } | null;
  rubber: { t0: number; t1: number; l0: number; l1: number } | null;
  label: { x: number; y: number; text: string } | null;
}

export const NO_LANE_HOVER: LaneHover = { hot: null, rubber: null, label: null };

export const drawLaneHover = (
  context: CanvasRenderingContext2D,
  view: RollView,
  points: readonly AutoPoint[],
  color: string,
  { hot, rubber, label }: LaneHover
) => {
  const { height } = view;
  if (hot?.kind === 'point' && points[hot.index]) {
    const [x, y] = pointXY(view, points[hot.index]);
    context.beginPath();
    context.arc(x, y, POINT_RADIUS + 3, 0, 2 * Math.PI);
    context.fillStyle = hexToRgba(color, 0.35);
    context.fill();
  }
  if (hot?.kind === 'handle') {
    const handle = curveHandles(view, points).find(({ j }) => j === hot.index);
    if (handle) {
      context.beginPath();
      context.arc(handle.x, handle.y, HANDLE_RADIUS + 3, 0, 2 * Math.PI);
      context.fillStyle = hexToRgba(color, 0.45);
      context.fill();
    }
  }
  if (hot?.kind === 'segment' && points[hot.index + 1]) {
    context.strokeStyle = hexToRgba(colors.white, 0.6);
    context.lineWidth = 2;
    trace(context, view, lineCorners(view, points, points[hot.index][0], points[hot.index + 1][0]));
    context.stroke();
  }
  if (rubber) {
    const x0 = tickX(view, Math.min(rubber.t0, rubber.t1));
    const x1 = tickX(view, Math.max(rubber.t0, rubber.t1));
    const y0 = lineY(height, Math.max(rubber.l0, rubber.l1));
    const y1 = lineY(height, Math.min(rubber.l0, rubber.l1));
    context.fillStyle = hexToRgba(ROLL_COLORS.rubber, 0.14);
    context.fillRect(x0, y0, x1 - x0, y1 - y0);
    context.strokeStyle = hexToRgba(ROLL_COLORS.rubber, 0.8);
    context.lineWidth = 1;
    context.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(x1 - x0), Math.round(y1 - y0));
  }
  if (label) {
    context.font = `600 10px ${FONT}`;
    context.textBaseline = 'middle';
    const width = context.measureText(label.text).width + 8;
    // right of the pointer and over it, inside the lane
    const x = Math.min(label.x + 10, view.width - width - 2);
    const y = Math.max(8, Math.min(height - 8, label.y - 12));
    context.fillStyle = hexToRgba(ROLL_COLORS.background, 0.85);
    context.fillRect(x, y - 7, width, 14);
    context.fillStyle = colors.white;
    context.fillText(label.text, x + 4, y + 0.5);
  }
};

// where the output plays: the level of the macro as it sounds, a dot on the playhead (usePlayhead draws the line)
export const drawLiveLevel = (
  context: CanvasRenderingContext2D,
  view: RollView,
  tick: number,
  level: number,
  color: string
) => {
  context.beginPath();
  context.arc(tickX(view, tick), lineY(view.height, level), 4, 0, 2 * Math.PI);
  context.fillStyle = color;
  context.fill();
  context.strokeStyle = colors.white;
  context.lineWidth = 1.5;
  context.stroke();
};

// the lines of the macros over the preview of the clip (`width` × `height`, the loop across), each of the color of its
// macro, faint (one switched off fainter)
export const drawPreviewLines = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  auto: ClipAuto | undefined,
  length: number
) => {
  const view: RollView = { tick0: 0, scale: width / length, top: 0, row: 1, width, height };
  context.lineWidth = 1;
  MACROS.forEach((id) => {
    const line = auto?.[id];
    if (!line?.points.length) return;
    context.strokeStyle = hexToRgba(SOURCE_COLORS[id], line.off ? 0.3 : 0.75);
    trace(context, view, lineCorners(view, line.points, 0, length));
    context.stroke();
  });
};
