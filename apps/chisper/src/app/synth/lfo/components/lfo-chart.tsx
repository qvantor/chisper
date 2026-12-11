import React from 'react';
import { styled } from 'styled-components';
import { BehaviorSubject, distinctUntilChanged, map } from 'rxjs';
import { number } from '@chisper/math';
import {
  affine,
  Line,
  LineChart,
  NOTE_DOT_COLOR,
  NOTE_DOT_RADIUS,
  onFrame,
  POINT_RADIUS,
  theme,
  useLineChartContext,
  useLiveCanvas,
  useLiveLine,
  XAxis,
  YAxis,
} from '@chisper/ui-kit';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import { LfoId, LFOS, LfoPoint } from '@chisper/preset-schema';
import { ModRoute, ModulationContext, readsSource } from '../../common/modules/modulation';
import { SynthContext } from '../../common/modules/synth';
import { SynthCoreContext } from '../../common/modules/synth-core';
import { lfoTable, loopbackX, NO_LOOPBACK, stepShare } from '../../common/lfo/lfo-curve';
import { isSampleAndHold, LfoParams, lfoSeconds } from '../../common/modules/lfos';
import { useTempo } from '../../modulation/step-travel';
import { PointsShape, shapePoints } from '../lfo-shapes';
import { createStepHistory, EXAMPLE_LEVELS, HISTORY_POINTS, historySteps } from '../step-history';
import { LfoPoints } from './lfo-points';

// the points of the line of a cycle (every 8th level of its table)
const POINTS = 257;
// the share of the cycle; S&H the cycles played before now (its last steps, as many as its Rate shows: historySteps)
const DOMAIN_X: [number, number] = [0, 1];
// levels up
const DOMAIN_Y: [number, number] = [1, 0];
// a point of the editor in on every side (its radius in whole px; the dot of a note is smaller): the points at the
// start of the cycle and at the levels 0 and 1 whole
const INSET = Math.ceil(POINT_RADIUS);
const PADDING: [number, number] = [INSET, INSET];

const NO_ROUTES = new BehaviorSubject<ModRoute[]>([]);
const NO_VOICES = new BehaviorSubject(0);

const Chart = styled(LineChart)`
  flex: 1 1;
  min-height: 40px;
  border-radius: 3px;
`;

// the lines of the chart, as the envelopes have them: the levels 0, ½ and 1, the quarters of the cycle (S&H none:
// its steps go by)
const Grid = ({ cycle }: { cycle: boolean }) => {
  const { scaleX } = useLineChartContext();
  const quarters = React.useMemo(() => scaleX.copy().domain([0, 4]), [scaleX]);
  return (
    <>
      <YAxis ticks={2} />
      {cycle && <XAxis ticks={4} customScaleX={quarters} />}
    </>
  );
};

// the LFOs of the last note and the context while LFO `id` is heard (a route reads it, one switched off doesn't) and
// voices sound; null otherwise (and without the synth: a spec of the section)
const useHeardNote = (id: LfoId) => {
  const synth = React.useContext(SynthContext);
  const modulation = React.useContext(ModulationContext);
  const core = React.useContext(SynthCoreContext);
  const routes = useBehaviorSubject(modulation?.[0].$routes ?? NO_ROUTES);
  const heard = readsSource(routes, id);
  const $voices = synth?.[0].$voicesCount ?? NO_VOICES;
  const $sounds = React.useMemo(
    () =>
      $voices.pipe(
        map((count) => count > 0),
        distinctUntilChanged()
      ),
    [$voices]
  );
  const sounds = useObservable($sounds, $voices.value > 0);
  return React.useMemo(
    () =>
      heard && sounds && synth && modulation && core
        ? { lfos: synth[0].noteLfos, audioCtx: core[0].audioCtx }
        : null,
    [heard, sounds, synth, modulation, core]
  );
};

// the level and the share of the cycle of LFO `id` in the last note while it is heard and voices sound (in free on
// the clock of the LFO; `at`: at that x, S&H at the end of its steps): the dot of a note on the chart of an envelope,
// on a canvas over the chart, painted again every frame it moved, without a render; cleared otherwise
const NoteDot = ({ id, at }: { id: LfoId; at?: number }) => {
  const { scaleX, scaleY } = useLineChartContext();
  const [canvas, begin] = useLiveCanvas('lfo-dot');
  const note = useHeardNote(id);
  React.useEffect(() => {
    if (!note) return;
    const { lfos, audioCtx } = note;
    const index = LFOS.indexOf(id);
    let [drawnX, drawnY] = [NaN, NaN];
    const draw = () => {
      const level = lfos.level(index, audioCtx.currentTime * audioCtx.sampleRate);
      // to 0.1 px: the dot is painted again only when it moved that much
      const x = number.round(scaleX(at ?? lfos.position(index)), 10);
      const y = number.round(scaleY(level), 10);
      if (x === drawnX && y === drawnY) return;
      drawnX = x;
      drawnY = y;
      const context = begin();
      if (!context) return;
      context.fillStyle = NOTE_DOT_COLOR;
      context.beginPath();
      context.arc(x, y, NOTE_DOT_RADIUS, 0, 2 * Math.PI);
      context.fill();
    };
    draw();
    const stop = onFrame(draw);
    return () => {
      stop();
      begin();
    };
  }, [id, at, note, scaleX, scaleY, begin]);
  return canvas;
};

// S&H: an example of its steps, shown before any played
const EXAMPLE = createStepHistory(EXAMPLE_LEVELS);
// its line as thin as the line of an envelope, the area under it faint, the older steps paler (over the left half)
const HISTORY_LINE = {
  stroke: theme.colors.accent,
  width: 1,
  fill: 'area',
  fillOpacity: 0.12,
  fadeIn: 0.5,
} as const;

// S&H: its last steps (step-history.ts) on a canvas, the one that plays ending at the right edge: those of the last
// note, told every frame while it is heard and voices sound (glides of their Smooth); between them they stay, at the
// glide of the knob of Smooth; none yet, an example of them. `steps`: those the chart shows (its domain). Mounted
// again for another LFO (its key): no steps
const StepHistory = ({ id, smooth, steps }: { id: LfoId; smooth: number; steps: number }) => {
  const { scaleX, scaleY } = useLineChartContext();
  const [canvas, draw] = useLiveLine(HISTORY_LINE, 'lfo-steps');
  const note = useHeardNote(id);
  const history = React.useMemo(() => createStepHistory(), []);
  const line = React.useMemo(
    () => ({ xs: new Float64Array(HISTORY_POINTS), ys: new Float64Array(HISTORY_POINTS) }),
    []
  );
  React.useEffect(() => {
    const [x, y] = [affine(scaleX), affine(scaleY)];
    const bottom = scaleY(0);
    const paint = (share?: number) => {
      const count = history.empty
        ? EXAMPLE.line(line.xs, line.ys, stepShare(smooth), steps)
        : history.line(line.xs, line.ys, share, steps);
      draw(count, line.xs, line.ys, x, y, bottom);
    };
    if (!note) {
      paint(stepShare(smooth));
      return;
    }
    const { lfos, audioCtx } = note;
    const index = LFOS.indexOf(id);
    const frame = () => {
      // (its point at the frame the dot reads too: the same, worked out once)
      lfos.level(index, audioCtx.currentTime * audioCtx.sampleRate);
      history.take(lfos.step(index), lfos.position(index));
      paint();
    };
    frame();
    return onFrame(frame);
  }, [id, smooth, steps, note, scaleX, scaleY, draw, history, line]);
  return canvas;
};

// the part of the cycle the pass of env plays again and again: from its loopback point to the end, shaded, a dashed
// line at its start
const LoopPart = ({ x }: { x: number }) => {
  const { scaleX, scaleY } = useLineChartContext();
  const [left, right] = [scaleX(x), scaleX(1)];
  const [top, bottom] = scaleY.range();
  return (
    <g data-testid='lfo-loop' pointerEvents='none'>
      <rect
        x={left}
        y={Math.min(top, bottom)}
        width={right - left}
        height={Math.abs(bottom - top)}
        fill={theme.colors.accent}
        fillOpacity={0.08}
      />
      <line x1={left} x2={left} y1={top} y2={bottom} stroke={theme.colors.accent} strokeDasharray='2 2' />
    </g>
  );
};

interface Props {
  id: LfoId;
  lfo: LfoParams;
  // the points edited on the chart (a shape of the LFO as points from its first change on) and the loopback point of
  // env (an index of them)
  onPointsChange: (points: LfoPoint[], loop: number | undefined) => void;
}

// a cycle of the shape of an LFO with its points on it (those of its own, or the shape as points: LfoPoints
// drags, curves, adds and takes them out), the dot of the last note on it. In env its line ends at the level its
// pass holds, its loopback point is set there (the part it loops shaded). S&H: its last steps (StepHistory), the
// slower its Rate the fewer and wider (at the tempo in BPM), the dot at the end of them, no points
export const LfoChart = ({ id, lfo, onPointsChange }: Props) => {
  const { shape, points, mode, loop, smooth } = lfo;
  const random = isSampleAndHold(lfo);
  const tempo = useTempo();
  const steps = random ? historySteps(lfoSeconds(lfo, tempo).rate) : 0;
  const env = mode === 'env' && !random;
  const data = React.useMemo(
    () =>
      Array.from(lfoTable(shape, points, POINTS - 1, env), (level, i): [number, number] => [
        i / (POINTS - 1),
        level,
      ]),
    [shape, points, env]
  );
  const looped = env ? loopbackX(points, loop) : NO_LOOPBACK;
  return (
    <Chart
      domainX={random ? [-steps, 0] : DOMAIN_X}
      domainY={DOMAIN_Y}
      padding={PADDING}
      overlay={
        <>
          {random && <StepHistory key={id} id={id} smooth={smooth} steps={steps} />}
          <NoteDot id={id} at={random ? 0 : undefined} />
        </>
      }
      data-testid='lfo-chart'
    >
      <Grid cycle={!random} />
      {/* as thin as the line of an envelope */}
      {looped < NO_LOOPBACK && <LoopPart x={looped} />}
      {!random && (
        <>
          <Line data={data} style={{ strokeWidth: 1 }} />
          <LfoPoints
            points={points ?? shapePoints(shape as PointsShape)}
            loop={loop}
            env={env}
            line={data}
            onChange={onPointsChange}
          />
        </>
      )}
    </Chart>
  );
};
