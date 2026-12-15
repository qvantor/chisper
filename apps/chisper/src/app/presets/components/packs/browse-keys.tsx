import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { keepFocus, text12, theme } from '@chisper/ui-kit';
import { Choice, headerTabStyle } from '../../../common/components';
import { radioKeys } from '../../../common/components/choice-keys';
import { packCount } from '../../hooks/pack-list';
import { BrowserScreen, PackBrowserState } from '../../hooks/use-pack-browser';
import { PresetBrowserState } from '../../hooks/use-preset-browser';

const { colors } = theme;

const Root = styled.div`
  flex: none;
  display: flex;
  gap: 3px;
  margin-right: 6px;
`;

// a key of a screen: a light on the one shown, how many it has (a phone: its name alone)
const Key = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${headerTabStyle};
  width: 148px;
  height: 24px;
  justify-content: flex-start;
  gap: 8px;
  padding: 0 9px;
  background: ${hexToRgba(colors.white, 0.16)};
  box-shadow: inset 0 0 0 1px ${hexToRgba(colors.white, 0.22)};
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 2px;

  &::before {
    content: '';
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 2px;
    background: ${hexToRgba(colors.white, 0.55)};
  }

  &[aria-checked='true']::before {
    background: ${colors.secondAccent};
    box-shadow: 0 0 6px ${hexToRgba(colors.secondAccent, 0.85)};
  }

  .count {
    margin-left: auto;
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0;
    font-variant-numeric: tabular-nums;
  }

  &[aria-checked='true'] .count {
    color: ${colors.secondAccent};
  }
`;

const CompactKey = styled(Key)`
  width: auto;
  gap: 6px;
  font-size: 12px;
  letter-spacing: 1px;

  &::before {
    width: 8px;
    height: 8px;
  }
`;

const Keys = radioKeys(Root, Key);
const CompactKeys = radioKeys(Root, CompactKey);

const options = (presets: number | undefined, packs: number | undefined): Choice<BrowserScreen>[] => [
  {
    value: 'presets',
    name: 'Presets',
    label: (
      <>PRESETS{presets !== undefined && <span className='count'>{presets.toLocaleString('en-US')}</span>}</>
    ),
  },
  {
    value: 'packs',
    name: 'Packs',
    label: <>PACKS{packs !== undefined && <span className='count'>{packs}</span>}</>,
  },
];

// the screens of the browser in its header, PRESETS and PACKS, as the keys of a plate (a phone: no counts)
export const BrowseKeys = ({
  browser,
  compact = false,
  onChange,
}: {
  browser: PresetBrowserState;
  compact?: boolean;
  onChange: (screen: BrowserScreen) => void;
}) =>
  compact ? (
    <CompactKeys
      aria-label='Browse'
      options={options(undefined, undefined)}
      value={browser.packs.screen}
      onChange={onChange}
    />
  ) : (
    <Keys
      aria-label='Browse'
      options={options(browser.categoryTotal, browser.packs.count)}
      value={browser.packs.screen}
      onChange={onChange}
    />
  );

const Summary = styled.span`
  ${text12};
  min-width: 0;
  margin-right: 10px;
  overflow: hidden;
  font-weight: 600;
  color: ${hexToRgba(colors.white, 0.85)};
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// what the packs have, in the header of their screen
export const PacksSummary = ({ packs }: { packs: PackBrowserState }) => (
  <Summary>
    {packCount(packs.count)} · {packs.presetCount} presets with clips
  </Summary>
);
