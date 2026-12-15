import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { text12, theme } from '@chisper/ui-kit';
import { FEATURE_LOOKS, PRESET_TAGS } from '@chisper/preset-schema';
import {
  Bar,
  BarTitle,
  HeaderTabs,
  screenItemStyle,
  screenLitStyle,
  screenScrollStyle,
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
  tagsOf,
  typeOf,
  useListScroll,
} from './browser-parts';
import { FeatureMark, MARKED } from './feature-icons';
import { FilterSheet } from './filter-sheet';
import { MiniPlayer } from './mini-player';
import { BrowseKeys, PacksSummary } from './packs/browse-keys';
import { PhonePacks } from './packs/phone-packs';
import { ActiveChips, chipLabel, ChipLine, Column, Screen, SearchBar } from './phone-parts';
import { PresetCard } from './preset-card';
import { Badge } from './preset-list';
import { Chip, ORIGIN_LOOKS, useCategories } from './preset-filters';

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

// PRESETS (and PACKS, once there are packs), the lists (the one chosen its icon and label, the others their icons; the
// packs: what they have), ×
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
  return (
    <>
      <ChipLine role='group' aria-label='Categories'>
        <Chip aria-pressed={filter.category === undefined} onClick={() => onCategory(undefined)}>
          {chipLabel('All', total)}
        </Chip>
        {shown.map(({ slug, label: name, count }) => (
          <Chip key={slug} aria-pressed={filter.category === slug} onClick={() => onCategory(slug)}>
            {chipLabel(name, count)}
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
              {chipLabel(name, count)}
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
  return (
    <ActiveChips
      chips={[
        ...PRESET_TAGS.filter(({ slug }) => filter.tags.includes(slug)).map(({ slug, label }) => ({
          key: slug,
          label,
          onRemove: () => keys.tag(slug),
        })),
        ...filter.features.map((feature) => ({
          key: feature,
          label: FEATURE_LOOKS[feature].label,
          onRemove: () => keys.feature(feature),
        })),
        ...(filter.origin
          ? [
              {
                key: filter.origin,
                label: ORIGIN_LOOKS[filter.origin].label,
                onRemove: () => keys.origin(undefined),
              },
            ]
          : []),
      ]}
      onClear={browser.clearFilters}
    />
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
// the player of the selected preset under it and its card in place of the list, in landscape the card beside the list.
// The packs in place of all that on their screen
export const PhoneBrowser = ({ browser, portrait, onOpenClip }: Props) => {
  const { packs } = browser;
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [cardOpen, setCardOpen] = React.useState(false);
  // (no preset, Init: the card closed, not back over the list with the next one selected)
  if (cardOpen && browser.selected === null) setCardOpen(false);
  const card = portrait && cardOpen;
  const onPacks = packs.screen === 'packs';
  return (
    <Root data-testid='phone-browser'>
      <Strip>
        {packs.hasPacks ? (
          <BrowseKeys browser={browser} compact onChange={packs.chooseScreen} />
        ) : (
          <BarTitle>PRESETS</BarTitle>
        )}
        <Spacer />
        {onPacks ? (
          <PacksSummary packs={packs} />
        ) : (
          <HeaderTabs
            aria-label='Lists'
            options={listKeys}
            value={browser.tab}
            onChange={browser.chooseList}
          />
        )}
        <CloseKey onClick={browser.close} />
      </Strip>
      {onPacks ? (
        <PhonePacks browser={browser} portrait={portrait} />
      ) : (
        <Screen className={cls({ landscape: !portrait })} role='region' aria-label='Presets'>
          {card ? (
            <PresetCard browser={browser} phone onBack={() => setCardOpen(false)} onOpenClip={onOpenClip} />
          ) : (
            <Column>
              <SearchBar
                $search={browser.$search}
                placeholder={searchHint(browser.tab)}
                choices={browser.choices}
                sheetOpen={sheetOpen}
                onFilters={() => setSheetOpen(true)}
              />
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
      )}
    </Root>
  );
};
