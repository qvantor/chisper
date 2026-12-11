import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { ActionKey, Handle, theme, useCanvas } from '@chisper/ui-kit';
import {
  Bar,
  Choice,
  ChoiceKeys,
  GroupLabel,
  HeaderTabs,
  Key,
  PopoverNote,
  SectionPopover,
  Spacer,
} from '../../../common/components';
import { useOscillatorContext } from '../../oscillator/hooks';
import { AmountProcess, lowPassKeeps, OnceProcess, smoothCorner } from '../table/frame-ops';
import { AMOUNT_SPECS, Scope, useTableEditor } from '../modules/table-editor';
import { ProcessIcon } from '../icons';
import { MenuItem, MenuLine } from './parts';

const { colors } = theme;

// the room of a pane on either side of what is in it: its labels, the names of its items, its keys on one edge
const INSET = 8;

// Once | With amount: two columns of one height, a line between them
const Body = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding-top: 4px;
`;

const Pane = styled.section`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0 4px;

  & + & {
    border-left: 1px solid ${colors.primaryLowContrast};
  }

  & > ${GroupLabel}, & > .inset {
    margin-left: ${INSET * 2}px;
    margin-right: ${INSET * 2}px;
  }
`;

const Items = styled.div`
  display: flex;
  flex-direction: column;
  margin: 0 ${INSET}px;

  & ${MenuLine} {
    margin: 4px ${INSET}px;
  }
`;

// the keys of the processes as one choice across the pane, each as wide as its name and the room left shared (of
// equal widths Low pass went past its key)
const Segments = styled.div`
  & > [role='radiogroup'] {
    height: 28px;
  }

  & [role='radio'] {
    flex: 1 1 auto;
  }
`;

// what the process does: three lines kept for it (the pane doesn't move as it changes)
const About = styled(PopoverNote)`
  min-height: 48px;
`;

// the amount: the knobs, the ramp between them, what the frames get, on a plate of its own (as tall as the pane
// leaves it)
const Stage = styled.div`
  box-sizing: border-box;
  flex: 1 1 auto;
  min-height: 112px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 10px;
  border: 1px solid ${colors.primaryLowContrast};
  border-radius: ${theme.borderRadius.m};
  background: ${colors.white};
`;

const Knobs = styled.div`
  align-self: stretch;
  display: flex;
  justify-content: space-around;
  align-items: center;
`;

const StageNote = styled(PopoverNote)`
  text-align: center;
  text-wrap: balance;
`;

const RAMP_WIDTH = 120;
const RAMP_HEIGHT = 44;

type OnceItem = [OnceProcess | 'together', string, string];
const LEVEL: OnceItem[] = [['dc', 'Remove DC', 'centre on 0']];
const SHAPE: OnceItem[] = [
  ['invert', 'Invert', 'upside down'],
  ['reverse', 'Reverse', 'right to left'],
  ['shift', 'Shift ¼ cycle', 'phase +90°'],
  ['seal', 'Seal the loop', 'no jump at the end'],
];
const HARMONICS: OnceItem[] = [
  ['odd', 'Odd harmonics only', 'hollow, square-like'],
  ['even', 'Even harmonics only', 'an octave up'],
  ['fund', 'Remove fundamental', 'thin, no H1'],
  ['zero', 'Zero phases', 'same spectrum, aligned'],
  ['random', 'Random phases', 'same spectrum, spread'],
];

export const AMOUNTS: Record<
  AmountProcess,
  { label: string; about: string; text: (value: number) => string }
> = {
  fold: {
    label: 'Fold',
    about: 'Fold: the wave goes past the top and folds back (×1 to ×8): more harmonics, a buzz that moves.',
    text: (value) => `${Math.round(value)} %`,
  },
  drive: {
    label: 'Drive',
    about: 'Drive: a soft clip (tanh); the wave squarer and brighter.',
    text: (value) => `${Math.round(value)} %`,
  },
  smooth: {
    label: 'Smooth',
    about: 'Smooth: the highs roll off from harmonic N, 12 dB an octave: softer, nothing cut off.',
    text: (value) => (value <= 0 ? 'Off' : `H${smoothCorner(value)}`),
  },
  lowpass: {
    label: 'Low pass',
    about: 'Low pass: the harmonics over N set to 0, a filter sweep baked into the frames.',
    text: (value) => `H${lowPassKeeps(value)}`,
  },
  tilt: {
    label: 'Tilt',
    about: 'Tilt: each octave up louder or quieter by this many dB, the peak kept.',
    text: (value) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} dB/oct`,
  },
};

// the line of an amount from the first frame to the last
const Ramp = ({ from, to, min, max }: { from: number; to: number; min: number; max: number }) => {
  const { canvas, begin } = useCanvas(RAMP_WIDTH, RAMP_HEIGHT);
  React.useEffect(() => {
    const context = begin();
    if (!context) return;
    const y = (value: number) => RAMP_HEIGHT - 4 - ((value - min) / (max - min)) * (RAMP_HEIGHT - 8);
    context.strokeStyle = colors.primaryLowContrast;
    context.lineWidth = 1;
    context.strokeRect(0.5, 0.5, RAMP_WIDTH - 1, RAMP_HEIGHT - 1);
    context.strokeStyle = colors.accent;
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(4, y(from));
    context.lineTo(RAMP_WIDTH - 4, y(to));
    context.stroke();
  }, [begin, from, to, min, max]);
  return <canvas {...canvas} aria-hidden style={{ width: RAMP_WIDTH, height: RAMP_HEIGHT }} />;
};

// Apply to, in the header: the frames every process of the card works on
const ScopeTabs = () => {
  const [model, actions] = useTableEditor();
  const scope = useBehaviorSubject(model.$scope);
  const { selected } = useBehaviorSubject(model.$selection);
  const scopes: Choice<Scope>[] = [
    { value: 'frame', label: 'This frame' },
    {
      value: 'sel',
      label: `Selection · ${selected.length}`,
      disabled: selected.length < 2,
      hint: '⇧ or ⌘ click frames in the strip to select them',
    },
    { value: 'all', label: 'All frames' },
  ];
  return <HeaderTabs aria-label='Apply to' options={scopes} value={scope} onChange={actions.setScope} />;
};

const ProcessContent = ({ onDone }: { onDone: () => void }) => {
  const [model, actions] = useTableEditor();
  const amountId = useBehaviorSubject(model.$amountId);
  const amounts = useBehaviorSubject(model.$amounts);
  // (Apply to: the frames selected, the frame shown, all of them)
  useBehaviorSubject(model.$scope);
  useBehaviorSubject(model.$selection);
  useBehaviorSubject(model.$current);
  const [osc] = useOscillatorContext();
  useBehaviorSubject(osc.$waveTable);
  const indexes = actions.scope();
  const n = indexes.length;
  const spec = AMOUNT_SPECS[amountId];
  const { label, about, text } = AMOUNTS[amountId];
  const [from, to] = amounts[amountId];
  const level: OnceItem[] =
    n > 1
      ? [
          ['normalize', 'Normalize each', 'every peak to −0.1 dB'],
          ['together', 'Normalize together', 'loudest to −0.1 dB'],
          ...LEVEL,
        ]
      : [['normalize', 'Normalize', 'peak to −0.1 dB'], ...LEVEL];
  const groups: [string, OnceItem[]][] = [
    ['Level', level],
    ['Shape', SHAPE],
    ['Harmonics', HARMONICS],
  ];
  const processes: Choice<AmountProcess>[] = (Object.keys(AMOUNTS) as AmountProcess[]).map((id) => ({
    value: id,
    label: AMOUNTS[id].label,
  }));
  const knob = (end: 0 | 1, name: string) => (
    <Handle
      min={spec.min}
      max={spec.max}
      value={amounts[amountId][end]}
      precision={1 / spec.step}
      onChange={(value) => actions.setAmount(end, Math.round(value / spec.step) * spec.step)}
      label={name}
      name={`${label} ${name.toLowerCase()}`}
      formatValue={text}
      fillFrom={spec.min < 0 ? 0 : undefined}
    />
  );
  return (
    <>
      <Body>
        <Pane>
          <GroupLabel>Once</GroupLabel>
          <Items role='menu' aria-label='Once'>
            {groups.map(([name, items], g) => (
              <React.Fragment key={name}>
                {g > 0 && <MenuLine role='separator' />}
                {items.map(([id, item, hint]) => (
                  <MenuItem
                    key={id}
                    role='menuitem'
                    onClick={() => {
                      actions.runProcess(id, item);
                      onDone();
                    }}
                  >
                    <span>{item}</span>
                    <span>{hint}</span>
                  </MenuItem>
                ))}
              </React.Fragment>
            ))}
          </Items>
        </Pane>
        <Pane>
          <GroupLabel>With amount</GroupLabel>
          <Segments className='inset'>
            <ChoiceKeys
              aria-label='Process with an amount'
              options={processes}
              value={amountId}
              onChange={actions.setAmountId}
            />
          </Segments>
          <About className='inset'>{about}</About>
          <Stage className='inset'>
            {n > 1 ? (
              <>
                <Knobs>
                  {knob(0, 'First')}
                  <Ramp from={from} to={to} min={spec.min} max={spec.max} />
                  {knob(1, 'Last')}
                </Knobs>
                <StageNote>
                  Frame {indexes[0] + 1}: {text(from)}, frame {indexes[n - 1] + 1}: {text(to)}
                  {n > 2 ? ', those between in a line' : ''}
                </StageNote>
              </>
            ) : (
              <>
                <Knobs>{knob(0, 'Amount')}</Knobs>
                <StageNote>
                  Frame {indexes[0] + 1}: {text(from)}
                </StageNote>
              </>
            )}
          </Stage>
        </Pane>
      </Body>
      {/* Apply: the process of With amount, as the keys of a dialog (the processes of Once run as they are clicked) */}
      <Bar>
        <Spacer />
        <Key onClick={onDone}>Cancel</Key>
        <Key
          onClick={() => {
            actions.runAmount(label, text);
            onDone();
          }}
        >
          {n > 1 ? `Apply to ${n} frames` : 'Apply'}
        </Key>
      </Bar>
    </>
  );
};

// Process: a change of the frames of Apply to (its tabs in the header) at once (Once), or of an amount, ramped from
// the first frame to the last
export const ProcessPopover = () => {
  const [open, setOpen] = React.useState(false);
  return (
    <SectionPopover
      title='Process'
      extra={<ScopeTabs />}
      width={640}
      placement='bottomLeft'
      open={open}
      onOpenChange={setOpen}
      content={<ProcessContent onDone={() => setOpen(false)} />}
    >
      <ActionKey
        name='Process'
        hint='A change of this frame, the selected ones or all of them: at once, or of an amount ramped over them'
        icon={
          <>
            <ProcessIcon />
            PROCESS
          </>
        }
        expanded={open}
      />
    </SectionPopover>
  );
};
