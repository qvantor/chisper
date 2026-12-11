import React from 'react';
import { styled } from 'styled-components';
import { number } from '@chisper/math';
import {
  AnchorIcon,
  formatTime,
  Handle,
  SampleHoldIcon,
  Section,
  Select,
  SineIcon,
  SwitchKey,
  SwitchKeys,
} from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import {
  DIVISION_MAX,
  DIVISION_OFF,
  divisionSeconds,
  isLfoKnob,
  LFO_DEFAULTS,
  LfoId,
  LfoKnob,
  LFOS,
  TEMPO_DIVISIONS,
  TIME_DIVISIONS,
} from '@chisper/preset-schema';
import { NoteValueKeys } from '../../../common/components';
import { useLfos } from '../../common/modules';
import {
  DIVISION_KEYS,
  isSampleAndHold,
  LFO_KNOB_DEFS,
  lfoDivision,
  LfoParams,
  lfoPeriodOf,
  LfoTimeKnob,
  rateKnobSteps,
} from '../../common/modules/lfos';
import { stepShare } from '../../common/lfo/lfo-curve';
import { useKnobModulation } from '../../modulation/use-knob-modulation';
import { useStepTravel, useTempo } from '../../modulation/step-travel';
import { SourceTabs } from '../../modulation/source-tabs';
import { CUSTOM_SHAPE, LFO_MODE_OPTIONS, LFO_SHAPE_OPTIONS, shapeOptionOf } from '../lfo-shapes';
import { LfoChart } from './lfo-chart';

// the shapes by category; points of its own that are none of them show as Custom, not chosen
const SHAPES = LFO_SHAPE_OPTIONS.map(({ id, name, group }) => ({ name, value: id, group }));
const SHAPES_CUSTOM = [...SHAPES, { name: 'Custom', value: CUSTOM_SHAPE, disabled: true }];

// the chart takes what the controls leave
const Root = styled.div`
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
`;

// the keys LFO and S&H, the shape (none of S&H), the mode and the keys of the tempo; the mode as wide as its names at
// least (a phone: the shape takes what is left)
const Row = styled.div<{ $random: boolean }>`
  flex: none;
  display: grid;
  grid-template-columns: ${({ $random }) =>
    $random ? 'auto minmax(0, 1fr) auto' : 'auto minmax(0, 3fr) minmax(min-content, 2fr) auto'};
  gap: 5px;
`;

const Knobs = styled.div`
  flex: none;
  display: flex;
  justify-content: space-between;
`;

// the knobs of an LFO in the units of their params (seconds; Rate goes by the frequency, right faster, and shows
// the period), each a target of the envelopes and the velocity
const KNOBS: Record<
  LfoKnob,
  Pick<
    React.ComponentProps<typeof Handle>,
    'min' | 'max' | 'mode' | 'precision' | 'formatValue' | 'label' | 'name' | 'wrap'
  >
> = {
  rate: {
    ...LFO_KNOB_DEFS.rate,
    name: 'LFO period',
    formatValue: (frequency) => formatTime(1 / frequency),
  },
  delay: { ...LFO_KNOB_DEFS.delay, formatValue: formatTime },
  rise: { ...LFO_KNOB_DEFS.rise, formatValue: formatTime },
  smooth: { ...LFO_KNOB_DEFS.smooth, formatValue: formatTime },
  phase: {
    ...LFO_KNOB_DEFS.phase,
    formatValue: (phase) => `${Math.round(phase * 360)}°`,
  },
};

// S&H: Smooth is the share of the cycle its glide takes (the share of the travel of the knob)
const formatStepShare = (smooth: number) => number.percent(stepShare(smooth));

// the routes of Phase move it around the cycle (past 360° to 0°); in Env it is a place on the pass, as the cores take
// it: 360° is 0, the routes within 0..1
const PHASE_ON_PASS = (share: number) => share;
const phaseTravel = (
  env: boolean,
  value: number
): Pick<React.ComponentProps<typeof Handle>, 'wrap' | 'modTravel'> =>
  env ? { modTravel: { position: value % 1, travel: PHASE_ON_PASS } } : { wrap: true };

// in BPM Rate, Delay and Rise step through divisions (indexes into TEMPO_DIVISIONS): Rate right faster, by TRIP
// and DOT, those of its steps at the tempo (`rateSteps`: as long as LFO_RATE_MIN at least), the times right longer
// from Off; the default 1/4 and Off
const isTimeKnob = (knob: LfoKnob): knob is LfoTimeKnob => knob in DIVISION_KEYS;
const stepsOf = (knob: LfoKnob, { bpm }: LfoParams, rateSteps: number[]) =>
  !bpm || !isTimeKnob(knob) ? undefined : knob === 'rate' ? rateSteps : TIME_DIVISIONS;
const formatDivision = (division: number) => TEMPO_DIVISIONS[division]?.id ?? '';
const DIVISION_DEFAULTS: Record<LfoTimeKnob, number> = {
  rate: LFO_DEFAULTS.div,
  delay: DIVISION_OFF,
  rise: DIVISION_OFF,
};

// a division in the units of its knob at a tempo, as the LFO plays it (lfoSeconds): Rate the frequency, Delay and
// Rise seconds
const rateOf = (division: number, bpm: number) => 1 / divisionSeconds(division, bpm);
const DIVISION_VALUES: Record<LfoTimeKnob, (division: number, bpm: number) => number> = {
  rate: rateOf,
  delay: divisionSeconds,
  rise: divisionSeconds,
};

// a time knob in BPM: a division of `steps`; its routes move it in the units of HZ, their arc and mark on its steps
// at the tempo
const LfoDivisionHandle = ({
  id,
  knob,
  value,
  steps,
}: {
  id: LfoId;
  knob: LfoTimeKnob;
  value: number;
  steps: number[];
}) => {
  const [, { setDivision }] = useLfos();
  const target = `${id}.${knob}`;
  const modulation = useKnobModulation(target);
  const modTravel = useStepTravel(target, steps, value, DIVISION_VALUES[knob]);
  return (
    <Handle
      label={KNOBS[knob].label}
      name={KNOBS[knob].name}
      min={0}
      max={DIVISION_MAX}
      step={steps}
      precision={1}
      value={value}
      formatValue={formatDivision}
      defaultValue={DIVISION_DEFAULTS[knob]}
      onChange={(division) => setDivision(id, knob, division)}
      modTravel={modTravel}
      {...modulation}
    />
  );
};

// memoized: a drag of a point of the chart renders the section on every move, not its knobs. In BPM (`steps`) a time
// knob is a division of them; Phase in Env (`env`) a place on the pass; Smooth of S&H (`random`) a share of the cycle
const LfoKnobHandle = React.memo(
  ({
    id,
    knob,
    value,
    steps,
    env,
    random,
  }: {
    id: LfoId;
    knob: LfoKnob;
    value: number;
    steps?: number[];
    env: boolean;
    random: boolean;
  }) => {
    const [, { setLfoValue }] = useLfos();
    const modulation = useKnobModulation(`${id}.${knob}`);
    const rate = knob === 'rate';
    if (steps && isTimeKnob(knob))
      return <LfoDivisionHandle id={id} knob={knob} value={value} steps={steps} />;
    return (
      <Handle
        {...KNOBS[knob]}
        value={rate ? 1 / value : value}
        defaultValue={rate ? 1 / LFO_DEFAULTS.rate : LFO_DEFAULTS[knob]}
        onChange={(next) => setLfoValue(id, knob, rate ? lfoPeriodOf(next) : next)}
        {...(knob === 'phase' && phaseTravel(env, value))}
        {...(random && { formatValue: formatStepShare })}
        {...modulation}
      />
    );
  }
);

const ANCHOR = <AnchorIcon />;
const SINE = <SineIcon />;
const SAMPLE_HOLD = <SampleHoldIcon />;

// the keys of what the LFO plays: a cycle of its shape (LFO) or a random level a cycle (S&H; LFO gives back the
// shape it had), memoized as the knobs are
const KindKeys = React.memo(({ id, random }: { id: LfoId; random: boolean }) => {
  const [, { setSampleAndHold }] = useLfos();
  return (
    <SwitchKeys aria-label='LFO or S&H' midiTarget={`${id}.sh`}>
      <SwitchKey
        icon={SINE}
        name='LFO'
        hint='A cycle of its shape, again and again'
        on={!random}
        onChange={() => setSampleAndHold(id, false)}
      />
      <SwitchKey
        icon={SAMPLE_HOLD}
        name='S&H'
        hint='Sample and hold: a random level every cycle, its own for each note'
        on={random}
        onChange={() => setSampleAndHold(id, true)}
      />
    </SwitchKeys>
  );
});

// the keys of the tempo, memoized as the knobs are
const TempoKeys = React.memo(
  ({ id, free, ...lfo }: { id: LfoId; free: boolean } & Record<'bpm' | 'host' | 'trip' | 'dot', boolean>) => {
    const [, { setBpm, setHost, setTrip, setDot }] = useLfos();
    return (
      <SwitchKeys aria-label='Tempo'>
        <SwitchKey
          label='BPM'
          name='Tempo sync'
          hint='Rate, Delay and Rise in note values'
          on={lfo.bpm}
          onChange={(on) => setBpm(id, on)}
          midiTarget={`${id}.bpm`}
        />
        <SwitchKey
          icon={ANCHOR}
          name='Anchor to the beats'
          hint='Keeps the cycle on the beats of the tempo'
          disabledHint='Only in Free mode'
          on={lfo.host}
          disabled={!free}
          onChange={(on) => setHost(id, on)}
          midiTarget={`${id}.host`}
        />
        <NoteValueKeys
          of='Rate'
          bpm={lfo.bpm}
          trip={lfo.trip}
          dot={lfo.dot}
          onTrip={(on) => setTrip(id, on)}
          onDot={(on) => setDot(id, on)}
          midiTarget={id}
        />
      </SwitchKeys>
    );
  }
);

// an LFO goes to every knob but those of the LFOs
const acceptsLfo = (target: string) => !isLfoKnob(target);

// LFO 1–4 right of ENV: their tabs (dragged onto a knob: a route), the cycle of the one shown with its points
// (edited there: a shape of its own, Custom) and the dot of the last note (S&H: its last steps), the keys LFO and S&H,
// its shape (by category: lfo-shapes.ts; none of S&H) and mode (Env: a pass from the note, a right click on a point
// of the chart loops from it), the keys of the tempo on one plate (each with a tooltip): BPM (Rate, Delay and Rise in
// divisions of the tempo), the anchor (HOST: a free one on the beats of the transport, dimmed in Retrig, where it changes nothing),
// the triplets and the dotted ones of Rate in BPM; Rate, Delay, Rise, Smooth and Phase (targets of the envelopes and
// the velocity)
export const LfoSection = () => {
  const [{ $lfos, $selected }, { select, setShape, setPoints, setMode }] = useLfos();
  const lfos = useBehaviorSubject($lfos);
  const id = useBehaviorSubject($selected);
  const lfo = lfos[id];
  const tempo = useTempo();
  // the steps of Rate at the tempo, right faster (the same steps: the same array, the knob is memoized)
  const rateSteps = rateKnobSteps(lfo, tempo);
  const shape = shapeOptionOf(lfo);
  // (S&H plays Env as Retrig)
  const random = isSampleAndHold(lfo);
  // a shape of the LFO, or the points of one of the list
  const chooseShape = (value: string) => {
    const option = LFO_SHAPE_OPTIONS.find((option) => option.id === value);
    if (!option) return;
    if ('points' in option) setPoints(id, option.points);
    else setShape(id, option.shape);
  };
  return (
    <Section
      plain
      name={<SourceTabs label='LFOs' sources={LFOS} shown={id} onSelect={select} accepts={acceptsLfo} />}
    >
      <Root>
        <LfoChart id={id} lfo={lfo} onPointsChange={(points, loop) => setPoints(id, points, loop)} />
        <Row $random={random}>
          <KindKeys id={id} random={random} />
          {!random && (
            <Select
              value={shape}
              options={shape === CUSTOM_SHAPE ? SHAPES_CUSTOM : SHAPES}
              onChange={chooseShape}
              midiTarget={`${id}.shape`}
            />
          )}
          <Select
            value={lfo.mode}
            options={LFO_MODE_OPTIONS}
            onChange={(mode) => setMode(id, mode)}
            midiTarget={`${id}.mode`}
          />
          <TempoKeys
            id={id}
            free={lfo.mode === 'free'}
            bpm={lfo.bpm}
            host={lfo.host}
            trip={lfo.trip}
            dot={lfo.dot}
          />
        </Row>
        <Knobs>
          {(Object.keys(KNOBS) as LfoKnob[]).map((knob) => {
            const steps = stepsOf(knob, lfo, rateSteps);
            // Rate the division it plays at the tempo (its own may be shorter there)
            const value =
              steps && isTimeKnob(knob)
                ? knob === 'rate'
                  ? lfoDivision(lfo, tempo)
                  : lfo[DIVISION_KEYS[knob]]
                : lfo[knob];
            return (
              <LfoKnobHandle
                key={knob}
                id={id}
                knob={knob}
                value={value}
                steps={steps}
                env={knob === 'phase' && lfo.mode === 'env' && !random}
                random={knob === 'smooth' && random}
              />
            );
          })}
        </Knobs>
      </Root>
    </Section>
  );
};
