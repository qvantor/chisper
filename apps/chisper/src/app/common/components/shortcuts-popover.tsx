import React from 'react';
import { styled } from 'styled-components';
import { Popover } from 'antd';
import { text10, text12, textBold12, theme } from '@chisper/ui-kit';

// Cmd on a Mac, Ctrl elsewhere
const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl+';

// the keys every editor has (the roll, the wavetable editor), in the tooltips of their keys and in the lists
export const EDIT_KEYS = {
  undo: `${modKey}Z`,
  redo: `${isMac ? '⇧⌘' : 'Ctrl+Shift+'}Z`,
  shortcuts: '?',
};

// a group of a list of keys: its title, its keys and what they do
export interface ShortcutGroup {
  group: string;
  items: [string, string][];
}

const List = styled.div`
  display: grid;
  grid-template-columns: repeat(2, auto);
  gap: 14px 20px;
  max-width: 760px;
  color: ${theme.colors.primaryDark};
`;

const Group = styled.div`
  display: grid;
  grid-template-columns: auto 1fr;
  align-content: start;
  gap: 5px 10px;
`;

const Title = styled.div`
  ${textBold12};
  grid-column: 1 / -1;
  color: ${theme.colors.primaryHighContrast};
  letter-spacing: 1px;
  text-transform: uppercase;
`;

const Keys = styled.kbd`
  ${text10};
  justify-self: start;
  align-self: start;
  padding: 3px 5px;
  border-radius: 3px;
  background: ${theme.colors.primaryDark};
  color: ${theme.colors.white};
  font-family: inherit;
  font-weight: 600;
  white-space: pre;
`;

const Action = styled.span`
  ${text12};
  align-self: center;
`;

// a list of keys (those of the roll, of the wavetable editor) in a popover under `children` (the ? key of a header);
// also opened by ?
export const ShortcutsPopover = ({
  open,
  onOpenChange,
  shortcuts,
  testId,
  children,
}: React.PropsWithChildren<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shortcuts: ShortcutGroup[];
  testId: string;
}>) => (
  <Popover
    open={open}
    onOpenChange={onOpenChange}
    trigger='click'
    placement='bottomRight'
    content={
      <List data-testid={testId}>
        {shortcuts.map(({ group, items }) => (
          <Group key={group}>
            <Title>{group}</Title>
            {items.map(([keys, action]) => (
              <React.Fragment key={action}>
                <Keys>{keys}</Keys>
                <Action>{action}</Action>
              </React.Fragment>
            ))}
          </Group>
        ))}
      </List>
    }
  >
    {children}
  </Popover>
);
