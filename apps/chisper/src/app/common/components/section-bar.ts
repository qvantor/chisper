import { css, styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { keepFocus, textBold12, theme } from '@chisper/ui-kit';

const WHITE = theme.colors.white;

// a section of the synth over the page (its header, the dark screen under it): the roll, the dialogs, the popovers

// the shadow it casts on the page
export const SECTION_SHADOW = '0 4px 12px rgb(0 0 0 / 25%)';

// its plate: the light around its header and its content
export const sectionStyle = css`
  padding: 6px;
  border-radius: 3px;
  background: ${theme.colors.primary};
  box-shadow: ${SECTION_SHADOW};
`;

// a window over the synth as the editor of the wavetables is (the piano roll, the browser of the presets): from under
// the header to over the row of the keys (its height, its own `bottom`), the keys stay; a section of the synth, its
// header over its screen. Over the dots of the routes of the knobs (4), under the tooltips and menus
export const overSynthStyle = css`
  position: fixed;
  top: 80px;
  left: 0;
  right: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  background: ${theme.colors.primary};
  box-shadow: ${SECTION_SHADOW};
  outline: none;
`;

// the header of a section of the synth: its grey, its white bold label
export const barStyle = css`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  padding: 0 3px 0 8px;
  border-radius: 3px;
  background: ${theme.colors.primaryLowContrast};
  color: ${WHITE};
`;

export const Bar = styled.div`
  ${barStyle}
`;

export const BarTitle = styled.span`
  flex: none;
  margin-right: 6px;
  letter-spacing: 1.5px;
`;

// a tab of a header (ENV 1 | ENV 2 | ENV 3, the lists of the presets): its label white on the grey, the selected one
// a white key with a dark label; a focus of the keyboard an outline inside it
export const headerTabStyle = css`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  font: inherit;
  color: ${WHITE};
  background: none;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    background 120ms,
    color 120ms;

  &:hover {
    background: ${hexToRgba(WHITE, 0.25)};
  }

  &.selected,
  &[aria-checked='true'] {
    color: ${theme.colors.primaryDarkMediumContrast};
    background: ${WHITE};
    box-shadow: 0 1px 1px rgb(0 0 0 / 12%);
  }

  &:focus {
    outline: none;
  }

  &:focus-visible {
    outline: 1px solid ${theme.colors.secondAccent};
    outline-offset: -2px;
  }
`;

// the red of what deletes, on the dark of a screen (the red of the theme is too dark there to be read)
export const DANGER = '#ff8a7d';

// a key of the header: uppercase as the keys of the header of the synth, white on its grey
export const keyStyle = css`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: ${WHITE};
  letter-spacing: 1px;
  text-transform: uppercase;
  cursor: pointer;
  transition: background 120ms;

  svg {
    flex: none;
    font-size: 14px;
  }

  &:hover {
    background: ${hexToRgba(WHITE, 0.22)};
  }

  &:active,
  &.open {
    background: ${hexToRgba(theme.colors.primaryDark, 0.2)};
  }

  &:disabled {
    cursor: default;
    opacity: 0.6;
  }

  &.square {
    width: 24px;
    padding: 0;
    justify-content: center;
  }

  // the key a dialog asks for (Make private, the Save of Edit info): on a plate darker than its bar
  &.confirm {
    background: ${hexToRgba(theme.colors.primaryDark, 0.22)};
  }

  &.confirm:hover:not(:disabled) {
    background: ${hexToRgba(theme.colors.primaryDark, 0.32)};
  }

  // a key filled on a light card (the Sign in of a guest's save): dark; on the dark of a screen (the Sign in of Mine)
  // blue
  &.filled {
    height: 28px;
    padding: 0 12px;
    border-radius: 3px;
    background: ${theme.colors.primaryDarkMediumContrast};
    font-size: 11px;
    letter-spacing: 1.5px;
  }

  &.filled:hover:not(:disabled),
  &.filled:active {
    background: ${theme.colors.primaryDark};
  }

  &.filled.blue {
    background: ${theme.colors.secondAccent};
  }

  &.filled.blue:hover:not(:disabled),
  &.filled.blue:active {
    background: ${hexToRgba(theme.colors.secondAccent, 0.82)};
  }

  &:focus-visible {
    outline: 1px solid ${WHITE};
  }
`;

export const Key = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${keyStyle}
`;

// a disabled key gets no mouse events: its tooltip is on this
export const TipWrap = styled.span`
  display: flex;
`;

// the screen of the roll: the dark of the charts, sunk into the section
export const screenStyle = css`
  border-radius: 3px;
  background: ${theme.colors.primaryDark};
  box-shadow: inset 0 1px 3px rgb(0 0 0 / 50%);
`;

// the room between the keys of a bar on the left and those on the right
export const Spacer = styled.div`
  flex: 1 1 0;
`;

// a dot of the blue of the synth after a name: what it names is not saved (a clip, the preset playing)
export const DirtyDot = styled.span`
  flex: none;
  width: 7px;
  height: 7px;
  margin: 0 4px;
  border-radius: 50%;
  background: ${theme.colors.secondAccent};
`;

// a section of the keys of the header (the clip, its files, its link): a plate of the gray of the bar a little
// darker, its keys a line of the gray of the bar apart (as the groups of the strip on the screen). Empty (no .wav
// outside the synth): none
export const Segment = styled.div`
  flex: none;
  display: flex;
  align-items: stretch;
  height: 22px;
  margin: 0 2px;
  border-radius: 3px;
  background: ${hexToRgba(theme.colors.primaryDark, 0.12)};

  &:empty {
    display: none;
  }

  /* a key in a tooltip's wrapper (a key that tells why it is off) */
  & > span {
    display: flex;
  }

  && > * + * {
    border-left: 1px solid ${theme.colors.primaryLowContrast};
  }

  & button {
    height: auto;
    border-radius: 0;
  }

  /* lit over the plate (the light of a key of the bar would be the gray of the bar again) */
  && button:hover:not(:disabled):not(:active) {
    background: ${hexToRgba(WHITE, 0.3)};
  }

  & > :first-child,
  & > :first-child > button {
    border-top-left-radius: 3px;
    border-bottom-left-radius: 3px;
  }

  & > :last-child,
  & > :last-child > button {
    border-top-right-radius: 3px;
    border-bottom-right-radius: 3px;
  }

  && .square {
    width: 20px;
  }
`;
