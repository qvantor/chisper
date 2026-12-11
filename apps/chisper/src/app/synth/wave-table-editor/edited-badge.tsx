import { styled } from 'styled-components';
import { Tooltip } from 'antd';
import hexToRgba from 'hex-to-rgba';
import { text10, theme } from '@chisper/ui-kit';

const Badge = styled.span`
  ${text10};
  flex: none;
  padding: 1px 5px;
  border-radius: 8px;
  background: ${hexToRgba(theme.colors.thirdAccent, 0.2)};
  color: ${theme.colors.thirdAccent};
  font-weight: 600;
  letter-spacing: 0.5px;
  cursor: default;

  &.light {
    background: ${hexToRgba(theme.colors.primaryDark, 0.25)};
    color: ${theme.colors.white};
  }
`;

// the mark of a table of an oscillator that isn't the one of its path (drawn, imported): no preset keeps it
export const EditedBadge = ({ dark = false }: { dark?: boolean }) => (
  <Tooltip title='Not saved with a preset: Export .wav keeps it'>
    <Badge className={dark ? undefined : 'light'} aria-label='Edited table: not saved with a preset'>
      edited
    </Badge>
  </Tooltip>
);
