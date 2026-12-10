import { usePresets } from '../modules/presets';

// a key of the header that chooses what the screen shows (a screen, the mode of a phone): the browser of the presets
// over it (on a phone in its place) closes and what was chosen shows, the one lit already too (the way back to it)
export const useBrowserClosing = <T>(choose: (value: T) => void) => {
  const [, { setBrowserOpen }] = usePresets();
  return (value: T) => {
    setBrowserOpen(false);
    choose(value);
  };
};
