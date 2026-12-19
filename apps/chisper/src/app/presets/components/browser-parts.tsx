import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { Input, Tooltip } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import {
  AiFillStar,
  AiOutlineClose,
  AiOutlineHistory,
  AiOutlineSearch,
  AiOutlineStar,
  AiOutlineUnorderedList,
  AiOutlineUser,
} from 'react-icons/ai';
import { text12, theme } from '@chisper/ui-kit';
import {
  categoryPath,
  ClaimResponse,
  PresetInfo,
  PresetListItem,
  PresetSort,
  tagLabel,
} from '@chisper/preset-schema';
import { PrimitiveBS, useBehaviorSubject } from '@chisper/rxjs-react';
import { Choice, Key, RetryKey, ScreenKey, ScreenTheme, TipWrap } from '../../common/components';
import { ListTab, PresetBrowserState, RowActions } from '../hooks/use-preset-browser';
import { BROWSER_SEARCH_ATTR } from '../hooks/use-browser-keys';
import { PlayIcon, StopIcon } from './feature-icons';

const { colors } = theme;

// the window of a computer (its container `preset-window`) narrower: the columns beside its list narrower (narrow, the
// card in place of the list: `NARROW_WIDTH` of the window)
export const NARROWER_WINDOW = '@container preset-window (max-width: 1180px)';

// the lists of the browser, All (every preset) then those of this browser: the icon and the label of its tab, its name
// where the label says less
export const LISTS: Record<ListTab, { icon: React.ReactNode; label: string; name?: string }> = {
  all: { icon: <AiOutlineUnorderedList />, label: 'All', name: 'All presets' },
  favorites: { icon: <AiOutlineStar />, label: 'Favorites' },
  recent: { icon: <AiOutlineHistory />, label: 'Recent' },
  mine: { icon: <AiOutlineUser />, label: 'Mine' },
};

// the tabs of the lists in the header: an icon and its label each (a class to hide the label of those not chosen on
// a phone: the tab named by its name or its label)
export const listKeys: Choice<ListTab>[] = (Object.keys(LISTS) as ListTab[]).map((value) => {
  const { icon, label, name = label } = LISTS[value];
  return {
    value,
    name,
    label: (
      <>
        {icon}
        <span className='label'>{label}</span>
      </>
    ),
  };
});

// the sorts of the list of every preset: their names, their labels on the plate, what they do
export const SORTS: { name: string; label: string; hint: string; value: PresetSort }[] = [
  {
    name: 'Popular',
    label: 'POPULAR',
    hint: 'Featured first, then by the share of listeners who stay',
    value: 'popular',
  },
  { name: 'New', label: 'NEW', hint: 'The newest first', value: 'new' },
  { name: 'A–Z', label: 'A–Z', hint: 'By name', value: 'name' },
];

// the placeholder of the search of a list
export const searchHint = (tab: ListTab) =>
  tab === 'all' ? 'Search all presets' : `Search ${LISTS[tab].label}`;

// a number of things: "1 preset", "3 presets"
export const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// what a first sign-in took into the account: "3 presets saved in this browser and 12 favorites"
export const claimedParts = ({ presets, clips, favorites }: ClaimResponse) => {
  const saved = [
    ...(presets > 0 ? [counted(presets, 'preset', 'presets')] : []),
    ...(clips > 0 ? [counted(clips, 'clip', 'clips')] : []),
  ];
  return [
    ...(saved.length > 0 ? [`${saved.join(' and ')} saved in this browser`] : []),
    ...(favorites > 0 ? [counted(favorites, 'favorite', 'favorites')] : []),
  ].join(' and ');
};

// a day: "17 Dec", of another year "17 Dec 2025"
export const shortDate = (at: string, now = new Date()) => {
  const date = new Date(at);
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
};

// the presets of a list as a number (null: not known yet)
export const countLabel = (total: number | null) =>
  total === null ? '' : `${total.toLocaleString('en-US')} ${total === 1 ? 'preset' : 'presets'}`;

// its number in the list, as the programs of a synth are
export const programOf = (index: number) => String(index + 1).padStart(3, '0');

// what a preset is: its category and subcategory, its tags
export const typeOf = ({ category, subcategory }: PresetInfo) =>
  category ? categoryPath(category, subcategory) : '';
export const tagsOf = ({ tags }: PresetInfo) => tags.map(tagLabel).join(' · ');

// (no outline of its own: the strip it is on is its frame)
const Search = styled(Input)`
  && {
    outline: none;
  }
`;

// the field of the search: what is typed stays in it (a key renders the field alone), the browser takes it trimmed
// once the typing pauses; the up and down arrows step the list from it (BROWSER_SEARCH_ATTR)
export const SearchField = ({
  $search,
  placeholder,
}: {
  $search: PrimitiveBS<string>;
  placeholder: string;
}) => (
  <ScreenTheme>
    <Search
      variant='borderless'
      prefix={<AiOutlineSearch />}
      placeholder={placeholder}
      allowClear
      {...{ [BROWSER_SEARCH_ATTR]: true }}
      value={useBehaviorSubject($search)}
      onChange={(e) => $search.next(e.target.value)}
    />
  </ScreenTheme>
);

// the close of a window of the synth: × on its header
export const CloseKey = ({ onClick }: { onClick: () => void }) => (
  <Tooltip title='Close the presets (Esc)'>
    <Key className='square' aria-label='Close' onClick={onClick}>
      <AiOutlineClose />
    </Key>
  </Tooltip>
);

// a key of a row acts alone: the row isn't clicked
export const only = (action: () => void) => (e: React.MouseEvent) => {
  e.stopPropagation();
  action();
};

// a key off (`reason`: why; null: on) with its reason in a tooltip, else none
export const BlockedTip = ({ reason, children }: { reason: string | null; children: React.ReactElement }) =>
  reason === null ? (
    children
  ) : (
    <Tooltip title={reason}>
      <TipWrap>{children}</TipWrap>
    </Tooltip>
  );

// what a row of a list shows of the browser, as values: a row (a memo) renders again only as one of them changes
export interface RowProps {
  item: PresetListItem;
  index: number;
  // it is the selected preset
  selected: boolean;
  // its clip is heard
  playing: boolean;
  // why no clip can play now (null: it can)
  blocked: string | null;
  favorite: boolean;
  actions: RowActions;
}

export const rowProps = (browser: PresetBrowserState, item: PresetListItem, index: number): RowProps => ({
  item,
  index,
  selected: item.id === browser.selectedId,
  playing: browser.auditioning === item.id,
  blocked: browser.auditionBlocked,
  favorite: browser.favorites.has(item.id),
  actions: browser.rowActions,
});

// the Play of the clip of a row (none without a clip): a key of the screen (lit while it plays), off with the reason
// in a tooltip while the track can't play a clip
export const ClipKey = ({ item, playing, blocked, actions }: RowProps) => {
  if (!item.features.includes('clip')) return null;
  const reason = playing ? null : blocked;
  return (
    <BlockedTip reason={reason}>
      <ScreenKey
        className='square'
        aria-label={playing ? 'Stop its clip' : 'Play its clip'}
        aria-pressed={playing}
        disabled={reason !== null}
        onClick={only(playing ? actions.stopListening : () => actions.listen(item))}
      >
        {playing ? <StopIcon /> : <PlayIcon />}
      </ScreenKey>
    </BlockedTip>
  );
};

// its star: dim, yellow while it is in Favorites
const StarKey = styled(ScreenKey)`
  &[aria-pressed='false'] {
    color: ${hexToRgba(colors.primaryDarkHighContrast, 0.45)};
  }

  &[aria-pressed='true'],
  &[aria-pressed='true']:hover {
    color: ${colors.thirdAccent};
  }
`;

// the star of a row: its preset into Favorites or out of them
export const FavoriteStar = ({
  item,
  favorite,
  actions,
  className,
}: Pick<RowProps, 'item' | 'favorite' | 'actions'> & { className?: string }) => (
  <StarKey
    className={cls('square', className)}
    aria-label={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
    aria-pressed={favorite}
    onClick={only(() => actions.toggleFavorite(item.id))}
  >
    {favorite ? <AiFillStar /> : <AiOutlineStar />}
  </StarKey>
);

const Note = styled.div`
  ${text12};
  display: flex;
  justify-content: center;
  gap: 6px;
  padding: 16px;
  color: ${colors.primaryDarkHighContrast};
`;

// under the rows of a list: the spinner while it loads, Retry where it (or its next page) failed, the note of an
// empty one; the sentinel of its next page (`useListScroll`)
export const ListEnd = ({
  browser: { loading, retry, items, empty, hasMore },
  sentinel,
}: {
  browser: PresetBrowserState;
  sentinel: React.RefObject<HTMLDivElement | null>;
}) => (
  <>
    {loading && (
      <Note>
        <LoadingOutlined aria-label='Loading' />
      </Note>
    )}
    {!loading && retry && (
      <Note role='alert'>
        Couldn't load the presets
        <RetryKey onClick={retry}>Retry</RetryKey>
      </Note>
    )}
    {!loading && !retry && items.length === 0 && <Note>{empty}</Note>}
    {hasMore && !retry && <div ref={sentinel} style={{ height: 1, flex: 'none' }} />}
  </>
);

// infinite scroll: the next page once the end of the list `root` is visible (the sentinel of `ListEnd`); the selected
// row in view (an arrow stepped to it, the list opened on it): once a preset, as soon as its row is there (a page
// loaded after it doesn't scroll back to it)
export const useListScroll = ({ hasMore, loading, loadMore, selectedId, items }: PresetBrowserState) => {
  const root = React.useRef<HTMLDivElement>(null);
  const sentinel = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!hasMore || loading || !sentinel.current) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && loadMore(), {
      root: root.current,
    });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [hasMore, loading, loadMore]);

  const shown = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (!selectedId || shown.current === selectedId || !root.current) return;
    const row = [...root.current.querySelectorAll<HTMLElement>('[data-preset]')].find(
      (element) => element.dataset['preset'] === selectedId
    );
    if (!row) return;
    shown.current = selectedId;
    row.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId, items]);
  return { root, sentinel };
};
