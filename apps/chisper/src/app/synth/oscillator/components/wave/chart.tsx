import React from 'react';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { HandleModulation, LineChart, LiveKnob, theme, useLiveDraw, useLiveLine } from '@chisper/ui-kit';
import { useBehaviorSubject, useBehaviorSubjectField, useObservable } from '@chisper/rxjs-react';
import { warp as warpMap } from '@chisper/math';
import {
  crossfadeFrames,
  morphedFrame,
  playedFrame,
  playedFrames,
} from '../../../common/wavetable/wavetable-frames';
import { useOscillatorContext, useOtherOscillator } from '../../hooks';
import { PhaseOverlay } from './phase-overlay';
import { UnisonOverlay, UnisonView } from './unison-overlay';
import { DrawnWave, periodX, usePeriodLine } from './period';

const PADDING: [number, number] = [-1, 2];
const DOMAIN_Y: [number, number] = [1, -1];
// the wave and its fill (the period line closed along the middle)
const LINE = { stroke: theme.colors.accent, width: 2, fill: 'closed', fillOpacity: 0.3 } as const;

type Table = BehaviorSubject<ArrayLike<number>>[];

// frame e of those played (as $playedWave and the voices): of an expanded table (a morph) the crossfade of two of
// its frames (into `out`)
const playedAt = (table: Table, morph: boolean, e: number, out: { current: Float64Array }) => {
  if (playedFrames(table.length, morph) === table.length) return table[e]?.value ?? [];
  const { frame, share } = morphedFrame(e, table.length);
  const a = table[frame].value;
  if (share === 0) return a;
  const b = table[frame + 1].value;
  const length = Math.min(a.length, b.length);
  if (out.current.length !== length) out.current = new Float64Array(length);
  return crossfadeFrames(a, b, share, out.current);
};

interface LineProps {
  // the wave at the knob ($playedWave), the frames of the table and its morph
  wave: ArrayLike<number>;
  table: Table;
  morph: boolean;
  // the mode of the Warp (an index of WARP_MODES)
  mode: number;
  // the Wave knob (the position in frames), the Warp knob
  knobs: LiveKnob[];
  active: boolean;
  // the wave drawn: the phase overlay follows it
  $drawn: BehaviorSubject<DrawnWave | null>;
  // PD of the other oscillator: its frame as it plays it (through its own warp) and its pitch over this one's (null:
  // none to read, the frame as it is)
  pd: PdSource | null;
}

interface PdSource {
  wave: ArrayLike<number>;
  ratio: number;
}

// the wave at the position on a canvas over the chart, read through the Warp as the voices read it, also where the
// routes of the knobs move them (the frame worked out every frame, without a render: useLiveDraw; drawn again only
// once the frame played or the warp changes)
const WaveLine = ({ wave, table, morph, mode, knobs, active, $drawn, pd }: LineProps) => {
  const [canvas, drawLine] = useLiveLine(LINE, 'wave-line');
  const line = usePeriodLine();
  const crossfade = React.useRef(new Float64Array(0));
  const warped = React.useRef(new Float64Array(0));
  const base = knobs[0].value;
  const draw = React.useMemo(() => {
    // the frame drawn (-1: the wave at the knob) and the warp it was drawn at: a move of the routes within a frame
    // and at the same warp draws nothing
    let [drawnFrame, drawnWarp] = [NaN, NaN];
    return ([position, knob]: number[]) => {
      const frames = playedFrames(table.length, morph);
      const frame = position === base ? -1 : playedFrame(frames > 1 ? position / (frames - 1) : 0, frames);
      if (frame === drawnFrame && knob === drawnWarp) return;
      [drawnFrame, drawnWarp] = [frame, knob];
      const played = frame === -1 ? wave : playedAt(table, morph, frame, crossfade);
      if (warped.current.length !== played.length) warped.current = new Float64Array(played.length);
      const drawn =
        mode === warpMap.WARP_PD_OSC
          ? warpMap.pdFrame(played, pd?.wave ?? [], pd?.ratio ?? 1, knob, warped.current)
          : warpMap.warpFrame(played, mode, knob, warped.current);
      const count = line.points(drawn);
      drawLine(count, line.xs, line.ys, line.x, line.y);
      $drawn.next({ wave: drawn, line, count });
    };
  }, [base, wave, table, morph, mode, line, drawLine, $drawn, pd]);
  useLiveDraw(knobs, draw, active);
  return canvas;
};

const HIDDEN = of(false);
const NO_UNISON: UnisonView = { $visible: HIDDEN };
// (no other oscillator: its values none)
const NO_WAVE: number[] = [];
const NO_WAVES = of(NO_WAVE);
const NONE = { $active: new BehaviorSubject(false), $zero: new BehaviorSubject(0) };

// what PD of the oscillator reads, while its mode is PD: the frame the other oscillator plays (through its own warp,
// at its knob) and its pitch over this one's (Oct, Semi, Fine: the detune of their params); none while the other one
// is off, or reads this one in turn and is the second (PD of each other: the second reads the first, the first plays
// as Off)
const usePdSource = (mode: number): PdSource | null => {
  const [{ $params }] = useOscillatorContext();
  const other = useOtherOscillator();
  const model = mode === warpMap.WARP_PD_OSC ? other?.oscillator[0] : undefined;
  const wave = useObservable(model ? model.$playedWave : NO_WAVES, NO_WAVE);
  const active = useBehaviorSubject(model?.$active ?? NONE.$active);
  const otherMode = useBehaviorSubject(model?.$warpMode ?? NONE.$zero);
  const otherWarp = useBehaviorSubject(model?.$warp ?? NONE.$zero);
  const detune = useBehaviorSubjectField($params, 'detune');
  // (none: its own, not read)
  const otherDetune = useBehaviorSubjectField(model?.$params ?? $params, 'detune');
  const secondReadsFirst = otherMode === warpMap.WARP_PD_OSC && !other?.first;
  return React.useMemo(() => {
    if (!model || !active || secondReadsFirst) return null;
    return {
      wave: warpMap.warpFrame(wave, otherMode, otherWarp, new Float64Array(wave.length)),
      ratio: 2 ** ((otherDetune - detune) / 1200),
    };
  }, [model, active, secondReadsFirst, wave, otherMode, otherWarp, detune, otherDetune]);
};

interface Props {
  // Phase or Phase rand is dragged: show them over the wave
  $phaseVisible?: Observable<boolean>;
  // the routes of the Wave knob and of the Warp knob
  modulations?: HandleModulation[];
  warpModulations?: HandleModulation[];
  // Detune or Blend is turned: the voices of the unison over the wave, where the routes of those knobs move them
  unison?: UnisonView;
}

// the wave the position plays (one frame of those played) through the Warp; while the routes of the Wave or the
// Warp knob sound, the wave where they move them
export const Chart = ({
  $phaseVisible = HIDDEN,
  modulations,
  warpModulations,
  unison = NO_UNISON,
}: Props) => {
  const [{ $playedWave, $waveTable, $morph, $position, $active, $warpMode, $warp }] = useOscillatorContext();
  const mode = useBehaviorSubject($warpMode);
  const warp = useBehaviorSubject($warp);
  const wave = useObservable($playedWave, []);
  const table = useBehaviorSubject($waveTable);
  const morph = useBehaviorSubject($morph);
  const frames = playedFrames(table.length, morph);
  const position = useBehaviorSubject($position);
  const active = useBehaviorSubject($active);
  const $drawn = React.useMemo(() => new BehaviorSubject<DrawnWave | null>(null), []);
  const pd = usePdSource(mode);
  const knobs = [
    { value: position, min: 0, max: Math.max(0, frames - 1), modulations },
    // (Off: no routes, it draws the frame as it is; the routes through the one-pole the voices read them through,
    // none of Sync)
    {
      value: warp,
      min: 0,
      max: 1,
      modulations: mode === 0 ? undefined : warpModulations,
      smoothing: warpMap.warpSmoothing(mode),
    },
  ];
  return (
    <LineChart
      padding={PADDING}
      domainX={[periodX(0, wave.length), periodX(1, wave.length)]}
      domainY={DOMAIN_Y}
      overlay={
        <>
          <WaveLine
            wave={wave}
            table={table}
            morph={morph}
            mode={mode}
            knobs={knobs}
            active={active}
            $drawn={$drawn}
            pd={pd}
          />
          <PhaseOverlay length={wave.length} $drawn={$drawn} $visible={$phaseVisible} />
          <UnisonOverlay {...unison} />
        </>
      }
    />
  );
};
