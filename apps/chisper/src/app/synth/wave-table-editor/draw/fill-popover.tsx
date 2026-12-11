import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { ActionKey, textBold12, theme } from '@chisper/ui-kit';
import {
  Bar,
  Choice,
  ChoiceKeys,
  GroupLabel,
  Key,
  PopoverGroup,
  PopoverNote,
  SectionPopover,
  Spacer,
} from '../../../common/components';
import { useOscillatorContext } from '../../oscillator/hooks';
import { MAX_FRAMES } from '../../common/wavetable/wavetable-mipmap';
import type { FillMode } from '../table/table-ops';
import { FILL_MAX, useTableEditor } from '../modules/table-editor';
import { FillIcon } from '../icons';
import { LabeledLine, Stepper } from './parts';

// what Fill does with the frame shown (or why it can't): the first line of the card
const What = styled.div`
  ${textBold12};
  line-height: 16px;
  color: ${theme.colors.primaryDarkMediumContrast};

  &.off {
    font-weight: 400;
    color: ${theme.colors.primaryHighContrast};
  }
`;

// the keys of the mode across the card, under their label (beside it CROSSFADE had no room)
const Modes = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;

  & > [role='radiogroup'] {
    height: 28px;
  }
`;

const MODES: [FillMode, string, string][] = [
  ['spectral', 'Spectral', 'The harmonics glide from frame to frame'],
  ['cross', 'Crossfade', 'Each sample in a line from frame to frame'],
  ['copies', 'Copies', 'Copies of this frame after it, to ramp a process over them'],
];

const fillHint = (mode: FillMode, morph: boolean) =>
  mode === 'copies'
    ? 'Copies of this frame after it, all of them selected: Process › With amount then ramps a Fold, a Drive, a Low pass or a Tilt over them, and one drawn frame becomes a table that moves.'
    : morph
      ? 'Morph already crossfades between the frames as the table plays, so Fill adds spectral frames: the harmonics glide, amplitudes and phases. A frame that goes over 0 dB comes back to −0.1 dB.'
      : mode === 'spectral'
        ? 'Spectral: the harmonics glide from one frame to the other, amplitudes and phases. A frame that goes over 0 dB comes back to −0.1 dB.'
        : 'Crossfade: each sample goes in a line from one frame to the other; where the phases differ the harmonics cancel in the middle frames.';

// what Fill adds, and how: its card, then Cancel and Fill as the keys of a dialog
const FillContent = ({ onDone }: { onDone: () => void }) => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const { count, mode } = useBehaviorSubject(model.$fill);
  const current = useBehaviorSubject(model.$current);
  const length = useBehaviorSubject(osc.$waveTable).length;
  const morph = useBehaviorSubject(osc.$morph);
  const copies = mode === 'copies';
  const last = !copies && current >= length - 1;
  const full = length + count > MAX_FRAMES;
  const what = last
    ? `Frame ${current + 1} is the last: choose a frame with one after it, or Copies`
    : full
      ? length >= MAX_FRAMES
        ? `The table has ${MAX_FRAMES} frames, as many as it holds`
        : `${MAX_FRAMES - length} more frames fit in the table: fewer to add`
      : copies
        ? `Copies of frame ${current + 1} after it`
        : `Between frames ${current + 1} and ${current + 2}`;
  const off = last || full;
  const modes: Choice<FillMode>[] = MODES.map(([value, label, hint]) => ({
    value,
    label,
    disabled: value === 'cross' && morph,
    hint: value === 'cross' && morph ? 'Morph already crossfades as the table plays' : hint,
  }));
  return (
    <>
      <PopoverGroup>
        <What className={off ? 'off' : undefined}>{what}</What>
        <LabeledLine>
          <GroupLabel>Frames to add</GroupLabel>
          <Stepper
            value={count}
            min={1}
            max={FILL_MAX}
            onChange={(value) => actions.setFill({ count: value })}
            name='Frames to add'
            less='Fewer'
            more='More'
          />
        </LabeledLine>
        <Modes>
          <GroupLabel>Mode</GroupLabel>
          <ChoiceKeys
            aria-label='Fill mode'
            options={modes}
            value={mode}
            onChange={(value) => actions.setFill({ mode: value })}
          />
        </Modes>
        <PopoverNote>{fillHint(mode, morph)}</PopoverNote>
      </PopoverGroup>
      <Bar>
        <Spacer />
        <Key onClick={onDone}>Cancel</Key>
        <Key
          disabled={off}
          onClick={() => {
            actions.fill();
            onDone();
          }}
        >
          Fill
        </Key>
      </Bar>
    </>
  );
};

// Fill…, a key of the strip: frames between this one and the next, or copies of it
export const FillPopover = () => {
  const [open, setOpen] = React.useState(false);
  return (
    <SectionPopover
      title='Fill'
      width={320}
      placement='bottomLeft'
      open={open}
      onOpenChange={setOpen}
      content={<FillContent onDone={() => setOpen(false)} />}
    >
      <ActionKey
        name='Fill…'
        hint='Frames between this one and the next, spectral or crossfaded, or copies of it'
        icon={
          <>
            <FillIcon />
            FILL
          </>
        }
        expanded={open}
      />
    </SectionPopover>
  );
};
