import React from 'react';
import { styled } from 'styled-components';
import { useIsPortrait } from '@chisper/ui-kit';
import { PhonePresetBrowser, useBrowserClosing } from '../../presets';
import { SynthScreen } from '../screens';
import { MobileHeader, MobileMode } from './mobile-header';
import { SynthView } from './synth-view';
import { KeysView } from './keys-view';
import { useLocalStorageState } from './use-local-storage-state';

const Body = styled.div`
  min-height: 0;
  overflow: hidden;
`;

const isMode = (value: unknown): value is MobileMode => value === 'synth' || value === 'keys';

interface Props {
  screen: SynthScreen;
  onScreenChange: (screen: SynthScreen) => void;
}

export const MobileLayout = ({ screen, onScreenChange }: Props) => {
  const portrait = useIsPortrait();
  const [mode, setMode] = useLocalStorageState<MobileMode>('mobileMode', 'keys', isMode);
  // a mode or a screen chosen in the header shows: the presets in its place close
  const chooseMode = useBrowserClosing(setMode);
  const chooseScreen = useBrowserClosing(onScreenChange);
  // the clip of the card of the presets taken into the track: its editor, the screen of the clip of Synth (the
  // presets close)
  const openClip = () => {
    chooseMode('synth');
    onScreenChange('clip');
  };
  return (
    <>
      <MobileHeader
        portrait={portrait}
        mode={mode}
        onModeChange={chooseMode}
        screen={screen}
        onScreenChange={chooseScreen}
      />
      <Body>
        {/* the browser of the presets in place of the screen of the mode while it is open (kept under it, hidden) */}
        <PhonePresetBrowser portrait={portrait} onOpenClip={openClip}>
          {mode === 'synth' ? (
            <SynthView portrait={portrait} screen={screen} />
          ) : (
            <KeysView portrait={portrait} screen={screen} />
          )}
        </PhonePresetBrowser>
      </Body>
    </>
  );
};
