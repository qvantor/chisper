import React from 'react';
import { styled } from 'styled-components';
import { number } from '@chisper/math';
import { ActionKey, SwitchKeys } from '@chisper/ui-kit';
import { ImportIcon, RxHandle, StripGroup } from '../../../../common/components';
import { FrameStrip, STRIP_ROW } from '../../draw/frame-strip';
import { HistoryKeys } from '../../draw/history-keys';
import { Row, Screen, Side } from '../../draw/parts';
import { ToolStrip } from '../../draw/toolbar';
import { WaveKnob } from '../../draw/wave-knob';
import { useAudiofile } from '../modules';
import { FramePreview } from './frame-preview';
import { SoundScreen } from './sound-screen';

// its parts apart as those of the Draw tab
const Root = styled.div`
  flex: 1 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
`;

const StripRow = styled(Row)`
  height: ${STRIP_ROW}px;
`;

// the sound a little taller than the frame
const SoundRow = styled(Row)`
  flex: 3 1 0;
  min-height: 120px;
`;

const FrameRow = styled(Row)`
  flex: 2 1 0;
  min-height: 100px;
`;

const Knobs = styled(Side)`
  justify-content: space-around;
  padding: 6px 0;
`;

interface Props {
  // back to the drop screen, for another file
  onAnotherFile: () => void;
}

// a file cut into waves, laid out as the Draw tab: its toolbar (another file, the undo), the frames it made, the sound
// with its cuts and their knobs, the frame shown
export const AudiofileWavetable = ({ onAnotherFile }: Props) => {
  const [
    { waveSizeRange, $wavesPickersCount, pickersCountRange, $waveSize, $phase },
    { setWavesPickersCount, setWaveSize, setPhase },
  ] = useAudiofile();
  return (
    <Root>
      <ToolStrip data-testid='audio-toolbar'>
        <StripGroup role='group' aria-label='File'>
          <SwitchKeys aria-label='The file'>
            <ActionKey
              name='Another file'
              hint='Back to the drop screen: the table stays until you take another'
              icon={
                <>
                  <ImportIcon />
                  ANOTHER FILE
                </>
              }
              onClick={onAnotherFile}
            />
          </SwitchKeys>
        </StripGroup>
        <HistoryKeys />
      </ToolStrip>
      <StripRow>
        <Side style={{ justifyContent: 'center' }}>
          <WaveKnob />
        </Side>
        <Screen>
          <FrameStrip readOnly />
        </Screen>
      </StripRow>
      <SoundRow>
        <Knobs>
          <RxHandle
            min={pickersCountRange[0]}
            max={pickersCountRange[1]}
            $value={$wavesPickersCount}
            onChange={setWavesPickersCount}
            label='W Count'
            name='Wave count'
            precision={1}
          />
          <RxHandle
            min={waveSizeRange[0]}
            max={waveSizeRange[1]}
            $value={$waveSize}
            onChange={setWaveSize}
            label='Size'
            name='Wave size'
            formatValue={number.powerOfTwo}
            precision={1}
          />
          <RxHandle $value={$phase} onChange={setPhase} label='Phase' name='Wave phase' precision={1} />
        </Knobs>
        <Screen>
          <SoundScreen />
        </Screen>
      </SoundRow>
      <FrameRow>
        <Side />
        <Screen>
          <FramePreview />
        </Screen>
      </FrameRow>
    </Root>
  );
};
