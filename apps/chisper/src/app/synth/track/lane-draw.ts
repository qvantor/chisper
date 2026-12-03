import hexToRgba from 'hex-to-rgba';
import { AutoPoint, ClipAuto, ClipNote, MACROS } from '@chisper/preset-schema';
import { POINT_RADIUS, theme } from '@chisper/ui-kit';
import { SOURCE_COLORS } from '../envelope/envelope-colors';
import { LinePart } from './auto-edit';
import { drawGridLines, drawLoopEnd, drawRubber, ROLL_COLORS, ROLL_FONT, velocityColor } from './roll-draw';
import { RollView, tickX, xTick } from './roll-view';
import { curveHandle, curveHandles, lineCorners, lineY, pointXY, selectionFrame } from './lane-view';

// the canvases of the lane of the line of a macro under the roll: the screen of the roll, the line of the color of its
// macro (MACRO_LINE_COLORS: lighter than its plate) over the others and the notes faint

const { colors } = theme;
// the radius of the handle of a curve (of a point: POINT_RADIUS of the charts)
const HANDLE_RADIUS = 2.5;
// the lines of the grid: of the bars, the beats, the others
const LANE_GRID = [
  ROLL_COLORS.beat,
  ROLL_COLORS.line,
  hexToRgba(colors.primaryDarkMediumContrast, 0.3),
] as const;
const MIDDLE = hexToRgba(colors.primaryDarkMediumContrast, 0.5);
// over the part REC writes (the line there is replaced)
const RECORDING_SHADE = hexToRgba(ROLL_COLORS.background, 0.6);
const SELECTION_EDGE = hexToRgba(ROLL_COLORS.selected, 0.6);
const SEGMENT_HOT = hexToRgba(colors.white, 0.6);
const LABEL_BACKGROUND = hexToRgba(ROLL_COLORS.background, 0.85);
// the colors of the macros at the alphas the lane draws them with, made once
const tints = new Map<string, string>();
const tint = (color: string, alpha: number) => {
  const key = `${color} ${alpha}`;
  let made = tints.get(key);
  if (made === undefined) {
    made = hexToRgba(color, alpha);
    tints.set(key, made);
  }
  return made;
};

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

// a line through its corners (lineCorners), the area under it shaded in its color
const drawFilledLine = (
  context: CanvasRenderingContext2D,
  view: RollView,
  corners: readonly [number, number][],
  color: string
) => {
  if (!corners.length) return;
  trace(context, view, corners);
  context.lineTo(tickX(view, corners[corners.length - 1][0]), view.height);
  context.lineTo(tickX(view, corners[0][0]), view.height);
  context.closePath();
  context.fillStyle = tint(color, 0.14);
  context.fill();
  trace(context, view, corners);
  context.strokeStyle = color;
  context.lineWidth = 1.5;
  context.stroke();
};

// a dot of `radius` px at (x, y) (the path: filled or stroked by the caller)
const dot = (context: CanvasRenderingContext2D, x: number, y: number, radius: number) => {
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
};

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
  drawGridLines(context, view, step, LANE_GRID, 1);
  context.fillStyle = MIDDLE;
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
    context.strokeStyle = tint(other.color, 0.32);
    trace(context, view, lineCorners(view, other.points, from, end));
    context.stroke();
  });
  context.globalAlpha = off ? 0.4 : 1;
  if (!points.length) {
    context.strokeStyle = tint(color, 0.7);
    context.setLineDash([4, 4]);
    context.beginPath();
    const y = Math.round(lineY(height, presetLevel)) + 0.5;
    context.moveTo(Math.max(0, tickX(view, 0)), y);
    context.lineTo(Math.min(width, tickX(view, length)), y);
    context.stroke();
    context.setLineDash([]);
  } else {
    drawFilledLine(context, view, lineCorners(view, points, from, end), color);
    drawSelectionFrame(context, view, points, [...selected]);
    curveHandles(view, points).forEach(({ x, y }) => {
      dot(context, x, y, HANDLE_RADIUS);
      context.fillStyle = ROLL_COLORS.background;
      context.fill();
      context.strokeStyle = tint(color, 0.8);
      context.lineWidth = 1;
      context.stroke();
    });
    points.forEach((point, index) => {
      const [x, y] = pointXY(view, point);
      if (x < -POINT_RADIUS || x > width + POINT_RADIUS) return;
      const chosen = selected.has(index);
      dot(context, x, y, POINT_RADIUS);
      context.fillStyle = chosen ? colors.white : ROLL_COLORS.background;
      context.fill();
      context.strokeStyle = chosen ? ROLL_COLORS.selected : color;
      context.lineWidth = 1.5;
      context.stroke();
    });
  }
  context.globalAlpha = 1;
  drawLoopEnd(context, view, length);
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
  context.strokeStyle = SELECTION_EDGE;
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
    dot(context, x, y, POINT_RADIUS + 3);
    context.fillStyle = tint(color, 0.35);
    context.fill();
  }
  if (hot?.kind === 'handle') {
    const handle = curveHandle(view, points, hot.index);
    if (handle) {
      dot(context, handle.x, handle.y, HANDLE_RADIUS + 3);
      context.fillStyle = tint(color, 0.45);
      context.fill();
    }
  }
  if (hot?.kind === 'segment' && points[hot.index + 1]) {
    context.strokeStyle = SEGMENT_HOT;
    context.lineWidth = 2;
    trace(context, view, lineCorners(view, points, points[hot.index][0], points[hot.index + 1][0]));
    context.stroke();
  }
  if (rubber) {
    const x0 = tickX(view, Math.min(rubber.t0, rubber.t1));
    const x1 = tickX(view, Math.max(rubber.t0, rubber.t1));
    const y0 = lineY(height, Math.max(rubber.l0, rubber.l1));
    const y1 = lineY(height, Math.min(rubber.l0, rubber.l1));
    drawRubber(context, x0, y0, x1, y1);
  }
  if (label) {
    context.font = `600 10px ${ROLL_FONT}`;
    context.textBaseline = 'middle';
    const width = context.measureText(label.text).width + 8;
    // right of the pointer and over it, inside the lane
    const x = Math.min(label.x + 10, view.width - width - 2);
    const y = Math.max(8, Math.min(height - 8, label.y - 12));
    context.fillStyle = LABEL_BACKGROUND;
    context.fillRect(x, y - 7, width, 14);
    context.fillStyle = colors.white;
    context.fillText(label.text, x + 4, y + 0.5);
  }
};

// the parts of the line REC writes that the clip doesn't have yet (recordingLine of the track), over the lane every
// frame: where each goes shaded (the line there is replaced), its line growing as the line of the lane is drawn
export const drawRecordingLine = (
  context: CanvasRenderingContext2D,
  view: RollView,
  parts: readonly LinePart[],
  color: string
) => {
  const [left, right] = [xTick(view, -POINT_RADIUS), xTick(view, view.width + POINT_RADIUS)];
  parts.forEach(({ from, to, points }) => {
    const [a, b] = [Math.max(from, left), Math.min(to, right)];
    if (b < a) return;
    const [x0, x1] = [tickX(view, a), tickX(view, b)];
    context.fillStyle = RECORDING_SHADE;
    context.fillRect(x0, 0, x1 - x0, view.height);
    drawFilledLine(context, view, lineCorners(view, points, a, b), color);
  });
};

// where the output plays: the level of the macro as it sounds, a dot on the playhead (usePlayhead draws the line)
export const drawLiveLevel = (
  context: CanvasRenderingContext2D,
  view: RollView,
  tick: number,
  level: number,
  color: string
) => {
  dot(context, tickX(view, tick), lineY(view.height, level), 4);
  context.fillStyle = color;
  context.fill();
  context.strokeStyle = colors.white;
  context.lineWidth = 1.5;
  context.stroke();
};

// the lines of the macros over the preview of the clip (`width` × `height`, the loop across), each of the color of its
// macro, faint (one switched off fainter): the dark tone of its plate, not the line of its lane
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
    context.strokeStyle = tint(SOURCE_COLORS[id], line.off ? 0.3 : 0.75);
    trace(context, view, lineCorners(view, line.points, 0, length));
    context.stroke();
  });
};
