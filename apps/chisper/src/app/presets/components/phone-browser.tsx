import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { AiOutlineClose, AiOutlineDelete, AiOutlineGlobal, AiOutlineLock } from 'react-icons/ai';
import { Checkbox, LONG_PRESS, text12, textBold12, theme } from '@chisper/ui-kit';
import { FEATURE_LOOKS, OwnPresetItem, PRESET_TAGS } from '@chisper/preset-schema';
import {
  Bar,
  BarTitle,
  HeaderTabs,
  Key,
  ScreenKey,
  screenItemStyle,
  screenLitStyle,
  screenScrollStyle,
  Spacer,
} from '../../common/components';
import { filterKeys, PresetBrowserState } from '../hooks/use-preset-browser';
import {
  ClipKey,
  CloseKey,
  counted,
  FavoriteStar,
  ListEnd,
  listKeys,
  only,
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
import {
  daysLabel,
  deadlineClass,
  deadlineColors,
  deadlineOf,
  GUEST_MINE_HEADING,
  ListHeading,
  MineInvite,
  visibilityKeyLabel,
  VisibilityToggleChips,
} from './own-parts';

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

// who sees an own preset of an account, in place of its star: a lock (Private, blue) or a globe (Public)
const VisibilityKey = styled(ScreenKey)`
  flex: none;
  width: 44px;
  height: 44px;

  svg {
    font-size: 18px;
  }

  &.private {
    color: ${colors.secondAccent};
  }
`;

// the box of a row chosen (Mine of an account, a long press chose the first) in place of its Play
const PickCell = styled(PlayCell)`
  &:empty::after {
    content: none;
  }
`;

// when the cleanup deletes a preset of a guest, in its line: orange near, green kept
const Deadline = styled.span`
  ${deadlineColors};
`;

// the meta of a row of Mine: of an account who sees it or its listeners, of a guest when it is deleted
const ownMeta = (own: OwnPresetItem) =>
  own.private ? 'Private' : counted(own.uniqueUsers, 'listener', 'listeners');

const DeadlineMeta = ({ expires }: { expires?: string | null }) => {
  const deadline = deadlineOf(expires);
  if (!deadline) return null;
  return (
    <Deadline className={deadlineClass(deadline)}>
      {deadline.kept ? 'kept: it has listeners' : `deleted in ${daysLabel(deadline.days)}`}
    </Deadline>
  );
};

// a key of a row a press of which is its own (its Play, who sees it): no long press of the row
const NO_LONG_PRESS = 'data-no-long-press';
const onKey = (e: React.SyntheticEvent) =>
  e.target instanceof Element && e.target.closest(`[${NO_LONG_PRESS}]`) !== null;

// a long press of a row (a finger held still, not on a key of its own): `onLongPress`, the click after it none
// (`tookClick`); `handlers` of the row
const useRowPress = (onLongPress: (() => void) | undefined) => {
  const timer = React.useRef<number | undefined>(undefined);
  const start = React.useRef<{ x: number; y: number } | null>(null);
  const pressed = React.useRef(false);
  const stop = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };
  React.useEffect(() => stop, []);
  // the click a long press ended with: none
  const tookClick = () => {
    const taken = pressed.current;
    pressed.current = false;
    return taken;
  };
  if (!onLongPress) return { handlers: {}, tookClick };
  const handlers = {
    onPointerDown: (e: React.PointerEvent) => {
      pressed.current = false;
      if (onKey(e)) {
        stop();
        return;
      }
      start.current = { x: e.clientX, y: e.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        pressed.current = true;
        start.current = null;
        onLongPress();
      }, LONG_PRESS);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const at = start.current;
      if (at && Math.hypot(e.clientX - at.x, e.clientY - at.y) > 8) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    // (the menu of a long press on Android, a right click)
    onContextMenu: (e: React.MouseEvent) => {
      if (onKey(e)) return;
      e.preventDefault();
      stop();
      pressed.current = true;
      onLongPress();
    },
  };
  return { handlers, tookClick };
};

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

interface PhoneRowProps extends RowProps {
  // of Mine of an account: the preset as the account has it, its box while choosing (`picking`), a long press chooses
  // it
  own?: OwnPresetItem;
  picking?: boolean;
  checked?: boolean;
  onCheck?: (id: string) => void;
  onPick?: (id: string) => void;
  onVisibility?: (items: OwnPresetItem[], isPrivate: boolean) => void;
  // of Mine of a guest: when it is deleted in its line
  deadline?: boolean;
}

// a row of the list
const PhoneRow = React.memo((props: PhoneRowProps) => {
  const { item, selected, actions, own, picking, checked, onCheck, onPick, onVisibility, deadline } = props;
  const about = own
    ? [typeOf(item), ownMeta(own)].filter(Boolean).join(' · ')
    : deadline
      ? typeOf(item)
      : [typeOf(item), tagsOf(item)].filter(Boolean).join(' · ');
  const press = useRowPress(own && onPick ? () => onPick(item.id) : undefined);
  return (
    <Row
      data-preset={item.id}
      aria-current={selected || undefined}
      onClick={() => {
        if (press.tookClick()) return;
        if (picking && onCheck) onCheck(item.id);
        else actions.select(item);
      }}
      {...press.handlers}
    >
      {picking ? (
        <PickCell onClick={(e) => e.stopPropagation()}>
          <Checkbox
            checked={checked ?? false}
            onChange={() => onCheck?.(item.id)}
            aria-label={`Select “${item.name}”`}
            size={18}
          />
        </PickCell>
      ) : (
        <PlayCell {...{ [NO_LONG_PRESS]: true }}>
          <ClipKey {...props} />
        </PlayCell>
      )}
      <Text>
        <Line>
          <Name>{item.name}</Name>
          {item.factory && <Badge>Factory</Badge>}
        </Line>
        <Line>
          {MARKED.filter((feature) => item.features.includes(feature)).map((feature) => (
            <FeatureMark key={feature} feature={feature} />
          ))}
          {(about || deadline) && (
            <Meta>
              {about}
              {deadline && item.expires !== undefined && (
                <>
                  {about && ' · '}
                  <DeadlineMeta expires={item.expires} />
                </>
              )}
            </Meta>
          )}
        </Line>
      </Text>
      {own && onVisibility ? (
        <VisibilityKey
          {...{ [NO_LONG_PRESS]: true }}
          className={cls({ private: own.private })}
          aria-label={visibilityKeyLabel(own.private)}
          onClick={only(() => onVisibility([own], !own.private))}
        >
          {own.private ? <AiOutlineLock /> : <AiOutlineGlobal />}
        </VisibilityKey>
      ) : (
        <Star {...props} />
      )}
    </Row>
  );
});

const PhoneList = ({ browser, picking }: { browser: PresetBrowserState; picking: boolean }) => {
  const { root, sentinel } = useListScroll(browser);
  const { ownMine, checked, toggleChecked, pick, own } = browser;
  return (
    <List ref={root} data-testid='preset-list'>
      {browser.items.map((item, index) => {
        const owned = ownMine ? browser.ownOf(item.id) : undefined;
        return (
          <PhoneRow
            key={item.id}
            {...rowProps(browser, item, index)}
            {...(owned && {
              own: owned,
              picking,
              checked: checked.has(item.id),
              onCheck: toggleChecked,
              onPick: pick,
              onVisibility: own.setVisibility,
            })}
            deadline={browser.guestMine}
          />
        );
      })}
      <ListEnd browser={browser} sentinel={sentinel} />
    </List>
  );
};

const PickBar = styled.div`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 6px;
  border-bottom: 1px solid ${hexToRgba(colors.white, 0.08)};
  color: ${colors.white};

  & > span {
    flex: 1;
  }
`;

// choosing presets of Mine: ×, how many, ALL
const PickHead = ({ browser, onEnd }: { browser: PresetBrowserState; onEnd: () => void }) => {
  const n = browser.checkedItems.length;
  const all = browser.allChecked;
  return (
    <PickBar role='toolbar' aria-label='Choosing presets'>
      <ScreenKey className='square' aria-label='Stop choosing' onClick={onEnd}>
        <AiOutlineClose />
      </ScreenKey>
      <span role='status'>{n === 0 ? 'None selected' : `${n} selected`}</span>
      <Key aria-pressed={all} onClick={() => browser.checkAll(!all)}>
        ALL
      </Key>
    </PickBar>
  );
};

const PickKeys = styled.div`
  flex: none;
  display: flex;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid ${hexToRgba(colors.white, 0.08)};

  & > button {
    flex: 1;
    height: 44px;
  }

  & > button.square {
    flex: none;
    width: 44px;
  }
`;

// what to do with the presets chosen, in place of the player
const PickActions = ({ browser, onDone }: { browser: PresetBrowserState; onDone: () => void }) => {
  const items = browser.checkedItems;
  return (
    <PickKeys role='group' aria-label='Selected presets'>
      <Key disabled={!browser.canMakePrivate} onClick={() => browser.own.setVisibility(items, true)}>
        <AiOutlineLock />
        MAKE PRIVATE
      </Key>
      <Key disabled={!browser.canMakePublic} onClick={() => browser.own.setVisibility(items, false)}>
        <AiOutlineGlobal />
        MAKE PUBLIC
      </Key>
      <Key
        className='square'
        aria-label='Delete'
        disabled={!browser.canDelete}
        onClick={() => browser.own.remove(items, onDone)}
      >
        <AiOutlineDelete />
      </Key>
    </PickKeys>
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
  // choosing presets of Mine of an account: from a long press of a row until ×
  const picking = browser.ownMine && (browser.checked.size > 0 || browser.picking);
  const endPicking = () => {
    browser.checkAll(false);
    browser.setPicking(false);
  };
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
              {picking ? (
                <PickHead browser={browser} onEnd={endPicking} />
              ) : (
                <SearchBar
                  $search={browser.$search}
                  placeholder={searchHint(browser.tab)}
                  choices={browser.choices}
                  sheetOpen={sheetOpen}
                  onFilters={() => setSheetOpen(true)}
                />
              )}
              {browser.ownMine && (
                <ChipLine role='group' aria-label='Who sees it'>
                  <VisibilityToggleChips browser={browser} />
                </ChipLine>
              )}
              <Categories browser={browser} />
              {browser.guestMine && <MineInvite compact />}
              {browser.guestMine && <ListHeading>{GUEST_MINE_HEADING}</ListHeading>}
              <ActiveFilters browser={browser} />
              <PhoneList key={browser.tab} browser={browser} picking={picking} />
              {picking ? (
                <PickActions browser={browser} onDone={endPicking} />
              ) : (
                portrait && <MiniPlayer browser={browser} onOpen={() => setCardOpen(true)} />
              )}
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
