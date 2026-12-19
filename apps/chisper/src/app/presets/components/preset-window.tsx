import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { Tooltip } from 'antd';
import { AiOutlineIdcard } from 'react-icons/ai';
import { SwitchKey, SwitchKeys, text10, text12, theme } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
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
import { packCount, PACK_SEARCH_HINT } from '../hooks/pack-list';
import { BrowserScreen } from '../hooks/use-pack-browser';
import { PresetBrowserState } from '../hooks/use-preset-browser';
import { usePresets } from '../modules/presets';
import {
  CloseKey,
  countLabel,
  counted,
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
import {
  BulkBar,
  ClaimNote,
  GUEST_MINE_HEADING,
  ListHeading,
  MINE_SORTS,
  mineCount,
  MineInvite,
  VisibilityRows,
} from './own-parts';
import { BrowseKeys, PacksSummary } from './packs/browse-keys';
import { PackCard } from './packs/pack-card';
import { PackFilterGroups, GenreColumn } from './packs/pack-filters';
import { PackGrid } from './packs/pack-grid';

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

// a ref of the root of the window, whether it is narrow and whether it was measured yet: kept alone, so a new size
// renders the window only when that flips (not measured yet: the card beside the list, but nothing closed for it)
const useNarrow = <T extends HTMLElement>() => {
  const ref = React.useRef<T>(null);
  const [narrow, setNarrow] = React.useState<boolean | null>(null);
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
  return [ref, narrow ?? false, narrow !== null] as const;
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

// the window of the presets on a computer: PRESETS (and PACKS, once there are packs), the lists (the packs: what they
// have) and × on its header; the categories and the filters, the list, the card on its screen (a narrow one: the card
// in place of the list while it is open); the genres and the filters, the covers, the card of a pack on the screen of
// the packs
export const PresetWindow = ({ browser, bottom, onOpenClip }: Props) => {
  const { packs } = browser;
  const [root, narrow, measured] = useNarrow<HTMLDivElement>();
  // the card of the selected preset in place of the list (a narrow window; the card of a pack: `cardOpen` of the
  // packs, open on the pack of a link, as on a phone)
  const [cardOpen, setCardOpen] = React.useState(false);
  // (the card beside the list again, or nothing to show, Init: the list, not the card, as the window narrows again)
  if (cardOpen && (!narrow || browser.selected === null)) setCardOpen(false);
  // (the card of the pack of a link stays open until the window is measured: a narrow one shows it)
  const { cardOpen: packOpen, closeCard } = packs;
  React.useEffect(() => {
    if (measured && !narrow && packOpen) closeCard();
  }, [measured, narrow, packOpen, closeCard]);
  const chooseScreen = (screen: BrowserScreen) => {
    setCardOpen(false);
    packs.chooseScreen(screen);
  };
  const onPacks = packs.screen === 'packs';
  return (
    <Root ref={root} $bottom={bottom} role='region' aria-label='Presets' data-testid='preset-window'>
      <Bar>
        {packs.hasPacks ? (
          <BrowseKeys browser={browser} onChange={chooseScreen} />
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
      </Bar>
      <Screen className={narrow ? 'narrow' : undefined}>
        {onPacks ? (
          <PacksScreen browser={browser} narrow={narrow} />
        ) : (
          <PresetsScreen
            browser={browser}
            narrow={narrow}
            cardOpen={cardOpen}
            setCardOpen={setCardOpen}
            onOpenClip={onOpenClip}
          />
        )}
      </Screen>
    </Root>
  );
};

interface ScreenProps {
  browser: PresetBrowserState;
  narrow: boolean;
}

// the sorts of a list on its strip, the one on lit
const SortKeys = <T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { name: string; label: string; hint?: string; value: T }[];
  value: T;
  onChange: (sort: T) => void;
}) => (
  <Sort aria-label={label}>
    {options.map(({ name, label: plate, hint, value: sort }) => (
      <SwitchKey
        key={sort}
        name={name}
        label={plate}
        hint={hint}
        on={value === sort}
        lit={colors.secondAccent}
        onChange={() => onChange(sort)}
      />
    ))}
  </Sort>
);

// CARD: the card of what is chosen in place of the list (a narrow window); `title` says what it opens, or why not
const CardToggle = ({
  title,
  disabled,
  onOpen,
}: {
  title: string;
  disabled: boolean;
  onOpen: () => void;
}) => (
  <Tooltip title={title}>
    <TipWrap>
      <CardKey disabled={disabled} onClick={onOpen}>
        <AiOutlineIdcard />
        CARD
      </CardKey>
    </TipWrap>
  </Tooltip>
);

// the keys of the browser under its list
const KeysHint = ({ play }: { play: string }) => (
  <>
    <kbd>↑</kbd>
    <kbd>↓</kbd>
    <span className='hint'>Step</span>
    <kbd>Space</kbd>
    <span className='hint'>{play}</span>
    <kbd>Esc</kbd>
    <span className='hint'>Close</span>
  </>
);

// what the first sign-in took, over Mine of the account until its ×
const MineClaimNote = () => {
  const [{ $claimNote }, { dismissClaimNote }] = usePresets();
  const claimed = useBehaviorSubject($claimNote);
  return claimed && <ClaimNote claimed={claimed} onDismiss={dismissClaimNote} />;
};

const PresetsScreen = ({
  browser,
  narrow,
  cardOpen,
  setCardOpen,
  onOpenClip,
}: ScreenProps & {
  // the card in place of the list (a narrow window)
  cardOpen: boolean;
  setCardOpen: (open: boolean) => void;
  onOpenClip: () => void;
}) => {
  const { tab, filter, changeFilter, choices } = browser;
  return (
    <>
      <Nav aria-label='Categories and filters'>
        {browser.ownMine && (
          <>
            <GroupHead>Who sees it</GroupHead>
            <VisibilityRows browser={browser} />
          </>
        )}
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
              <SortKeys label='Sort' options={SORTS} value={browser.sort} onChange={browser.setSort} />
            )}
            {browser.ownMine && (
              <SortKeys
                label='Sort'
                options={MINE_SORTS}
                value={browser.mineSort}
                onChange={browser.setMineSort}
              />
            )}
            {narrow && (
              <CardToggle
                title={browser.selected ? 'The card of the selected preset' : 'No preset is open'}
                disabled={browser.selected === null}
                onOpen={() => setCardOpen(true)}
              />
            )}
          </Toolbar>
          {browser.guestMine && <MineInvite />}
          {browser.guestMine && <ListHeading>{GUEST_MINE_HEADING}</ListHeading>}
          {browser.ownMine && <MineClaimNote />}
          {browser.ownMine && <BulkBar browser={browser} />}
          <PresetList key={tab} browser={browser} />
          <Footer>
            <span role='status'>
              {browser.ownMine && browser.total !== null
                ? mineCount(browser.visibilityCounts)
                : browser.guestMine && browser.total !== null
                  ? `${counted(browser.total, 'preset', 'presets')} saved from this browser`
                  : countLabel(browser.total)}
            </span>
            <Spacer />
            <KeysHint play='Play clip' />
          </Footer>
        </Main>
      )}
      {!narrow && <PresetCard browser={browser} onOpenClip={onOpenClip} />}
    </>
  );
};

// the packs: their genres and filters, their covers (searched, sorted), the card of the pack chosen (a narrow window:
// in place of the covers once a cover is clicked)
const PacksScreen = ({ browser, narrow }: ScreenProps) => {
  const { packs } = browser;
  return (
    <>
      <Nav aria-label='Genres and filters'>
        <GroupHead>Genres</GroupHead>
        <GenreColumn packs={packs} />
        <PackFilterGroups packs={packs} />
      </Nav>
      {narrow && packs.cardOpen ? (
        <PackCard browser={browser} onBack={packs.closeCard} />
      ) : (
        <Main>
          <Toolbar>
            <SearchField $search={packs.$search} placeholder={PACK_SEARCH_HINT} />
            <SortKeys label='Sort packs' options={SORTS} value={packs.sort} onChange={packs.setSort} />
            {narrow && (
              <CardToggle
                title={packs.slug ? 'The card of the pack chosen' : 'No pack is chosen'}
                disabled={packs.slug === null}
                onOpen={packs.openCard}
              />
            )}
          </Toolbar>
          <PackGrid packs={packs} />
          <Footer>
            <span role='status'>{packCount(packs.shown.length)}</span>
            <Spacer />
            <KeysHint play='Play' />
          </Footer>
        </Main>
      )}
      {!narrow && <PackCard browser={browser} />}
    </>
  );
};
