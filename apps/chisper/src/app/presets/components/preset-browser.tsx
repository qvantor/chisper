import React from 'react';
import { styled } from 'styled-components';
import { useTrack } from '../../synth/track/modules/track';
import { PresetBrowserState, usePresetBrowser } from '../hooks/use-preset-browser';
import { InfoDialog } from './info-dialog';
import { PhoneBrowser } from './phone-browser';
import { PresetWindow } from './preset-window';

const BrowserContext = React.createContext<PresetBrowserState | null>(null);

const useBrowser = () => {
  const browser = React.useContext(BrowserContext);
  if (!browser) throw new Error('The browser of the presets is rendered outside PresetBrowserProvider');
  return browser;
};

// the browser of the presets over the layouts of a computer and a phone: its tab, search, sort, filters and an Edit info
// open stay as the layout switches (an iPad turned) and while it is closed
export const PresetBrowserProvider = ({ children }: React.PropsWithChildren) => {
  const browser = usePresetBrowser();
  return (
    <BrowserContext.Provider value={browser}>
      {children}
      <InfoDialog preset={browser.editing} onClose={browser.closeEditing} own={browser.own} />
      {browser.replaceDialog}
      {browser.own.dialogs}
    </BrowserContext.Provider>
  );
};

// over the synth of a computer, from under the header to `bottom` px over the bottom (the row of the keys): open from
// the name of the preset in the header; the clip of its card taken into the track opens the piano roll in its place
export const PresetBrowser = ({ bottom }: { bottom: number }) => {
  const browser = useBrowser();
  const [, { setRollOpen }] = useTrack();
  return browser.open ? (
    <PresetWindow browser={browser} bottom={bottom} onOpenClip={() => setRollOpen(true)} />
  ) : null;
};

// the screen of the mode under the browser of a phone: kept while the browser is open, hidden (an editor open in it,
// a table drawn there, stay)
const ModeScreen = styled.div`
  height: 100%;
`;

// on a phone: in place of the screen under the header (`children`, the keyboard too) while it is open; the clip of its
// card taken into the track opens the editor of the clip (`onOpenClip`: the layout shows it)
export const PhonePresetBrowser = ({
  portrait,
  onOpenClip,
  children,
}: React.PropsWithChildren<{ portrait: boolean; onOpenClip?: () => void }>) => {
  const browser = useBrowser();
  return (
    <>
      {browser.open && <PhoneBrowser browser={browser} portrait={portrait} onOpenClip={onOpenClip} />}
      <ModeScreen hidden={browser.open}>{children}</ModeScreen>
    </>
  );
};
