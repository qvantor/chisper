import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { keepFocus, theme } from '@chisper/ui-kit';
import { radioKeys } from './choice-keys';
import { headerTabStyle } from './section-bar';

// the tabs as one control, sunk into the grey of the header (the title beside it stands alone)
const Root = styled.div`
  flex: none;
  display: flex;
  gap: 1px;
  padding: 2px;
  border-radius: 4px;
  background: ${hexToRgba(theme.colors.primaryDark, 0.1)};
  box-shadow: inset 0 1px 2px rgb(0 0 0 / 14%);
`;

// a tab of the header of a dialog as those of the sections (ENV 1 | ENV 2): its label as the names of the sections
// (Osc 1), an icon before it
const Tab = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${headerTabStyle};
  flex: none;
  height: 20px;
  gap: 6px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.2px;
  white-space: nowrap;

  svg {
    flex: none;
    font-size: 13px;
  }

  &:disabled {
    opacity: 0.45;
    cursor: default;
    background: none;
  }
`;

// a choice of one of a few in the header of a dialog (the lists of the presets): radios in a track on the grey of the
// header, the one chosen a white key (ChoiceKeys of another look)
export const HeaderTabs = radioKeys(Root, Tab);
