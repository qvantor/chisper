import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { Dropdown } from 'antd';
import { number } from '@chisper/math';
import { AutoPoint, AutoShape, MacroId, MACROS } from '@chisper/preset-schema';
import { text12, theme, useCanvas, useElementSize } from '@chisper/ui-kit';
import { useBehaviorSubjectField } from '@chisper/rxjs-react';
import { modKey } from '../../../common/components';
import { useModulation } from '../../common/modules';
import { MACRO_LINE_COLORS } from '../../envelope/envelope-colors';
import { MacroKnob } from '../../macros';
import { useTrack } from '../modules/track';
import { RollView, xTick } from '../roll-view';
import { valueOf } from '../track-auto';
import { clamp, roundTick } from '../track-edit';
import {
  curveThrough,
  eraseSpan,
  insertPoint,
  linePoints,
  movePoints,
  moveSegment,
  newStroke,
  removePoints,
  replaceSpan,
  scalePoints,
  setShape,
  Stroke,
  strokePoints,
  strokeTo,
} from '../auto-edit';
import {
  drawLaneHover,
  drawLineLane,
  drawLiveLevel,
  drawRecordingLine,
  LaneHover,
  NO_LANE_HOVER,
} from '../lane-draw';
import {
  gripHit,
  handleHit,
  pointHit,
  pointsIn,
  segmentHit,
  selectionFrame,
  sixteenthLabel,
  yLevel,
} from '../lane-view';
import { DRAG_SLOP, ERASE_CURSOR, releaseLost, RIGHT_BUTTON, RollCell, RollCorner } from './roll-cell';
import { usePlayhead, useViewX } from './use-playhead';
import { RollEditor } from './use-roll-editor';

// px of a cell of a line drawn off the grid (Alt, Snap off)
const FREE_CELL_PX = 2;
// the curve a segment takes from its menu (k of curveShape: fast at first)
const MENU_CURVE = 2;

// the corner of the lane: the knob of the macro (the place to turn it while the roll covers the section)
const KnobCorner = styled(RollCorner)`
  overflow: visible;
`;

// how to draw an empty line, over the lane
const Hint = styled.div`
  ${text12};
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  color: ${hexToRgba(theme.colors.white, 0.55)};
  pointer-events: none;
  text-align: center;

  b {
    color: ${theme.colors.white};
    font-weight: 600;
  }
`;

// what a drag on the line does
type LineDrag =
  | {
      kind: 'points';
      x: number;
      tick: number;
      level: number;
      base: AutoPoint[];
      selected: number[];
      anchor: number;
      moved: boolean;
    }
  | { kind: 'segment'; level: number; base: AutoPoint[]; j: number }
  | { kind: 'curve'; base: AutoPoint[]; j: number }
  | { kind: 'scale'; base: AutoPoint[]; selected: number[]; anchor: number; from: number }
  | { kind: 'rubber'; tick: number; level: number; keep: number[] }
  | { kind: 'pencil'; base: AutoPoint[]; stroke: Stroke }
  | { kind: 'line'; base: AutoPoint[]; tick: number; value: number }
  | { kind: 'erase'; base: AutoPoint[]; lo: number; hi: number };

// what the menu of a right click (select mode) is about: a segment (its shape) or a point
type MenuTarget = { kind: 'segment' | 'point'; index: number } | null;

interface Props {
  view: RollView | null;
  editor: RollEditor;
  id: MacroId;
  // Escape gives the drag of the lane up (the roll calls it: the focus is on the roll)
  cancel: React.MutableRefObject<(() => boolean) | null>;
}

// The corner of the lane (the knob of the macro: its level of the preset, the mark of its level as it sounds) and the
// lane of its line under the roll: the line of the color of the macro, its points and the handles of its curves, behind
// it the notes, the grid and the lines of the other tabs faint; where the output plays the level as it sounds (a dot on
// the playhead); the position and the level under the pointer. Select mode: a press on a point selects it and drags
// the selected ones (Shift adds it), on the handle of a curve curves it, on a segment drags it up or down, on a grip
// of the frame of the selection scales their values from its other edge, elsewhere drags a rectangle that selects; a
// double click adds a point (on a point: takes it away); the right button on a segment its menu (Line, Curve, Hold),
// on a point Delete. Draw mode: a press draws a line through the cells of the grid (Shift: a step a cell, ⌘/Ctrl: a
// straight line from the press, Alt or Snap off: off the grid), the right button takes away the point it is pressed on
// (its neighbours joined, as Delete point) and the points it passes (the line across). A part drawn or taken away
// keeps the line around it. One step of the undo a drag; Escape gives it up. An empty line: dashed at the level of the
// preset and how to draw it
export const LineLane = ({ view, editor, id, cancel }: Props) => {
  const [{ recordingLine }, { moveLineGesture }] = useTrack();
  const [{ $macros, liveMacro }] = useModulation();
  const index = MACROS.indexOf(id);
  const presetLevel = useBehaviorSubjectField($macros, index);
  const { linePoints: points, line, pointsSelected, setPointsSelected, mode, snap, step, workspace } = editor;
  const length = editor.clip.length;
  const color = MACRO_LINE_COLORS[id];
  const [ref, [width, height]] = useElementSize<HTMLDivElement>();
  const { canvas, begin } = useCanvas(width, height);
  const { canvas: overlay, begin: beginOverlay } = useCanvas(width, height);
  const drag = React.useRef<LineDrag | null>(null);
  const hover = React.useRef<LaneHover>(NO_LANE_HOVER);
  const [menu, setMenu] = React.useState<MenuTarget>(null);
  const chosen = React.useMemo(() => new Set(pointsSelected), [pointsSelected]);
  // the view of the lane (its own height)
  const lane = React.useMemo(() => (view ? { ...view, width, height } : null), [view, width, height]);
  // the frame of the selected points (its grips)
  const frame = React.useMemo(
    () => (lane ? selectionFrame(lane, points, pointsSelected) : null),
    [lane, points, pointsSelected]
  );
  const others = React.useMemo(
    () =>
      MACROS.flatMap((other) => {
        const otherLine = editor.clip.auto?.[other];
        return other === id || !otherLine
          ? []
          : [{ points: otherLine.points, color: MACRO_LINE_COLORS[other] }];
      }),
    [editor.clip.auto, id]
  );

  // the level of the preset as the lane draws it: only while the line has no points (a turn of the knob of a line
  // draws nothing again)
  const emptyLevel = points.length ? 0 : presetLevel;
  React.useEffect(() => {
    const context = begin();
    if (!context || !lane) return;
    drawLineLane(context, lane, {
      length,
      step,
      notes: editor.notes,
      others,
      points,
      color,
      off: !!line?.off,
      presetLevel: emptyLevel,
      selected: chosen,
    });
  }, [begin, lane, length, step, editor.notes, others, points, color, line?.off, emptyLevel, chosen]);

  const paintOverlay = React.useCallback(() => {
    const context = beginOverlay();
    if (context && lane) drawLaneHover(context, lane, points, color, hover.current);
  }, [beginOverlay, lane, points, color]);
  React.useEffect(paintOverlay, [paintOverlay]);
  const setHover = (next: Partial<LaneHover>) => {
    hover.current = { ...hover.current, ...next };
    paintOverlay();
  };

  // the part REC writes growing up to it, the level as it sounds on it (drawn again as it moves)
  const playhead = usePlayhead(
    width,
    height,
    useViewX(view),
    (context, tick) => {
      if (!lane) return;
      drawRecordingLine(context, lane, recordingLine(index), color);
      drawLiveLevel(context, lane, tick, liveMacro(index), color);
    },
    () => liveMacro(index)
  );

  // the tick, the level and the value under a pointer event on the lane
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    const tick = lane ? xTick(lane, x) : 0;
    const level = yLevel(height, y);
    return { x, y, tick, level, value: valueOf(level) };
  };
  const toGrid = (tick: number, free: boolean) =>
    clamp(snap && !free ? roundTick(tick, step) : Math.round(tick), 0, workspace);
  const move = (next: readonly AutoPoint[] | null) => {
    if (next) moveLineGesture(id, next);
  };
  const label = (x: number, y: number, tick: number, level: number) => ({
    x,
    y,
    text: `${sixteenthLabel(tick)} · ${number.percent(level)}`,
  });

  // the drag over (the one there was)
  const clearDrag = () => {
    const current = drag.current;
    drag.current = null;
    setHover({ rubber: null });
    if (ref.current) ref.current.style.cursor = '';
    return current;
  };
  const end = () => {
    const current = clearDrag();
    if (current && current.kind !== 'rubber') editor.endDrag();
  };
  cancel.current = () => {
    const current = drag.current;
    if (!current) return false;
    if (current.kind === 'rubber') setPointsSelected(current.keep);
    else editor.cancelDrag();
    clearDrag();
    return true;
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    editor.setPanel('line');
    if (!lane) return;
    const point = at(e);
    const { x, y, tick, level, value } = point;
    if (e.button === RIGHT_BUTTON) {
      // select mode: the menu of a segment or a point; draw mode: takes the points away
      if (mode === 'select') {
        const hit = pointHit(lane, points, x, y);
        const segment = hit >= 0 ? -1 : segmentHit(lane, points, x, y, tick);
        setMenu(
          hit >= 0 ? { kind: 'point', index: hit } : segment >= 0 ? { kind: 'segment', index: segment } : null
        );
        return;
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
      editor.startDrag();
      // whole ticks: the edges of the part taken away are points of the clip
      const t = Math.max(0, Math.round(tick));
      // a press on a point takes it away (a part of no ticks there kept it: its edges are the point), then the
      // points it passes from the line without it
      const hit = pointHit(lane, points, x, y);
      const base = (hit >= 0 && removePoints(points, [hit])) || [...points];
      drag.current = { kind: 'erase', base, lo: t, hi: t };
      move(hit >= 0 ? base : eraseSpan(points, t, t, length));
      e.currentTarget.style.cursor = ERASE_CURSOR;
      return;
    }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const free = e.altKey || !snap;
    if (mode === 'draw') {
      editor.startDrag();
      const t = clamp(tick, 0, workspace);
      if (e.metaKey || e.ctrlKey) {
        // a straight line from the tick of the press on the grid, as its end (Alt or Snap off: the whole tick there)
        drag.current = { kind: 'line', base: [...points], tick: toGrid(tick, free), value };
        return;
      }
      const cell = free ? Math.max(1, Math.round(FREE_CELL_PX / lane.scale)) : step;
      // a line through the cells, Shift: a step a cell
      const stroke = newStroke(cell, e.shiftKey);
      strokeTo(stroke, Math.min(t, workspace - 1), value);
      drag.current = { kind: 'pencil', base: [...points], stroke };
      const drawn = strokePoints(stroke, workspace);
      move(replaceSpan(points, drawn.from, drawn.to, drawn.points, length));
      return;
    }
    const grip = gripHit(frame, x, y);
    if (grip && frame) {
      editor.startDrag();
      drag.current = {
        kind: 'scale',
        base: [...points],
        selected: pointsSelected,
        anchor: grip === 'top' ? frame.low : frame.high,
        from: grip === 'top' ? frame.high : frame.low,
      };
      return;
    }
    const handle = handleHit(lane, points, x, y);
    if (handle >= 0) {
      editor.startDrag();
      drag.current = { kind: 'curve', base: [...points], j: handle };
      return;
    }
    const hit = pointHit(lane, points, x, y);
    if (hit >= 0) {
      let next = pointsSelected;
      if (e.shiftKey) {
        next = chosen.has(hit) ? pointsSelected.filter((i) => i !== hit) : [...pointsSelected, hit];
        setPointsSelected(next);
        if (!next.includes(hit)) return;
      } else if (!chosen.has(hit)) {
        next = [hit];
        setPointsSelected(next);
      }
      editor.startDrag();
      drag.current = {
        kind: 'points',
        x,
        tick,
        level,
        base: [...points],
        selected: next,
        anchor: hit,
        moved: false,
      };
      return;
    }
    const segment = segmentHit(lane, points, x, y, tick);
    if (segment >= 0) {
      editor.startDrag();
      setPointsSelected(points[segment][2] === 'hold' ? [segment] : [segment, segment + 1]);
      drag.current = { kind: 'segment', level, base: [...points], j: segment };
      return;
    }
    drag.current = { kind: 'rubber', tick, level, keep: e.shiftKey ? pointsSelected : [] };
    if (!e.shiftKey) setPointsSelected([]);
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!lane) return;
    const { x, y, tick, level, value } = at(e);
    editor.pointerTick.current = tick;
    if (drag.current && releaseLost(e)) end();
    const current = drag.current;
    setHover({ label: label(x, y, Math.max(0, tick), level) });
    if (!current) {
      const grip = mode === 'select' && gripHit(frame, x, y);
      const handle = mode === 'select' ? handleHit(lane, points, x, y) : -1;
      const hit = handle >= 0 ? -1 : pointHit(lane, points, x, y);
      const segment = mode === 'select' && hit < 0 && handle < 0 ? segmentHit(lane, points, x, y, tick) : -1;
      e.currentTarget.style.cursor =
        mode === 'draw'
          ? 'crosshair'
          : grip || handle >= 0 || segment >= 0
            ? 'ns-resize'
            : hit >= 0
              ? 'grab'
              : 'default';
      setHover({
        hot:
          handle >= 0
            ? { kind: 'handle', index: handle }
            : hit >= 0
              ? { kind: 'point', index: hit }
              : segment >= 0
                ? { kind: 'segment', index: segment }
                : null,
      });
      return;
    }
    if (current.kind === 'rubber') {
      setHover({ rubber: { t0: current.tick, t1: tick, l0: current.level, l1: level } });
      const touched = pointsIn(points, current.tick, tick, current.level, level);
      setPointsSelected([...new Set([...current.keep, ...touched])]);
      return;
    }
    if (current.kind === 'points') {
      if (!current.moved && Math.abs(x - current.x) < DRAG_SLOP && Math.abs(level - current.level) < 0.01)
        return;
      current.moved = true;
      const anchor = current.base[current.anchor];
      const ticks = toGrid(anchor[0] + tick - current.tick, e.altKey) - anchor[0];
      move(movePoints(current.base, current.selected, ticks, value - anchor[1], workspace) ?? current.base);
      return;
    }
    if (current.kind === 'segment') {
      move(moveSegment(current.base, current.j, value - valueOf(current.level)) ?? current.base);
      return;
    }
    if (current.kind === 'curve') {
      move(curveThrough(current.base, current.j, level) ?? current.base);
      return;
    }
    if (current.kind === 'scale') {
      const span = current.from - current.anchor;
      if (span === 0) return;
      move(
        scalePoints(current.base, current.selected, (value - current.anchor) / span, current.anchor) ??
          current.base
      );
      return;
    }
    if (current.kind === 'line') {
      const drawn = linePoints(current.tick, current.value, toGrid(tick, e.altKey), value);
      move(replaceSpan(current.base, drawn.from, drawn.to, drawn.points, length));
      return;
    }
    if (current.kind === 'pencil') {
      strokeTo(current.stroke, clamp(tick, 0, workspace - 1), value);
      const drawn = strokePoints(current.stroke, workspace);
      move(replaceSpan(current.base, drawn.from, drawn.to, drawn.points, length));
      return;
    }
    const t = Math.max(0, Math.round(tick));
    current.lo = Math.min(current.lo, t);
    current.hi = Math.max(current.hi, t);
    move(eraseSpan(current.base, current.lo, current.hi, length) ?? current.base);
  };

  // select mode: a double click on a point takes it away, elsewhere adds one at the pointer (its tick on the grid)
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (mode === 'draw' || !lane) return;
    const { x, y, tick, value } = at(e);
    const hit = pointHit(lane, points, x, y);
    if (hit >= 0) {
      editor.applyLine(removePoints(points, [hit]));
      return;
    }
    const t = toGrid(tick, e.altKey);
    const added = insertPoint(points, t, value);
    editor.applyLine(added.points, [added.index]);
  };

  const segmentShape = menu?.kind === 'segment' ? points[menu.index]?.[2] : undefined;
  const shapeOf = (key: string): AutoShape | undefined =>
    key === 'hold'
      ? 'hold'
      : key === 'curve'
        ? typeof segmentShape === 'number'
          ? segmentShape
          : MENU_CURVE
        : undefined;
  const menuItems =
    menu?.kind === 'segment'
      ? [
          { key: 'line', label: 'Line', disabled: segmentShape === undefined },
          { key: 'curve', label: 'Curve', disabled: typeof segmentShape === 'number' },
          { key: 'hold', label: 'Hold', disabled: segmentShape === 'hold' },
        ]
      : [{ key: 'delete', label: 'Delete point' }];
  const onMenu = ({ key }: { key: string }) => {
    if (!menu) return;
    if (menu.kind === 'point') editor.applyLine(removePoints(points, [menu.index]));
    else editor.applyLine(setShape(points, menu.index, shapeOf(key)), pointsSelected);
    setMenu(null);
  };

  return (
    <>
      <KnobCorner data-testid='lane-knob'>
        <MacroKnob id={id} index={index} />
      </KnobCorner>
      <Dropdown
        trigger={['contextMenu']}
        open={menu !== null}
        onOpenChange={(open) => !open && setMenu(null)}
        menu={{ items: menuItems, onClick: onMenu }}
      >
        <RollCell
          ref={ref}
          className={cls({ focused: editor.lineFocused })}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
          onPointerLeave={() => !drag.current && setHover({ hot: null, label: null })}
          onDoubleClick={onDoubleClick}
          onContextMenu={(e) => e.preventDefault()}
          data-testid='roll-line'
          aria-label={`Line of ${id}`}
        >
          <canvas {...canvas} data-testid='roll-line-canvas' />
          <canvas {...overlay} data-testid='roll-line-overlay' />
          <canvas {...playhead} />
          {points.length === 0 && (
            <Hint data-testid='line-empty'>
              {mode === 'draw' ? (
                <span>
                  <b>Click and drag</b> to draw a line (Shift: steps, {modKey}drag: a straight line, Alt: off
                  the grid), or turn the knob while REC records
                </span>
              ) : (
                <span>
                  <b>Double-click</b> to add a point, <b>{modKey}B</b> or the pencil to draw, or turn the knob
                  while REC records
                </span>
              )}
            </Hint>
          )}
        </RollCell>
      </Dropdown>
    </>
  );
};
