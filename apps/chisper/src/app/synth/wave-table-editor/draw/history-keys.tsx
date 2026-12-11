import { AiOutlineRedo, AiOutlineUndo } from 'react-icons/ai';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { ActionKey, SwitchKeys } from '@chisper/ui-kit';
import { EDIT_KEYS, StripGroup } from '../../../common/components';
import { useOscillatorContext } from '../../oscillator/hooks';
import { useTableEditor } from '../modules/table-editor';

// the undo of the table, as the group of the strip of the roll (both tabs of the editor)
export const HistoryKeys = () => {
  const [osc] = useOscillatorContext();
  const [, actions] = useTableEditor();
  const { past, future } = useBehaviorSubject(osc.$history);
  return (
    <StripGroup role='group' aria-label='History'>
      <SwitchKeys aria-label='Undo and redo'>
        <ActionKey
          name='Undo'
          icon={<AiOutlineUndo />}
          hint={EDIT_KEYS.undo}
          disabled={past.length === 0}
          onClick={actions.undo}
        />
        <ActionKey
          name='Redo'
          icon={<AiOutlineRedo />}
          hint={EDIT_KEYS.redo}
          disabled={future.length === 0}
          onClick={actions.redo}
        />
      </SwitchKeys>
    </StripGroup>
  );
};
