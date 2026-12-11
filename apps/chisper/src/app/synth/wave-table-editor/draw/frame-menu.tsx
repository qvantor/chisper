import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { MenuPanel } from '@chisper/ui-kit';
import { Bar, ChoiceKeys, GroupLabel, Key, Spacer } from '../../../common/components';
import { useOscillatorContext } from '../../oscillator/hooks';
import { MAX_FRAMES } from '../../common/wavetable/wavetable-mipmap';
import { runsText, useTableEditor } from '../modules/table-editor';
import { LabeledLine, MenuItem, MenuLine, Note, Stepper } from './parts';

const SIZES = [8, 16, 32, 64, 128, 256].map((size) => ({ value: size, label: size }));

const Column = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px;
`;

// the sizes of a table, across the menu
const Sizes = styled.div`
  & > [role='radiogroup'] {
    height: 28px;
  }

  & [role='radio'] {
    letter-spacing: 0;
  }
`;

// the title of a menu of frames: one, a run, or a count
export const framesTitle = (selected: readonly number[]) => {
  if (selected.length === 1) return `Frame ${selected[0] + 1}`;
  const run = selected[selected.length - 1] - selected[0] === selected.length - 1;
  return run ? `Frames ${runsText(selected)}` : `${selected.length} frames`;
};

interface ResizeProps {
  before: number;
  count: number;
  setCount: (count: number) => void;
  onDone: () => void;
}

const Resize = ({ before, count, setCount, onDone }: ResizeProps) => {
  const [, actions] = useTableEditor();
  const set = (value: number) => setCount(Math.max(1, Math.min(MAX_FRAMES, value)));
  return (
    <Column>
      <LabeledLine>
        <GroupLabel>Frames</GroupLabel>
        <Stepper
          value={count}
          min={1}
          max={MAX_FRAMES}
          onChange={set}
          name='Frames of the resized table'
          less='One frame less'
          more='One frame more'
        />
      </LabeledLine>
      <Sizes>
        <ChoiceKeys aria-label='Sizes' options={SIZES} value={count} onChange={set} />
      </Sizes>
      <Note>
        The new frames stand at even places through the table, the first and the last where they were. One
        that falls between two old frames is a spectral blend of them (the harmonics glide), as Fill makes it.
      </Note>
      <Bar>
        <Spacer />
        <Key onClick={onDone}>Cancel</Key>
        <Key
          disabled={count === before}
          onClick={() => {
            actions.resize(count);
            onDone();
          }}
        >
          Resize
        </Key>
      </Bar>
    </Column>
  );
};

// the menu of the frames selected (a right click on one, the key of the menu on the strip): Copy, Delete, Reverse
// order, Select all, Resize table…
export const FrameMenu = () => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const menu = useBehaviorSubject(model.$menu);
  const { selected } = useBehaviorSubject(model.$selection);
  const count = useBehaviorSubject(osc.$waveTable).length;
  // Resize table…: the count it would have
  const [resizing, setResizing] = React.useState<number | null>(null);
  const close = React.useCallback(() => {
    setResizing(null);
    actions.openMenu(null);
  }, [actions]);
  if (!menu) return null;
  const run = (action: () => void) => () => {
    action();
    close();
  };
  const several = selected.length > 1;
  if (resizing !== null) {
    return (
      <MenuPanel
        anchor={menu.anchor}
        onClose={close}
        name={`Resize the table: ${count} → ${resizing} frames`}
        value=''
        layout
      >
        <Resize before={count} count={resizing} setCount={setResizing} onDone={close} />
      </MenuPanel>
    );
  }
  return (
    <MenuPanel anchor={menu.anchor} onClose={close} name={framesTitle(selected)} value='' role='menu'>
      <MenuItem
        role='menuitem'
        disabled={count + selected.length > MAX_FRAMES}
        onClick={run(actions.addCopies)}
      >
        <span>Copy</span>
        <span>{several ? 'after them · ⌥ drag' : 'after it · ⌥ drag'}</span>
      </MenuItem>
      <MenuItem role='menuitem' disabled={selected.length >= count} onClick={run(actions.deleteSelected)}>
        <span>Delete</span>
        <span>⌫</span>
      </MenuItem>
      <MenuItem role='menuitem' disabled={!several} onClick={run(actions.reverseSelected)}>
        <span>Reverse order</span>
        <span>of the selected</span>
      </MenuItem>
      <MenuLine />
      <MenuItem role='menuitem' disabled={selected.length === count} onClick={run(actions.selectAll)}>
        <span>Select all</span>
        <span>⌘A</span>
      </MenuItem>
      <MenuItem role='menuitem' onClick={() => setResizing(count)}>
        <span>Resize table…</span>
        <span>{count} frames</span>
      </MenuItem>
    </MenuPanel>
  );
};
