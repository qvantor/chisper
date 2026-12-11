import { styled } from 'styled-components';
import { FrameMenu } from './frame-menu';
import { FrameStrip, STRIP_ROW } from './frame-strip';
import { GridKnobs } from './grid-knobs';
import { HarmonicsPanel } from './harmonics';
import { Row, Screen, Side } from './parts';
import { StatusLine } from './status-line';
import { Toolbar } from './toolbar';
import { WaveKnob } from './wave-knob';
import { WaveScreen } from './wave-screen';

// its parts apart as the sections of the synth are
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

const WaveRow = styled(Row)`
  flex: 1 1;
  min-height: 120px;
`;

const Knobs = styled(Side)`
  justify-content: space-around;
  padding: 6px 0;
`;

// the drawing tab: its toolbar on top (as the strip of the roll), the strip of the frames, the harmonics and the
// wave of the frame shown, each on its screen, their knobs and scales on the left
export const DrawEditor = () => (
  <Root>
    <Toolbar />
    <StripRow>
      <Side style={{ justifyContent: 'center' }}>
        <WaveKnob />
      </Side>
      <Screen>
        <FrameStrip />
      </Screen>
    </StripRow>
    <HarmonicsPanel />
    <WaveRow>
      <Knobs>
        <GridKnobs />
      </Knobs>
      <Screen>
        <WaveScreen />
        <StatusLine />
      </Screen>
    </WaveRow>
    <FrameMenu />
  </Root>
);
