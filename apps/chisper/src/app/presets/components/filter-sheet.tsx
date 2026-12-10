import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { keepFocus, text10, textBold12, theme } from '@chisper/ui-kit';
import { filterKeys, PresetBrowserState } from '../hooks/use-preset-browser';
import { countLabel, SORTS } from './browser-parts';
import {
  CharacterChips,
  Chip,
  Chips,
  FeatureChips,
  GroupHead,
  ORIGIN_CHOICES,
  TextKey,
} from './preset-filters';

const { colors } = theme;

// the list dimmed under the sheet: a tap on it closes the sheet
const Shade = styled.div`
  position: absolute;
  inset: 0;
  z-index: 2;
  background: rgb(5 9 13 / 62%);
`;

// a sheet from the bottom of the screen over the list, as high as its filters (scrolled where the screen is lower)
const Sheet = styled.div`
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  max-height: calc(100% - 24px);
  display: flex;
  flex-direction: column;
  border-radius: 8px 8px 0 0;
  background: #17212b;
  box-shadow: 0 -6px 18px rgb(0 0 0 / 40%);
`;

const Handle = styled.div`
  flex: none;
  width: 36px;
  height: 4px;
  margin: 8px auto 2px;
  border-radius: 2px;
  background: ${colors.primaryDarkMediumContrast};
`;

const Body = styled.div`
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 14px 12px;
  overflow-y: auto;

  & > ${GroupHead} {
    padding: 0;
  }

  & > ${GroupHead}:not(:first-child) {
    margin-top: 8px;
  }

  // the chips for a finger
  ${Chips} {
    gap: 6px;
  }

  ${Chip} {
    height: 32px;
    padding: 0 12px;
    font-size: 13px;

    svg {
      width: 14px;
      height: 14px;
    }
  }
`;

const Title = styled(GroupHead)`
  ${textBold12};
  color: ${colors.white};
  letter-spacing: 1px;

  ${TextKey} {
    font-size: 13px;
  }
`;

// a choice of one of a few across the sheet: the one chosen tinted, a line of the blue under it
const Segments = styled.div`
  display: flex;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  overflow: hidden;
`;

const Segment = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text10};
  flex: 1 1 0;
  height: 36px;
  border: none;
  background: none;
  color: ${colors.primaryDarkHighContrast};
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.5px;
  -webkit-tap-highlight-color: transparent;

  & + & {
    border-left: 1px solid ${colors.primaryDarkMediumContrast};
  }

  &[aria-pressed='true'] {
    background: ${hexToRgba(colors.secondAccent, 0.22)};
    box-shadow: inset 0 -2px 0 ${colors.secondAccent};
    color: ${colors.white};
  }
`;

const Show = styled.button.attrs({ type: 'button' })`
  ${textBold12};
  flex: none;
  height: 46px;
  margin: 0 14px 14px;
  border: none;
  border-radius: 3px;
  background: ${colors.secondAccent};
  color: ${colors.white};
  font-size: 13px;
  letter-spacing: 1px;

  &.none {
    background: ${colors.primaryDarkMediumContrast};
    color: ${colors.primaryDarkHighContrast};
  }
`;

const showLabel = (total: number | null) => {
  if (total === null) return 'SHOW PRESETS';
  if (total === 0) return 'NO PRESETS MATCH';
  return `SHOW ${countLabel(total).toUpperCase()}`;
};

// the filters of a phone in a sheet over the list (its sort too: no room for it over the list), the list changing
// under it as they do; its last key shows how many presets they leave and closes it, as a tap on the list does
export const FilterSheet = ({ browser, onClose }: { browser: PresetBrowserState; onClose: () => void }) => {
  const { filter, changeFilter } = browser;
  const { origin: onOrigin } = filterKeys(filter, changeFilter);
  // Escape of a keyboard (a tablet) closes it alone, not the browser under it (its chips take no focus); not one
  // that drops what an input method composes
  const escape = React.useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
    e.preventDefault();
    onClose();
  });
  React.useEffect(() => {
    const down = (e: KeyboardEvent) => escape(e);
    document.addEventListener('keydown', down, true);
    return () => document.removeEventListener('keydown', down, true);
  }, []);
  return (
    <>
      <Shade data-testid='filter-shade' onClick={onClose} />
      <Sheet role='dialog' aria-label='Filters'>
        <Handle aria-hidden />
        <Body>
          <Title>
            FILTERS
            <TextKey disabled={browser.choices === 0} onClick={browser.clearFilters}>
              Clear all
            </TextKey>
          </Title>
          {!browser.personal && (
            <>
              <GroupHead>Sort</GroupHead>
              <Segments role='group' aria-label='Sort'>
                {SORTS.map(({ name, value }) => (
                  <Segment
                    key={value}
                    aria-pressed={browser.sort === value}
                    onClick={() => browser.setSort(value)}
                  >
                    {name}
                  </Segment>
                ))}
              </Segments>
            </>
          )}
          <GroupHead>Character</GroupHead>
          <CharacterChips filter={filter} onChange={changeFilter} />
          <GroupHead>Features</GroupHead>
          <FeatureChips filter={filter} onChange={changeFilter} />
          <GroupHead>Origin</GroupHead>
          <Segments role='group' aria-label='Origin'>
            {ORIGIN_CHOICES.map(({ value, label }) => (
              <Segment key={label} aria-pressed={filter.origin === value} onClick={() => onOrigin(value)}>
                {label}
              </Segment>
            ))}
          </Segments>
        </Body>
        <Show className={browser.total === 0 ? 'none' : undefined} onClick={onClose}>
          {showLabel(browser.total)}
        </Show>
      </Sheet>
    </>
  );
};
