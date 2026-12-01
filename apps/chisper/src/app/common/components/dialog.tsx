import React from 'react';
import { createPortal } from 'react-dom';
import { css, styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { ConfigProvider, Modal, ModalProps } from 'antd';
import { AiOutlineClose } from 'react-icons/ai';
import { checkboxLit, checkboxOff, keepFocus, text10, text12, textBold12, theme } from '@chisper/ui-kit';
import { barStyle, Key, keyStyle, screenStyle, sectionStyle } from './section-bar';

const { colors } = theme;

// the boxes of antd in the colors of the checkboxes of the synth, its states the rules below don't reach (a hover);
// the fields white on the dark of the screen they sit on
const DIALOG_THEME = {
  components: {
    Checkbox: {
      colorPrimary: colors.secondAccent,
      colorPrimaryHover: colors.secondAccent,
      colorBgContainer: colors.primaryHighContrast,
      colorBorder: colors.primaryDarkMediumContrast,
      controlInteractiveSize: 12,
      borderRadiusSM: 3,
    },
    Input: {
      colorBgContainer: colors.primaryDark,
      colorText: colors.white,
      colorTextPlaceholder: colors.primaryDarkHighContrast,
      // the count, the clear key and its hover
      colorTextDescription: colors.primaryDarkHighContrast,
      colorTextQuaternary: colors.primaryDarkHighContrast,
      colorIcon: colors.white,
      colorError: colors.red,
      colorErrorAffix: colors.red,
      inputFontSize: 13,
    },
  },
};

// a section of the synth over the page, as the roll is: its header (the title, the close key), its content under it
// (the dark screen, a bar of keys); doubled (&&) over the rules of antd
const Root = styled(Modal)`
  // a click on the dialog (off its keys) focuses its panel: no outline of antd around the whole dialog after a key
  // then (a note of the keyboard), its keys and fields show their own
  &&:focus-visible {
    outline: none;
  }

  && .ant-modal-container {
    ${sectionStyle};
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  && .ant-modal-header {
    ${barStyle};
    margin: 0;
    padding-right: 30px;
    border-bottom: none;
  }

  && .ant-modal-title {
    ${textBold12};
    color: ${colors.white};
    letter-spacing: 1.5px;
    text-transform: uppercase;
  }

  && .ant-modal-close {
    ${keyStyle};
    top: 9px;
    inset-inline-end: 9px;
    width: 24px;
    padding: 0;
    justify-content: center;
  }

  && .ant-modal-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 0;
  }

  // a field of a screen: no outline, focused or not (tripled: over its error state)
  &&& .ant-input-borderless {
    outline: none;
  }

  && .ant-checkbox {
    ${checkboxOff};
  }

  && .ant-checkbox-checked {
    ${checkboxLit};
  }

  // lit, as the checkboxes of the synth: no tick
  && .ant-checkbox-checked::after {
    display: none;
  }

  && .ant-checkbox-indeterminate::after {
    width: 6px;
    height: 6px;
    border-radius: 1px;
    background: ${colors.secondAccent};
  }
`;

const MASK = { background: hexToRgba(colors.primaryDark, 0.55) };

// the close key of a dialog whose keys take no focus, where the one of antd is (its button takes no tabIndex)
const CloseKey = styled(Key)`
  position: absolute;
  z-index: 1;
  top: 9px;
  inset-inline-end: 9px;
`;

type Props = Omit<ModalProps, 'footer' | 'closeIcon' | 'centered' | 'styles' | 'closable'> & {
  // nothing in it takes focus (Export WAV: the keys of the QWERTY play notes over it, a focused key would show its
  // outline then): its keys out of the tab order (ChoiceKeys `focusable`, Key `tabIndex`), so the trap of antd
  // focuses the dialog itself, with a close key of its own
  focusless?: boolean;
  // keys in the header after the title (the lists of the presets)
  headerKeys?: React.ReactNode;
};

// keys put into the header of antd after its title, not in it: the title names the dialog (its aria-labelledby), the
// names of keys in it would be read as its name too
const HeaderKeys = ({ children }: { children: React.ReactNode }) => {
  const anchor = React.useRef<HTMLSpanElement>(null);
  const [header, setHeader] = React.useState<Element | null>(null);
  React.useLayoutEffect(
    () =>
      setHeader(anchor.current?.closest('.ant-modal-container')?.querySelector('.ant-modal-header') ?? null),
    []
  );
  return (
    <>
      <span ref={anchor} hidden />
      {header && createPortal(children, header)}
    </>
  );
};

// no Tab while a dialog of no focus is open: nothing in it to go to, the trap of antd would let it out to the page
const useNoTab = (on: boolean) =>
  React.useEffect(() => {
    if (!on) return;
    const stop = (e: KeyboardEvent) => {
      if (e.key === 'Tab') e.preventDefault();
    };
    window.addEventListener('keydown', stop, true);
    return () => window.removeEventListener('keydown', stop, true);
  }, [on]);

// a dialog of the synth: its title in its header, a close key, no footer of antd (a Bar of keys in its content)
export const Dialog = ({ focusless = false, headerKeys, children, ...props }: Props) => {
  useNoTab(focusless && Boolean(props.open));
  return (
    <ConfigProvider theme={DIALOG_THEME}>
      <Root
        closable={!focusless}
        closeIcon={<AiOutlineClose />}
        footer={null}
        centered
        styles={{ mask: MASK }}
        {...props}
      >
        {focusless && (
          <CloseKey className='square' aria-label='Close' tabIndex={-1} onClick={(e) => props.onCancel?.(e)}>
            <AiOutlineClose />
          </CloseKey>
        )}
        {headerKeys && <HeaderKeys>{headerKeys}</HeaderKeys>}
        {children}
      </Root>
    </ConfigProvider>
  );
};

// a line of text over the screen
export const DialogIntro = styled.div`
  ${text12};
  padding: 2px 2px 0;
  color: ${colors.primaryDarkMediumContrast};
`;

// the dark screen of a dialog, its rows in a column
export const DialogScreen = styled.div`
  ${screenStyle};
  display: flex;
  flex-direction: column;
  overflow: hidden;
`;

// the hairline between the rows of a screen
export const SCREEN_LINE = `1px solid ${hexToRgba(colors.white, 0.08)}`;

// the first row of a screen (a field, All), a hairline under it
export const ScreenHead = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  border-bottom: ${SCREEN_LINE};
`;

// the rows of a screen scrolled where there are many
export const screenScrollStyle = css`
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: ${colors.primaryDarkMediumContrast} transparent;
`;

// a row of a screen (a part of a .mid, a preset), hovered as a value of the screens of the synth
export const screenItemStyle = css`
  padding: 5px 8px;
  border-radius: 2px;
  transition: background 120ms;

  &:hover {
    background: ${hexToRgba(colors.primaryDarkMediumContrast, 0.6)};
  }
`;

// a lit row of a screen (the preset playing, the file chosen): in blue, as a lit key of the synth, a line of it on its
// left
export const screenLitStyle = css`
  background: ${hexToRgba(colors.secondAccent, 0.14)};
  box-shadow: inset 2px 0 0 ${colors.secondAccent};
`;

// a row of a screen that is a key (a folder or a file of a browser, a category of the presets): its name, a number
// after it; a press takes no focus (the keys of the keyboard still play)
export const ScreenRow = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${screenItemStyle};
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding-block: 0;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
    outline-offset: -1px;
  }
`;

// the name of a row of a screen, cut short where it doesn't fit
export const ScreenRowName = styled.span`
  ${textBold12};
  flex: 1 1 auto;
  min-width: 0;
  line-height: 22px;
  color: ${colors.white};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// the number of a row of a screen (the files of a folder, the presets of a category): the numbers of the rows one under
// the other
export const ScreenRowNote = styled.span`
  ${text10};
  flex: none;
  font-variant-numeric: tabular-nums;
  color: ${colors.primaryDarkHighContrast};
`;

// a key on the dark of a screen (the filters of the presets, the keys of a row) as the keys of the plates of the synth:
// in the blue of the screen, white while hovered, lit in the blue of the synth while it is on (aria-pressed), the grey
// of a hover while what it opens is open
export const ScreenKey = styled(Key)`
  color: ${colors.primaryDarkHighContrast};
  transition:
    color 120ms,
    background 120ms;

  &:hover:not(:disabled) {
    color: ${colors.white};
    background: ${hexToRgba(colors.white, 0.07)};
  }

  &[aria-expanded='true'],
  &.open,
  &:active:not(:disabled) {
    background: ${hexToRgba(colors.white, 0.07)};
  }

  &[aria-pressed='true'],
  &[aria-pressed='true']:hover {
    color: ${colors.secondAccent};
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
    outline-offset: -1px;
  }
`;

// a row of a screen with a box (a part of a .mid, the clip of a preset): the box on the line of its name (not the line
// of antd), its texts beside it
export const screenCheckStyle = css`
  ${screenItemStyle};

  .ant-checkbox-wrapper {
    align-items: flex-start;
  }

  .ant-checkbox {
    align-self: flex-start;
    margin-top: 2px;
  }

  .ant-checkbox-label {
    display: flex;
    min-width: 0;
  }
`;
