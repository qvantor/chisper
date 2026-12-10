import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { AiOutlineClose } from 'react-icons/ai';
import { MdTune } from 'react-icons/md';
import { keepFocus, text12, textBold12, theme } from '@chisper/ui-kit';
import { FEATURE_LOOKS, PRESET_TAGS } from '@chisper/preset-schema';
import {
  Bar,
  BarTitle,
  HeaderTabs,
  SCREEN_LINE,
  screenItemStyle,
  screenLitStyle,
  screenScrollStyle,
  screenStyle,
  Spacer,
} from '../../common/components';
import { filterKeys, PresetBrowserState } from '../hooks/use-preset-browser';
import {
  ClipKey,
  CloseKey,
  FavoriteStar,
  ListEnd,
  listKeys,
  RowProps,
  rowProps,
  searchHint,
  SearchField,
  tagsOf,
  typeOf,
  useListScroll,
} from './browser-parts';
import { FeatureMark, MARKED } from './feature-icons';
import { FilterSheet } from './filter-sheet';
import { MiniPlayer } from './mini-player';
import { PresetCard } from './preset-card';
import { Badge } from './preset-list';
import { Chip, ORIGIN_LOOKS, TextKey, useCategories } from './preset-filters';

const { colors } = theme;

// the browser takes the screen under the header: its strip, its dark screen
const Root = styled.div`
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
`;

// PRESETS, the lists (the one chosen its icon and label, the others their icons), ×
const Strip = styled(Bar)`
  height: 34px;

  [role='radio'] {
    height: 28px;
    padding: 0 9px;
  }

  [role='radio'][aria-checked='false'] .label {
    display: none;
  }

  & > button:last-child {
    width: 34px;
    height: 28px;
  }
`;

const Screen = styled.div`
  ${screenStyle};
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;

  &.landscape {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 300px);

    & > * + * {
      border-left: ${SCREEN_LINE};
    }
  }
`;

const Column = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

// the search and the key of the filters (how many are on in its badge)
const SearchRow = styled.div`
  flex: none;
  display: flex;
  align-items: stretch;
  height: 46px;
  border-bottom: ${SCREEN_LINE};

  .ant-input-affix-wrapper {
    align-self: center;
    font-size: 15px;
  }

  .ant-input-prefix {
    color: ${colors.primaryDarkHighContrast};
    font-size: 16px;
  }
`;

const FiltersKey = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border: none;
  border-left: ${SCREEN_LINE};
  background: none;
  color: ${colors.primaryDarkHighContrast};
  letter-spacing: 1px;
  -webkit-tap-highlight-color: transparent;

  svg {
    font-size: 16px;
  }

  &[aria-pressed='true'] {
    color: ${colors.white};
  }
`;

const Count = styled.span`
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: ${colors.secondAccent};
  color: ${colors.white};
  font-size: 11px;
  line-height: 18px;
  text-align: center;
`;

// a row of chips scrolled sideways
const ChipLine = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 46px;
  padding: 0 10px;
  overflow: auto hidden;
  scrollbar-width: none;
  border-bottom: ${SCREEN_LINE};

  &::-webkit-scrollbar {
    display: none;
  }

  & > button {
    height: 32px;
    padding: 0 12px;
    font-size: 13px;
  }

  & > button > small {
    font-size: 11px;
    font-weight: 400;
    opacity: 0.75;
  }

  &.subs {
    height: 40px;
    background: #0e151c;
  }

  &.subs > button {
    height: 28px;
    font-size: 12px;
  }

  &.active {
    height: 38px;
  }

  &.active > button:not(${TextKey}) {
    height: 26px;
    padding: 0 8px;
    border-color: transparent;
    background: ${hexToRgba(colors.secondAccent, 0.22)};
    color: ${colors.white};
    font-size: 12px;
  }

  &.active > ${TextKey} {
    font-size: 12px;
  }
`;

const List = styled.div`
  ${screenScrollStyle};
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

// a row of a preset (a tap opens it): the Play of its clip, its name over what it does and is, its star
const Row = styled.div`
  ${screenItemStyle};
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 60px;
  padding: 0 0 0 10px;
  border-radius: 0;
  border-bottom: 1px solid ${hexToRgba(colors.white, 0.04)};
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &[aria-current='true'],
  &[aria-current='true']:hover {
    ${screenLitStyle};
  }
`;

const PlayCell = styled.span`
  flex: none;
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;

  & button {
    width: 40px;
    height: 40px;
    border: 1px solid ${colors.primaryDarkMediumContrast};
  }

  & button svg {
    width: 16px;
    height: 16px;
  }

  & button[aria-pressed='true'] {
    border-color: ${colors.accent};
    color: ${colors.accent};
  }

  // no clip: a dot
  &:empty::after {
    content: '';
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: ${colors.primaryDarkMediumContrast};
  }
`;

const Text = styled.span`
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
`;

const Line = styled.span`
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
`;

const Name = styled.span`
  min-width: 0;
  font-size: 15px;
  font-weight: 600;
  color: ${colors.white};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  [aria-current='true'] & {
    color: ${colors.secondAccent};
  }
`;

const Meta = styled.span`
  ${text12};
  min-width: 0;
  color: #b9c5d0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const Star = styled(FavoriteStar)`
  width: 44px;
  height: 44px;
  font-size: 18px;

  svg {
    font-size: 18px;
  }
`;

// the categories of the list in a row (All first), the subcategories of the one chosen under it (All of it first)
const Categories = ({ browser }: { browser: PresetBrowserState }) => {
  const { filter, changeFilter } = browser;
  const { total, shown, chosen, subcategories, onCategory, onSubcategory } = useCategories(
    browser.categoryCounts,
    filter,
    changeFilter
  );
  const label = (name: string, count?: number) => (
    <>
      {name}
      {count !== undefined && (
        <>
          {' '}
          <small>{count}</small>
        </>
      )}
    </>
  );
  return (
    <>
      <ChipLine role='group' aria-label='Categories'>
        <Chip aria-pressed={filter.category === undefined} onClick={() => onCategory(undefined)}>
          {label('All', total)}
        </Chip>
        {shown.map(({ slug, label: name, count }) => (
          <Chip key={slug} aria-pressed={filter.category === slug} onClick={() => onCategory(slug)}>
            {label(name, count)}
          </Chip>
        ))}
      </ChipLine>
      {chosen && subcategories.length > 0 && (
        <ChipLine className='subs' role='group' aria-label='Subcategories'>
          <Chip
            aria-pressed={filter.subcategory === undefined}
            onClick={() => filter.category && onCategory(filter.category)}
          >
            All {chosen.label}
          </Chip>
          {subcategories.map(({ slug, label: name, count }) => (
            <Chip key={slug} aria-pressed={filter.subcategory === slug} onClick={() => onSubcategory(slug)}>
              {label(name, count)}
            </Chip>
          ))}
        </ChipLine>
      )}
    </>
  );
};

// the filters on, each with its × (taken off), Clear all
const ActiveFilters = ({ browser }: { browser: PresetBrowserState }) => {
  const { filter, changeFilter } = browser;
  if (browser.choices === 0) return null;
  const keys = filterKeys(filter, changeFilter);
  const chip = (key: string, label: string, onRemove: () => void) => (
    <Chip key={key} aria-label={`Remove ${label}`} onClick={onRemove}>
      {label}
      <AiOutlineClose />
    </Chip>
  );
  return (
    <ChipLine className='active' role='group' aria-label='Active filters'>
      {PRESET_TAGS.filter(({ slug }) => filter.tags.includes(slug)).map(({ slug, label }) =>
        chip(slug, label, () => keys.tag(slug))
      )}
      {filter.features.map((feature) =>
        chip(feature, FEATURE_LOOKS[feature].label, () => keys.feature(feature))
      )}
      {filter.origin && chip(filter.origin, ORIGIN_LOOKS[filter.origin].label, () => keys.origin(undefined))}
      <TextKey onClick={browser.clearFilters}>Clear all</TextKey>
    </ChipLine>
  );
};

// a row of the list
const PhoneRow = React.memo((props: RowProps) => {
  const { item, selected, actions } = props;
  const about = [typeOf(item), tagsOf(item)].filter(Boolean).join(' · ');
  return (
    <Row data-preset={item.id} aria-current={selected || undefined} onClick={() => actions.select(item)}>
      <PlayCell>
        <ClipKey {...props} />
      </PlayCell>
      <Text>
        <Line>
          <Name>{item.name}</Name>
          {item.factory && <Badge>Factory</Badge>}
        </Line>
        <Line>
          {MARKED.filter((feature) => item.features.includes(feature)).map((feature) => (
            <FeatureMark key={feature} feature={feature} />
          ))}
          {about && <Meta>{about}</Meta>}
        </Line>
      </Text>
      <Star {...props} />
    </Row>
  );
});

const PhoneList = ({ browser }: { browser: PresetBrowserState }) => {
  const { root, sentinel } = useListScroll(browser);
  return (
    <List ref={root} data-testid='preset-list'>
      {browser.items.map((item, index) => (
        <PhoneRow key={item.id} {...rowProps(browser, item, index)} />
      ))}
      <ListEnd browser={browser} sentinel={sentinel} />
    </List>
  );
};

interface Props {
  browser: PresetBrowserState;
  portrait: boolean;
  // the clip of the card taken into the track: the screen of the clip opens (the browser closes)
  onOpenClip?: () => void;
}

// the browser of the presets on a phone, in place of the screen under the header (the keyboard comes back as it
// closes): the lists, the search and its filters (a sheet over the list), the categories in rows, the list; in portrait
// the player of the selected preset under it and its card in place of the list, in landscape the card beside the list
export const PhoneBrowser = ({ browser, portrait, onOpenClip }: Props) => {
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [cardOpen, setCardOpen] = React.useState(false);
  // (no preset, Init: the card closed, not back over the list with the next one selected)
  if (cardOpen && browser.selected === null) setCardOpen(false);
  const card = portrait && cardOpen;
  return (
    <Root data-testid='phone-browser'>
      <Strip>
        <BarTitle>PRESETS</BarTitle>
        <Spacer />
        <HeaderTabs aria-label='Lists' options={listKeys} value={browser.tab} onChange={browser.chooseList} />
        <CloseKey onClick={browser.close} />
      </Strip>
      <Screen className={cls({ landscape: !portrait })} role='region' aria-label='Presets'>
        {card ? (
          <PresetCard browser={browser} phone onBack={() => setCardOpen(false)} onOpenClip={onOpenClip} />
        ) : (
          <Column>
            <SearchRow>
              <SearchField $search={browser.$search} placeholder={searchHint(browser.tab)} />
              <FiltersKey
                aria-label='Filters'
                aria-expanded={sheetOpen}
                aria-pressed={browser.choices > 0}
                onClick={() => setSheetOpen(true)}
              >
                <MdTune />
                FILTERS
                {browser.choices > 0 && <Count>{browser.choices}</Count>}
              </FiltersKey>
            </SearchRow>
            <Categories browser={browser} />
            <ActiveFilters browser={browser} />
            <PhoneList key={browser.tab} browser={browser} />
            {portrait && <MiniPlayer browser={browser} onOpen={() => setCardOpen(true)} />}
          </Column>
        )}
        {/* (a phone's: no keys, its keys for a finger) */}
        {!portrait && <PresetCard browser={browser} phone onOpenClip={onOpenClip} />}
        {sheetOpen && <FilterSheet browser={browser} onClose={() => setSheetOpen(false)} />}
      </Screen>
    </Root>
  );
};
