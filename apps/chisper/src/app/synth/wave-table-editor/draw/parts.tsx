import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { keepFocus, panelKeySunken, text12, textBold12, theme } from '@chisper/ui-kit';
import { ChoiceKey, ChoicePlate, screenStyle } from '../../../common/components';

const { colors } = theme;

// the column left of the strip, the bars and the wave: the Wave knob, the scale of the bars, the knobs of the grid
export const SIDE = 70;

// a row of the editor: its column on the left, its dark screen beside it
export const Row = styled.div`
  flex: none;
  display: flex;
  min-height: 0;
`;

export const Side = styled.div`
  flex: none;
  width: ${SIDE}px;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
`;

export const Screen = styled.div`
  ${screenStyle};
  position: relative;
  flex: 1 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
`;

// a text of a screen (the status line, the readout of the bars)
export const ScreenText = styled.span`
  ${text12};
  color: ${colors.primaryDarkHighContrast};
  white-space: nowrap;
`;

// a key of − or + of a count: as the keys of a choice, as wide as it is high
const StepKey = styled(ChoiceKey)`
  flex: none;
  width: 26px;
  padding: 0;
`;

// the count between them: pressed in, its number blue, as the key of a choice made
const StepValue = styled.span`
  ${textBold12};
  flex: none;
  min-width: 36px;
  height: 26px;
  padding: 0 6px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  background: ${colors.primary};
  box-shadow: ${panelKeySunken};
  color: ${colors.secondAccent};
  font-variant-numeric: tabular-nums;
`;

interface StepperProps {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  // the names of the value and of its keys
  name: string;
  less: string;
  more: string;
}

// a count one up or down: −, the value, + on a plate of the keys of a choice
export const Stepper = ({ value, min, max, onChange, name, less, more }: StepperProps) => (
  <ChoicePlate role='group' aria-label={name}>
    <StepKey aria-label={less} disabled={value <= min} onClick={() => onChange(value - 1)}>
      −
    </StepKey>
    <StepValue>{value}</StepValue>
    <StepKey aria-label={more} disabled={value >= max} onClick={() => onChange(value + 1)}>
      +
    </StepKey>
  </ChoicePlate>
);

// a line of a popover: its label on the left, its keys on the right
export const LabeledLine = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
`;

// an item of a menu on the light: its name, what it does on the right
export const MenuItem = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text12};
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 3px;
  background: none;
  color: ${colors.primaryDarkMediumContrast};
  text-align: left;
  cursor: pointer;

  & > :first-child {
    font-weight: 600;
  }

  & > :last-child {
    color: ${colors.primaryHighContrast};
  }

  &:hover:not(:disabled),
  &[aria-pressed='true'] {
    background: ${hexToRgba(colors.secondAccent, 0.12)};
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }
`;

export const MenuLine = styled.div`
  height: 1px;
  margin: 2px 4px;
  background: ${colors.primaryLowContrast};
`;

// a text of a popover
export const Note = styled.p`
  ${text12};
  margin: 0;
  line-height: 1.45;
  color: ${colors.primaryHighContrast};
`;
