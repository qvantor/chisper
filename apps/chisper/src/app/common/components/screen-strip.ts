import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { text12, theme } from '@chisper/ui-kit';

// the line between the parts of a screen (its strip and what is under it) and between the parts of a plate
export const STRIP_LINE = `1px solid ${theme.colors.primaryDarkMediumContrast}`;

// a strip of keys on the dark of a screen (the roll, the wavetable editor): its groups by what they do, apart; scrolled
// across where it doesn't fit
export const Strip = styled.div`
  flex: none;
  display: flex;
  gap: 6px;
  height: 32px;
  padding: 3px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
`;

// a group of a strip: a plate of its own, a little lighter than the screen, its parts (labels, values, keys) a line
// apart
export const StripGroup = styled.div`
  flex: none;
  display: flex;
  align-items: stretch;
  height: 100%;
  overflow: hidden;
  border-radius: 3px;
  background: ${hexToRgba(theme.colors.primaryDarkMediumContrast, 0.45)};

  & > * + * {
    border-left: ${STRIP_LINE};
  }

  /* its plates of keys on its plate */
  & > [role='group'] {
    background: transparent;
    border-radius: 0;
  }
`;

// the name of the keys of a group, at its start (SYMMETRY), as the label of a value of a strip (GRID)
export const StripLabel = styled.span`
  ${text12};
  flex: none;
  display: flex;
  align-items: center;
  padding: 0 8px;
  color: ${theme.colors.primaryDarkHighContrast};
  font-weight: 600;
  white-space: nowrap;
  user-select: none;
`;
