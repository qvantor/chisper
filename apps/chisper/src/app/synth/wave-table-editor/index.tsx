import { useBehaviorSubject } from '@chisper/rxjs-react';
import { styled } from 'styled-components';
import AudiofileWavetable from './audiofile-wavetable';
import { DrawEditor } from './draw';
import { useTableEditor } from './modules/table-editor';

const Root = styled.div`
  flex: 1 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

// the tab chosen in the bar of the window: drawing the frames, or a table made of an audio file (which opens it in
// Draw)
export default () => {
  const [model, actions] = useTableEditor();
  const tab = useBehaviorSubject(model.$tab);
  return (
    <Root>
      {tab === 'draw' ? <DrawEditor /> : <AudiofileWavetable onWavetable={() => actions.setTab('draw')} />}
    </Root>
  );
};
