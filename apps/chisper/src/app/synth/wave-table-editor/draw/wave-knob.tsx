import { useBehaviorSubject } from '@chisper/rxjs-react';
import { Handle } from '@chisper/ui-kit';
import { useOscillatorContext } from '../../oscillator/hooks';
import { useTableEditor } from '../modules/table-editor';

// the frame shown (where it plays alone): turned, that frame alone is selected
export const WaveKnob = () => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const count = useBehaviorSubject(osc.$waveTable).length;
  const current = useBehaviorSubject(model.$current);
  return (
    <Handle
      min={0}
      max={Math.max(1, count - 1)}
      value={current}
      disabled={count < 2}
      onChange={(value) => {
        const index = Math.max(0, Math.min(count - 1, Math.round(value)));
        if (index !== model.$current.value) actions.select([index], index, index);
      }}
      label='Wave'
      name='Wave frame'
      precision={1}
      formatValue={(value) => `${Math.round(value) + 1}`}
    />
  );
};
