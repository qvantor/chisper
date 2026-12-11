import React from 'react';
import { styled } from 'styled-components';
import { BehaviorSubject } from 'rxjs';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import {
  ActionKey,
  singlePointerTracker,
  SwitchKey,
  SwitchKeys,
  text10,
  theme,
  useCanvas,
  useElementSize,
} from '@chisper/ui-kit';
import { Spacer, Strip, StripGroup, STRIP_LINE } from '../../../common/components';
import { featureUsed } from '../../../common/services/analytics';
import { useOscillatorContext } from '../../oscillator/hooks';
import { createHarmonics, FRAME_HARMONICS, frameOf, fullHarmonics, Harmonics } from '../table/frame';
import { energyAboveDb, QuickSpectrum } from '../table/frame-ops';
import {
  axisLabels,
  barColumns,
  harmonicAxis,
  HarmonicAxis,
  harmonicsAt,
  HarmonicRange,
} from '../table/harmonic-axis';
import { HarmonicMode, HarmonicScale, StrokeAt, useTableEditor } from '../modules/table-editor';
import { Row, Screen, Side } from './parts';
import { scheduleDraw, useDrawOn } from './schedule';

const { colors } = theme;
// the strip over the bars, as the strips of the editor and of the roll: 32 px, its padding and its line
const KEYS_HEIGHT = 32;
const HEADER_HEIGHT = KEYS_HEIGHT + 6 + 1;
export const BARS_HEIGHT = 140;
export const TICKS_HEIGHT = 17;
export const HARMONICS_ROW = HEADER_HEIGHT + BARS_HEIGHT + TICKS_HEIGHT + 1;
const INFO_WIDTH = 230;
const INFO_HEIGHT = 22;
const UNMEASURED = 1000;
const FONT = '11px Roboto, sans-serif';
// dB the bars show (−60..0)
const FLOOR_DB = -60;
// a harmonic under this is none (−120 dB: what the FFT leaves of a zero)
const SILENT = 1e-6;
// the share of the energy above the range the header tells (and Clear above clears) from, dB
const ABOVE_DB = -60;

const Header = styled(Strip)`
  height: ${KEYS_HEIGHT}px;
  border-bottom: ${STRIP_LINE};
`;

// the readout, beside the keys on the right
const Info = styled.canvas`
  flex: none;
  align-self: center;
  margin: 0 6px;
`;

const Bars = styled.div`
  position: relative;
  flex: none;
  height: ${BARS_HEIGHT}px;
  margin: 0 8px;
  touch-action: none;
  cursor: ns-resize;

  canvas {
    position: absolute;
    inset: 0;
  }
`;

const Ticks = styled.canvas`
  flex: none;
  margin: 1px 8px 0;
`;

const Scale = styled(Side)`
  padding-top: ${HEADER_HEIGHT}px;
  gap: 6px;
`;

const Labels = styled.div`
  ${text10};
  position: relative;
  width: 100%;
  height: ${BARS_HEIGHT}px;
  color: ${colors.primaryHighContrast};

  span {
    position: absolute;
    right: 6px;
    transform: translateY(-50%);
    white-space: nowrap;
  }
`;

const RANGES: HarmonicRange[] = [32, 64, 128, 'all'];
const SPECTRA: [QuickSpectrum, string, string][] = [
  ['saw', '1/n', 'All harmonics, 1/n: a saw'],
  ['odd', 'Odd 1/n', 'Odd harmonics, 1/n: a square'],
  ['tri', 'Odd 1/n²', 'Odd harmonics, 1/n²: a triangle'],
  ['sine', 'Sine', 'The first harmonic alone'],
];

// the labels of the side: the levels of the bars or their phases, at shares of their height
const LABELS: Record<HarmonicScale | 'phase', [number, string][]> = {
  db: [
    [0, '0 dB'],
    [0.4, '−24'],
    [0.8, '−48'],
  ],
  lin: [
    [0, '1.0'],
    [0.5, '0.5'],
    [1, '0'],
  ],
  phase: [
    [0, '+180°'],
    [0.5, '0°'],
    [1, '−180°'],
  ],
};

const dbOf = (amp: number) => 20 * Math.log10(amp);
// the height of a bar (0..1) of an amplitude
export const barLevel = (amp: number, scale: HarmonicScale) =>
  scale === 'db' ? (amp > 0 ? Math.max(0, 1 - dbOf(amp) / FLOOR_DB) : 0) : Math.min(1, amp);
// the amplitude a bar dragged to a height (0..1) sets
export const ampOfLevel = (level: number, scale: HarmonicScale) =>
  scale === 'db' ? (level < 0.03 ? 0 : 10 ** ((level * 60 - 60) / 20)) : level < 0.01 ? 0 : level;
// the phase a bar dragged to a share of the height sets (the top +180°)
export const phaseOfLevel = (share: number) => (0.5 - share) * 2 * Math.PI;

// what the pointer is over: a harmonic, its level and phase
export const readoutText = (k: number, amp: number, phase: number) => {
  const db = dbOf(amp);
  const level = Number.isFinite(db) ? `${db < -0.05 ? '−' : ''}${Math.abs(db).toFixed(1)} dB` : '−∞ dB';
  return `H${k}   ${level}   ${Math.round((phase * 180) / Math.PI)}°`;
};

export const aboveText = (range: number, db: number) =>
  `Above ${range}: ${db < -0.5 ? '−' : ''}${Math.abs(Math.round(db))} dB`;

const copyHarmonics = (from: Harmonics, to: Harmonics) => {
  to.amp.set(from.amp);
  to.phase.set(from.phase);
};

// Clear above, while the harmonics over the range hold more than ABOVE_DB of the frame (a render as that changes)
const ClearAbove = ({
  $shown,
  range,
  onClear,
}: {
  $shown: BehaviorSubject<boolean>;
  range: number;
  onClear: () => void;
}) =>
  useBehaviorSubject($shown) ? (
    <StripGroup role='group' aria-label='Clear above'>
      <SwitchKeys aria-label='Clear the harmonics above'>
        <ActionKey
          name={`Clear above ${range}`}
          label='CLEAR ABOVE'
          hint={`The harmonics over ${range} hold this share of the frame; their bars are off the panel (All shows them). Clear above sets them to 0`}
          onClick={onClear}
        />
      </SwitchKeys>
    </StripGroup>
  ) : null;

interface Stroke {
  at: StrokeAt;
  work: Float32Array<ArrayBuffer> | null;
  // the px and the share of the height of the last point (Line: of the first)
  x: number;
  y: number;
}

// the harmonics of the frame shown: bars of their levels (dB or linear) or phases, a range of them or All on an axis
// of octaves, of the harmonics of a frame of FRAME_SIZE whatever its size (a stroke brings it to that size: the bars
// stay under the pointer); a drag across the bars sets them (Line: a straight slope), the frame its inverse FFT at
// every move; the bars, the axis and the readout on canvases
export const HarmonicsPanel = () => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const table = useBehaviorSubject(osc.$waveTable);
  const current = useBehaviorSubject(model.$current);
  const mode = useBehaviorSubject(model.$harmonicMode);
  const scale = useBehaviorSubject(model.$harmonicScale);
  const range = useBehaviorSubject(model.$range);
  const [ref, [measured]] = useElementSize<HTMLDivElement>();
  // (before it is laid out: as wide as most)
  const width = Math.max(1, Math.floor(measured || UNMEASURED));
  const { canvas: bars, begin: beginBars } = useCanvas(width, BARS_HEIGHT);
  const { canvas: ticks, begin: beginTicks } = useCanvas(width, TICKS_HEIGHT);
  const { canvas: info, begin: beginInfo } = useCanvas(INFO_WIDTH, INFO_HEIGHT);
  const [trackPointer] = React.useState(singlePointerTracker);
  // the harmonics of the frame shown (worked out as it is drawn), those of a stroke and what it started from
  const [spectra] = React.useState(() => ({
    shown: createHarmonics(),
    stroke: createHarmonics(),
    origin: createHarmonics(),
  }));
  const levels = React.useMemo(() => new Float32Array(width), [width]);
  const hover = React.useRef<number | null>(null);
  // the share of the energy of the frame above the range (dB; none on All), and whether Clear above shows
  const above = React.useRef(-Infinity);
  const [$aboveShown] = React.useState(() => new BehaviorSubject(false));
  const $frame = table[Math.min(current, table.length - 1)];
  const axisOf = React.useCallback(() => harmonicAxis(range, FRAME_HARMONICS, width), [range, width]);

  const drawInfo = React.useCallback(() => {
    const context = beginInfo();
    if (!context) return;
    const { amp, phase } = spectra.shown;
    const k = hover.current;
    let text = '';
    if (k !== null) text = readoutText(k, amp[k], phase[k]);
    else if (range !== 'all' && above.current > ABOVE_DB) text = aboveText(range, above.current);
    context.font = FONT;
    context.textBaseline = 'middle';
    context.textAlign = 'right';
    context.fillStyle = colors.primaryDarkHighContrast;
    context.fillText(text || 'Drag across the bars · Line: a straight slope', INFO_WIDTH, INFO_HEIGHT / 2);
  }, [beginInfo, spectra, range]);

  const draw = React.useCallback(() => {
    const context = beginBars();
    if (!context) return;
    const { amp, phase } = spectra.shown;
    // (those of its copy of FRAME_SIZE a stroke works on)
    fullHarmonics($frame.value, spectra.shown);
    above.current = range === 'all' ? -Infinity : energyAboveDb(amp, FRAME_HARMONICS, range);
    const shown = above.current > ABOVE_DB;
    if ($aboveShown.value !== shown) $aboveShown.next(shown);
    const axis = axisOf();
    const pale = colors.primaryDarkMediumContrast;
    if (mode === 'phase') {
      context.fillStyle = pale;
      context.fillRect(0, BARS_HEIGHT / 2, width, 1);
      for (let k = 1; k <= axis.count; k++) {
        const x0 = axis.x0(k);
        const w = Math.max(1, axis.x1(k) - x0 - (range === 'all' ? 0 : 1));
        const h = (phase[k] / Math.PI) * (BARS_HEIGHT / 2);
        context.fillStyle = dbOf(amp[k]) < FLOOR_DB ? pale : colors.secondAccent;
        context.fillRect(x0, Math.min(BARS_HEIGHT / 2, BARS_HEIGHT / 2 - h), w, Math.max(1, Math.abs(h)));
      }
    } else if (range === 'all') {
      barColumns(axis, (k) => (amp[k] > SILENT ? Math.max(barLevel(amp[k], scale), 0.01) : 0), levels);
      context.fillStyle = colors.accent;
      for (let x = 0; x < width; x++) {
        const level = levels[x];
        if (level <= 0) continue;
        context.fillStyle = level <= 0.01 ? pale : colors.accent;
        context.fillRect(x, BARS_HEIGHT * (1 - level), 1, BARS_HEIGHT * level);
      }
    } else {
      for (let k = 1; k <= axis.count; k++) {
        if (!(amp[k] > SILENT)) continue;
        const level = barLevel(amp[k], scale);
        const x0 = axis.x0(k);
        const w = Math.max(1, axis.x1(k) - x0 - 1);
        context.fillStyle = level > 0 ? colors.accent : pale;
        const h = Math.max(2, BARS_HEIGHT * level);
        context.fillRect(x0, BARS_HEIGHT - h, w, h);
      }
    }
    drawInfo();
  }, [beginBars, spectra, $frame, axisOf, mode, range, scale, width, levels, drawInfo, $aboveShown]);

  useDrawOn($frame, draw);

  // the numbers of the harmonics under the bars
  React.useEffect(() => {
    const context = beginTicks();
    if (!context) return;
    const axis = axisOf();
    context.font = FONT;
    context.textBaseline = 'middle';
    context.fillStyle = colors.primaryDarkHighContrast;
    axisLabels(range, axis).forEach((k, j, all) => {
      const x = (axis.x0(k) + axis.x1(k)) / 2;
      context.textAlign = j === 0 ? 'left' : j === all.length - 1 ? 'right' : 'center';
      context.fillText(String(k), j === 0 ? 0 : j === all.length - 1 ? width : x, TICKS_HEIGHT / 2);
    });
  }, [beginTicks, axisOf, range, width]);

  // the harmonics between two points of the pointer set to a line of their levels between them (at their middles)
  const setBetween = (axis: HarmonicAxis, xa: number, ya: number, xb: number, yb: number) => {
    const { amp, phase } = spectra.stroke;
    const [left, right] = xa <= xb ? [xa, xb] : [xb, xa];
    const from = harmonicsAt(axis, Math.max(0, left))[0];
    const to = harmonicsAt(axis, Math.min(width - 0.01, right))[1];
    for (let k = from; k <= to; k++) {
      const middle = (axis.x0(k) + axis.x1(k)) / 2;
      const t = xb === xa ? 1 : Math.max(0, Math.min(1, (middle - xa) / (xb - xa)));
      const share = ya + (yb - ya) * t;
      if (mode === 'phase') phase[k] = phaseOfLevel(share);
      else amp[k] = ampOfLevel(1 - share, scale);
    }
  };

  const apply = (stroke: Stroke, x: number, y: number) => {
    const axis = axisOf();
    if (!stroke.work) {
      stroke.work = actions.beginStroke(stroke.at);
      if (!stroke.work) return;
      featureUsed('wavetable_editor', 'harmonics');
    }
    if (model.$tool.value === 'line') {
      copyHarmonics(spectra.origin, spectra.stroke);
      setBetween(axis, stroke.x, stroke.y, x, y);
    } else {
      setBetween(axis, stroke.x, stroke.y, x, y);
      stroke.x = x;
      stroke.y = y;
    }
    frameOf(spectra.stroke, Infinity, stroke.work);
    actions.strokeMoved(stroke.work);
  };

  const pointOf = (e: { clientX: number; clientY: number }, box: DOMRect): [number, number] => [
    Math.max(0, Math.min(width - 0.01, ((e.clientX - box.left) / (box.width || width)) * width)),
    Math.max(0, Math.min(1, (e.clientY - box.top) / (box.height || BARS_HEIGHT))),
  ];

  const labels = LABELS[mode === 'phase' ? 'phase' : scale];
  return (
    <Row style={{ height: HARMONICS_ROW }}>
      <Scale>
        <Labels>
          {labels.map(([share, label]) => (
            <span key={label} style={{ top: `${share * 100}%` }}>
              {label}
            </span>
          ))}
        </Labels>
      </Scale>
      <Screen>
        <Header>
          <StripGroup role='group' aria-label='View'>
            <SwitchKeys aria-label='Harmonics show'>
              {(['amp', 'phase'] as HarmonicMode[]).map((id) => (
                <SwitchKey
                  key={id}
                  name={id === 'amp' ? 'Levels' : 'Phases'}
                  label={id === 'amp' ? 'AMP' : 'PHASE'}
                  hint={id === 'amp' ? 'The level of each harmonic' : 'The phase of each harmonic'}
                  on={mode === id}
                  onChange={() => actions.setHarmonicMode(id)}
                />
              ))}
            </SwitchKeys>
            <SwitchKeys
              aria-label='Scale of the levels'
              disabled={mode === 'phase'}
              disabledHint='The scale of the levels, under AMP'
            >
              {(['db', 'lin'] as HarmonicScale[]).map((id) => (
                <SwitchKey
                  key={id}
                  name={id === 'db' ? 'Decibels' : 'Linear'}
                  label={id === 'db' ? 'dB' : 'LIN'}
                  on={scale === id}
                  onChange={() => actions.setHarmonicScale(id)}
                />
              ))}
            </SwitchKeys>
            <SwitchKeys aria-label='Harmonics shown'>
              {RANGES.map((id) => (
                <SwitchKey
                  key={id}
                  name={id === 'all' ? 'All' : `Harmonics 1–${id}`}
                  label={id === 'all' ? 'ALL' : String(id)}
                  hint={
                    id === 'all'
                      ? 'Every harmonic of the frame on an octave axis (1023 in the synth)'
                      : undefined
                  }
                  on={range === id}
                  onChange={() => actions.setRange(id)}
                />
              ))}
            </SwitchKeys>
          </StripGroup>
          <StripGroup role='group' aria-label='Spectra'>
            <SwitchKeys aria-label='Spectra into the frame'>
              {SPECTRA.map(([id, label, hint]) => (
                <ActionKey
                  key={id}
                  name={label}
                  label={label}
                  hint={hint}
                  onClick={() => actions.quickSpectrum(id)}
                />
              ))}
            </SwitchKeys>
          </StripGroup>
          <Spacer />
          <Info {...info} aria-hidden style={{ width: INFO_WIDTH, height: INFO_HEIGHT }} />
          {range !== 'all' && (
            <ClearAbove $shown={$aboveShown} range={range} onClear={() => actions.clearAbove(range)} />
          )}
        </Header>
        <Bars
          ref={ref}
          aria-label='Harmonics of the frame'
          onPointerDown={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const [x, y] = pointOf(e, box);
            fullHarmonics($frame.value, spectra.origin);
            copyHarmonics(spectra.origin, spectra.stroke);
            const stroke: Stroke = { at: actions.pressStroke(), work: null, x, y };
            const started = trackPointer(
              e,
              (move) => apply(stroke, ...pointOf(move, box)),
              () => actions.endStroke(stroke.work, true)
            );
            if (!started) return;
            apply(stroke, x, y);
          }}
          onPointerMove={(e) => {
            const axis = axisOf();
            const [x] = pointOf(e, e.currentTarget.getBoundingClientRect());
            const k = axis.at(x);
            if (hover.current === k) return;
            hover.current = k;
            scheduleDraw(drawInfo);
          }}
          onPointerLeave={() => {
            hover.current = null;
            scheduleDraw(drawInfo);
          }}
        >
          <canvas {...bars} style={{ width, height: BARS_HEIGHT }} />
        </Bars>
        <Ticks {...ticks} style={{ width, height: TICKS_HEIGHT }} />
      </Screen>
    </Row>
  );
};
