import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { Tooltip } from 'antd';
import { AiOutlineIdcard } from 'react-icons/ai';
import { SwitchKey, SwitchKeys, text10, text12, theme } from '@chisper/ui-kit';
import {
  Bar,
  BarTitle,
  HeaderTabs,
  overSynthStyle,
  SCREEN_LINE,
  ScreenHead,
  ScreenKey,
  screenScrollStyle,
  screenStyle,
  Spacer,
  TipWrap,
} from '../../common/components';
import { PresetBrowserState } from '../hooks/use-preset-browser';
import {
  CloseKey,
  countLabel,
  listKeys,
  NARROWER_WINDOW,
  searchHint,
  SearchField,
  SORTS,
} from './browser-parts';
import { PresetCard } from './preset-card';
import {
  CategoryColumn,
  CharacterChips,
  FeatureChips,
  GroupHead,
  OriginChips,
  TextKey,
} from './preset-filters';
import { PresetList } from './preset-list';

const { colors } = theme;

// over the synth as the piano roll is (it closes it, it closes this): the header, the dark screen under it
const Root = styled.div<{ $bottom: number }>`
  ${overSynthStyle};
  bottom: ${({ $bottom }) => $bottom}px;
  container: preset-window / inline-size;
`;

// a window this narrow (the width of its content, px) has no room for the card beside the list (the names of the list
// would have none): the card in place of the list while it is open, CARD over the list opens it, as on a phone
const NARROW_WIDTH = 900;

// a ref of the root of the window and whether it is narrow: kept alone, so a new size renders the window only when
// that flips (not measured yet: the card beside the list)
const useNarrow = <T extends HTMLElement>() => {
  const ref = React.useRef<T>(null);
  const [narrow, setNarrow] = React.useState(false);
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect;
      setNarrow(width > 0 && width <= NARROW_WIDTH);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow] as const;
};

// the categories and the filters, the list, the card of the selected preset; a narrower window narrows the columns
// beside the list, a narrow one has the card or the list beside them
const Screen = styled.div`
  ${screenStyle};
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr) 340px;
  overflow: hidden;

  & > * + * {
    border-left: ${SCREEN_LINE};
  }

  ${NARROWER_WINDOW} {
    grid-template-columns: 196px minmax(0, 1fr) 288px;
  }

  &.narrow {
    grid-template-columns: 196px minmax(0, 1fr);
  }
`;

// the column of the categories and the filters, always open, scrolled by itself
const Nav = styled.nav`
  ${screenScrollStyle};
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 8px;

  & > ${GroupHead}:not(:first-child) {
    margin-top: 10px;
  }
`;

const Main = styled.div`
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

// a strip over the list as the strips of values over the wave of an oscillator: the search, the keys of the sort
const Toolbar = styled(ScreenHead)`
  height: 36px;
  align-items: stretch;

  .ant-input-affix-wrapper {
    align-self: center;
    font-size: 13px;
  }

  .ant-input-prefix {
    color: ${colors.primaryDarkHighContrast};
    font-size: 14px;
  }
`;

// the keys of the sort on the strip, as high as it, the one on lit in the blue of the screen
const Sort = styled(SwitchKeys)`
  border-left: ${SCREEN_LINE};
  border-radius: 0;
  background: none;

  button {
    padding: 0 14px;
    font-size: 11px;
    font-weight: 700;
  }
`;

// the card in place of the list (a narrow window): a key of the strip as high as it, after the sort
const CardKey = styled(ScreenKey)`
  align-self: stretch;
  height: auto;
  padding: 0 14px;
  border-left: ${SCREEN_LINE};
  border-radius: 0;
  font-size: 11px;
`;

// under the list: how many presets it has, the keys of the browser
const Footer = styled.div`
  ${text12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-top: ${SCREEN_LINE};
  color: ${colors.primaryDarkHighContrast};
  font-variant-numeric: tabular-nums;

  kbd {
    ${text10};
    min-width: 18px;
    padding: 1px 4px;
    border: 1px solid ${colors.primaryDarkMediumContrast};
    border-radius: 2px;
    background: ${hexToRgba(colors.white, 0.04)};
    color: ${colors.white};
    font-family: inherit;
    font-weight: 600;
    text-align: center;
  }

  kbd + kbd {
    margin-left: -3px;
  }

  .hint + kbd {
    margin-left: 8px;
  }
`;

interface Props {
  browser: PresetBrowserState;
  bottom: number;
  // the clip of the card taken into the track: the piano roll opens
  onOpenClip: () => void;
}

// the window of the presets on a computer: PRESETS, the lists and × on its header; the categories and the filters,
// the list, the card on its screen (a narrow one: the card in place of the list while it is open)
export const PresetWindow = ({ browser, bottom, onOpenClip }: Props) => {
  const { tab, filter, changeFilter, choices } = browser;
  const [root, narrow] = useNarrow<HTMLDivElement>();
  const [cardOpen, setCardOpen] = React.useState(false);
  // (the card beside the list again, or no preset, Init: the list, not the card, as the window narrows again)
  if (cardOpen && (!narrow || browser.selected === null)) setCardOpen(false);
  return (
    <Root ref={root} $bottom={bottom} role='region' aria-label='Presets' data-testid='preset-window'>
      <Bar>
        <BarTitle>PRESETS</BarTitle>
        <Spacer />
        <HeaderTabs aria-label='Lists' options={listKeys} value={tab} onChange={browser.chooseList} />
        <CloseKey onClick={browser.close} />
      </Bar>
      <Screen className={narrow ? 'narrow' : undefined}>
        <Nav aria-label='Categories and filters'>
          <GroupHead>Categories</GroupHead>
          {/* the categories of every preset, or of the list of this browser: those it has, how many of it in each */}
          <CategoryColumn counts={browser.categoryCounts} filter={filter} onChange={changeFilter} />
          <GroupHead>
            Character
            <TextKey disabled={choices === 0} onClick={browser.clearFilters}>
              Clear all
            </TextKey>
          </GroupHead>
          <CharacterChips filter={filter} onChange={changeFilter} />
          <GroupHead>Features</GroupHead>
          <FeatureChips filter={filter} onChange={changeFilter} />
          <GroupHead>Origin</GroupHead>
          <OriginChips filter={filter} onChange={changeFilter} />
        </Nav>
        {cardOpen ? (
          <PresetCard browser={browser} onBack={() => setCardOpen(false)} onOpenClip={onOpenClip} />
        ) : (
          <Main>
            <Toolbar>
              <SearchField $search={browser.$search} placeholder={searchHint(tab)} />
              {!browser.personal && (
                <Sort aria-label='Sort'>
                  {SORTS.map(({ name, label, hint, value }) => (
                    <SwitchKey
                      key={value}
                      name={name}
                      label={label}
                      hint={hint}
                      on={browser.sort === value}
                      lit={colors.secondAccent}
                      onChange={() => browser.setSort(value)}
                    />
                  ))}
                </Sort>
              )}
              {narrow && (
                <Tooltip title={browser.selected ? 'The card of the selected preset' : 'No preset is open'}>
                  <TipWrap>
                    <CardKey disabled={browser.selected === null} onClick={() => setCardOpen(true)}>
                      <AiOutlineIdcard />
                      CARD
                    </CardKey>
                  </TipWrap>
                </Tooltip>
              )}
            </Toolbar>
            <PresetList key={tab} browser={browser} />
            <Footer>
              <span role='status'>{countLabel(browser.total)}</span>
              <Spacer />
              <kbd>↑</kbd>
              <kbd>↓</kbd>
              <span className='hint'>Step</span>
              <kbd>Space</kbd>
              <span className='hint'>Play clip</span>
              <kbd>Esc</kbd>
              <span className='hint'>Close</span>
            </Footer>
          </Main>
        )}
        {!narrow && <PresetCard browser={browser} onOpenClip={onOpenClip} />}
      </Screen>
    </Root>
  );
};
