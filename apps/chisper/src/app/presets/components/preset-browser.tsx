import React from 'react';
import { styled } from 'styled-components';
import { uniqBy } from 'lodash';
import { Input } from 'antd';
import {
  AiOutlineFilter,
  AiOutlineHistory,
  AiOutlineSearch,
  AiOutlineStar,
  AiOutlineUnorderedList,
  AiOutlineUser,
} from 'react-icons/ai';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { SwitchKey, SwitchKeys, theme } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import {
  countPresets,
  hasContent,
  isFiltered,
  matchesPresetFilter,
  PresetListItem,
  PresetSort,
} from '@chisper/preset-schema';
import {
  Bar,
  Choice,
  Dialog,
  DialogScreen,
  DirtyDot,
  HeaderTabs,
  Key,
  SCREEN_LINE,
  ScreenHead,
  ScreenKey,
  Spacer,
} from '../../common/components';
import { featureUsed } from '../../common/services/analytics';
import { AuditionBlock, useTrack } from '../../synth/track/modules/track';
import { INIT_NAME, keepOrder, stepIndex, usePresets } from '../modules/presets';
import { useBrowserKeys } from '../hooks/use-browser-keys';
import { useDebounced } from '../hooks/use-debounced';
import { getPresetCounts, getPresetsByIds, listPresets } from '../services';
import { CurrentInfo } from './current-info';
import { EditedPreset, InfoDialog } from './info-dialog';
import { CategoryBar, FilterChange, FilterChoice, FilterPanel } from './preset-filters';
import { NARROW, PresetKeys } from './preset-keys';
import { PresetList } from './preset-list';

const SEARCH_DEBOUNCE_MS = 300;

const { colors } = theme;

// the list on the screen: of every preset (of the server), or one of this browser
type ListTab = 'all' | 'favorites' | 'recent' | 'mine';

const NO_IDS: string[] = [];

// a list of the screen failing is seen: reported (app/query-client.ts)
const LIST_LOAD = { load: 'preset_list' };

// the keys of the sort: their names, their labels on the plate, what they do
const sortOptions: { name: string; label: string; hint: string; value: PresetSort }[] = [
  {
    name: 'Popular',
    label: 'POPULAR',
    hint: 'Featured first, then by the share of listeners who stay',
    value: 'popular',
  },
  { name: 'New', label: 'NEW', hint: 'The newest first', value: 'new' },
  { name: 'A–Z', label: 'A–Z', hint: 'By name', value: 'name' },
];

// the lists of the screen, All (every preset) then those of this browser: the icon and the label of its key, its name
// where the label says less, its note while it is empty
const LISTS: Record<ListTab, { icon: React.ReactNode; label: string; name?: string; empty: string }> = {
  all: { icon: <AiOutlineUnorderedList />, label: 'All', name: 'All presets', empty: 'No presets' },
  favorites: {
    icon: <AiOutlineStar />,
    label: 'Favorites',
    empty: 'No favorites yet: the star of a preset adds it here',
  },
  recent: { icon: <AiOutlineHistory />, label: 'Recent', empty: 'No presets opened yet' },
  mine: { icon: <AiOutlineUser />, label: 'Mine', empty: 'No presets saved from this browser' },
};

// the tabs of the lists on the right of the header, the title alone on its left: the one chosen a white key; on a phone
// the others their icons alone
const ListKeys = styled.div`
  flex: none;
  display: flex;
  margin: 0 4px 0 auto;

  ${NARROW} {
    [role='radio'] {
      padding: 0 6px;
    }

    [role='radio'][aria-checked='false'] .label {
      display: none;
    }
  }
`;

// the keys of the lists in the header: an icon and its label each (the label on a phone only on the one chosen: the
// key named by its name or its label)
const listKeys: Choice<ListTab>[] = (Object.keys(LISTS) as ListTab[]).map((value) => {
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

const Ellipsis = styled.span`
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// the categories on the left, the list on the right; as high whatever it shows (the dialog doesn't jump between the
// lists, the filters open take room from the list); on a phone the categories in a row over the list
const Body = styled.div`
  flex: none;
  height: calc(50vh + 30px);
  min-height: 0;
  display: flex;

  ${NARROW} {
    height: calc(50vh + 62px);
    flex-direction: column;
  }
`;

// the strip over the list, the list, the filters between them while open
const Main = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

// a strip over the list as the strips of values over the wave of an oscillator: the search, the keys of the sort, the
// key of the filters, a line between them and under it; the icon of the field in the blue of the screen
const Toolbar = styled(ScreenHead)`
  height: 30px;
  align-items: stretch;

  .ant-input-affix-wrapper {
    align-self: center;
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
    padding: 0 10px;
  }
`;

// the key of the filters: a cell of the strip, how many are on beside its icon
const FiltersKey = styled(ScreenKey)`
  height: auto;
  min-width: 32px;
  padding: 0 9px;
  justify-content: center;
  border-left: ${SCREEN_LINE};
  border-radius: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
`;

// the preset playing: its name, a blue dot while it is changed (as the dot of a clip not saved)
const Current = styled.span`
  min-width: 0;
  display: flex;
  align-items: center;
  padding-left: 2px;
`;

// why the clip of a row can't play now
const AUDITION_BLOCKS: Record<AuditionBlock, string> = {
  rec: 'Not while REC records',
  midi: 'Not while a MIDI Clock leads the tempo',
};

interface QueryState {
  isError: boolean;
  isFetching: boolean;
}

// a query of a list that failed, asked again: the list loads
const refetching = ({ isError, isFetching }: QueryState) => isError && isFetching;

// what asks a query that failed again (undefined: it didn't fail, or it is asked again)
const failed = ({ isError, isFetching }: QueryState, again: () => unknown) =>
  isError && !isFetching ? () => void again() : undefined;

// the field of the search: what is typed stays in it (a key renders no list), the browser gets it trimmed once the
// typing pauses
const SearchField = ({ placeholder, onSearch }: { placeholder: string; onSearch: (q: string) => void }) => {
  const [search, setSearch] = React.useState('');
  const q = useDebounced(search.trim(), SEARCH_DEBOUNCE_MS);
  React.useEffect(() => onSearch(q), [q, onSearch]);
  return (
    <Input
      variant='borderless'
      prefix={<AiOutlineSearch />}
      placeholder={placeholder}
      allowClear
      value={search}
      onChange={(e) => setSearch(e.target.value)}
    />
  );
};

interface Props {
  open: boolean;
  // a dialog over it (Save, ⌘S): its keys are that dialog's
  covered?: boolean;
  onClose: () => void;
}

export const PresetBrowser = ({ open, covered = false, onClose }: Props) => {
  const [
    { $current, $currentInfo, $opening, $dirty, $favorites, $recent, $mine, $auditioning },
    { loadById, setList, audition, stopAudition },
  ] = usePresets();
  const [{ $auditionBlocked, $armed, $clip }, { play: playTrack, stop: stopTrack }] = useTrack();
  const current = useBehaviorSubject($current);
  const currentInfo = useBehaviorSubject($currentInfo);
  const opening = useBehaviorSubject($opening);
  const dirty = useBehaviorSubject($dirty);
  const favorites = useBehaviorSubject($favorites);
  const recent = useBehaviorSubject($recent);
  const mine = useBehaviorSubject($mine);
  const auditioning = useBehaviorSubject($auditioning);
  const auditionBlock = useBehaviorSubject($auditionBlocked);
  const [tab, setTab] = React.useState<ListTab>('all');
  const [q, setQ] = React.useState('');
  // the sort of the list of every preset, kept across categories
  const [sort, setSort] = React.useState<PresetSort>('popular');
  // the filter of the server (the search apart: the list of every preset sends it, those of this browser are filtered
  // and searched here)
  const [filter, setFilter] = React.useState<FilterChoice>({ tags: [], features: [] });
  const [filtersOpen, setFiltersOpen] = React.useState(false);
  // the preset whose info is edited (null: none)
  const [editing, setEditing] = React.useState<EditedPreset | null>(null);
  // Play on (its key, Space): a step of the arrows plays the clip of the next preset, one without a clip the loop of
  // the track (none: it opens silent, Play stays on); off by Space, Stop, a click on a row, the list closed, the track
  // unable to play a clip (REC, MIDI Clock)
  const playMode = React.useRef(false);
  // Recent in the order it had as its list opened, while it is open: an opening takes no row up (the arrows go down
  // it, a row clicked stays under the pointer); one new to it comes first
  const recentOrder = React.useRef(recent);
  const recentShown = React.useMemo(
    () => (recentOrder.current = open && tab === 'recent' ? keepOrder(recentOrder.current, recent) : recent),
    [open, tab, recent]
  );
  // the lists of this browser: its own ids, filtered here
  const ownIds: Partial<Record<ListTab, string[]>> = { favorites, recent: recentShown, mine };
  const personal = tab !== 'all';

  // the clip heard stops with the list closed
  React.useEffect(() => {
    if (open) return;
    playMode.current = false;
    stopAudition();
  }, [open, stopAudition]);

  React.useEffect(() => {
    if (auditionBlock) playMode.current = false;
  }, [auditionBlock]);

  const choices = filter.tags.length + filter.features.length + (filter.origin ? 1 : 0);

  const counts = useQuery({
    queryKey: ['presets', 'counts'],
    queryFn: getPresetCounts,
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });

  const all = useInfiniteQuery({
    queryKey: ['presets', 'list', q, sort, filter],
    queryFn: ({ pageParam }) => listPresets({ ...filter, q, sort, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: open && tab === 'all',
    staleTime: 60 * 1000,
    meta: LIST_LOAD,
  });
  // each preset once: one whose score moved between two pages (the scores are counted again every 30 minutes) may come
  // again in the next one
  const allItems = React.useMemo(
    () => uniqBy(all.data?.pages.flatMap((page) => page.items) ?? [], 'id'),
    [all.data]
  );

  // the ids of the list of this browser open, asked for as a set (Recent moved by an opening asks nothing), shown in
  // their order; the rows known stay while a changed set is asked for (a star taken off: none missing)
  const ids = ownIds[tab] ?? NO_IDS;
  const idSet = React.useMemo(() => [...ids].sort(), [ids]);
  const own = useQuery({
    queryKey: ['presets', 'ids', idSet],
    queryFn: () => getPresetsByIds(idSet),
    enabled: open && personal && idSet.length > 0,
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
    meta: LIST_LOAD,
  });
  // its rows known, filtered; whether the rows of the list before stand in for some missing (it loads); the counts of
  // its categories (null: not known yet, nor while those rows stand in: the counts of the presets of both lists alone)
  const [ownItems, ownStale, ownCounts] = React.useMemo(() => {
    const byId = new Map(own.data?.map((item) => [item.id, item]));
    const known = ids.flatMap((id) => byId.get(id) ?? []);
    const shown = known.filter((item) => matchesPresetFilter(item, { ...filter, q }));
    const stale = own.isPlaceholderData && ids.some((id) => !byId.has(id));
    const counted = ids.length === 0 || (own.data !== undefined && !stale);
    return [shown, stale, counted ? countPresets(known) : null];
  }, [own.data, own.isPlaceholderData, ids, filter, q]);

  // the list of the tab, whether it loads, what loads it again where it failed (a Retry of the list instead of its
  // empty note; loading again after a failure too)
  const [items, loading, retry]: [PresetListItem[], boolean, (() => void) | undefined] =
    tab === 'all'
      ? [
          allItems,
          all.isLoading || all.isFetchingNextPage || refetching(all),
          failed(all, all.isFetchNextPageError ? all.fetchNextPage : all.refetch),
        ]
      : [ownItems, own.isLoading || ownStale || refetching(own), failed(own, own.refetch)];

  // the selected preset: the one being opened, else the current one (lit in the list); as it is now for a key (a
  // step before the render of the one before)
  const selectedId = opening?.id ?? current?.id;
  const selectedNow = () => $opening.value?.id ?? $current.value?.id;
  const playable = (item: PresetListItem) => item.features.includes('clip') && !auditionBlock;

  // the preset is applied right away, the modal stays open to compare sounds (◀ ▶ walk this list; loadById opens the
  // preset of a link too: the use is the click's); a clip heard stops
  const openItem = (item: PresetListItem) => {
    stopAudition();
    featureUsed('preset', 'open');
    setList(items);
    loadById(item.id);
  };
  const select = (item: PresetListItem) => {
    playMode.current = false;
    openItem(item);
  };
  // its preset opens as a click would, its clip plays
  const listen = (item: PresetListItem) => {
    playMode.current = true;
    setList(items);
    audition(item.id);
  };
  const stopListening = () => {
    playMode.current = false;
    stopAudition();
  };

  // Space: Play off, or on with the clip of the selected preset (none: nothing to play)
  // the loop of the track (the piano roll) under a preset without a clip, as the Space of the track plays it: none
  // without notes nor lines
  const playLoop = () => {
    if ($armed.value || !hasContent($clip.value)) return;
    playMode.current = true;
    playTrack();
  };

  // Space: what plays stops (a clip heard, the loop of the track), else the clip of the selected preset plays, without
  // one (or unable to: REC, a MIDI Clock) the loop of the track
  const togglePlay = () => {
    if (playMode.current || $auditioning.value !== null || $armed.value) {
      stopListening();
      if ($armed.value) stopTrack();
      return;
    }
    const id = selectedNow();
    const item = items.find((other) => other.id === id);
    if (item && playable(item)) return listen(item);
    // the current preset, not in this list
    if (!item && id && $current.value?.id === id && $current.value.clipId && !auditionBlock) {
      playMode.current = true;
      return audition(id);
    }
    playLoop();
  };
  // an arrow: the preset after or before the selected one in this list (not in it: the first or the last), its clip
  // heard while Play is on
  const step = (direction: 1 | -1) => {
    if (items.length === 0) return;
    const id = selectedNow();
    const index = items.findIndex((item) => item.id === id);
    const next = stepIndex(items.length, index, direction, false);
    if (next === index) return;
    const item = items[next];
    if (!playMode.current) return openItem(item);
    if (playable(item)) return listen(item);
    // (a clip heard stops: the loop of the track is back, stopped)
    openItem(item);
    playLoop();
  };
  useBrowserKeys(open && !covered && editing === null, { onToggle: togglePlay, onStep: step });

  const changeFilter: FilterChange = (patch, used) => {
    if (used) featureUsed('preset', used);
    setFilter({ ...filter, ...patch });
  };
  // a key of the header: its list (All: every preset again)
  const chooseList = (list: ListTab) => {
    if (list === 'favorites') featureUsed('preset', 'favorites');
    setTab(list);
  };

  // the opened preset as Edit info of the strip takes it: its info as known (a Save may have changed it since its
  // row was loaded), else its row (none: no Edit info)
  const edited: EditedPreset | null = current
    ? currentInfo
      ? { id: current.id, name: current.name, ...currentInfo }
      : (items.find((item) => item.id === current.id) ?? null)
    : null;
  // a row as Edit info takes it: of the opened preset with its info as known
  const editRow = (item: PresetListItem) => {
    const info = item.id === $current.value?.id ? $currentInfo.value : null;
    setEditing(info ? { ...item, ...info } : item);
  };

  const { fetchNextPage } = all;
  const loadMore = React.useCallback(() => fetchNextPage(), [fetchNextPage]);
  const favoriteIds = React.useMemo(() => new Set(favorites), [favorites]);
  const mineIds = React.useMemo(() => new Set(mine), [mine]);

  return (
    <Dialog
      title='Presets'
      headerKeys={
        <ListKeys>
          <HeaderTabs aria-label='Lists' options={listKeys} value={tab} onChange={chooseList} />
        </ListKeys>
      }
      open={open}
      onCancel={onClose}
      width={760}
    >
      <DialogScreen>
        <Body>
          {/* the categories of every preset, or of the list of this browser: those it has, how many of it in each */}
          <CategoryBar
            counts={personal ? ownCounts : (counts.data ?? null)}
            filter={filter}
            onChange={changeFilter}
          />
          <Main>
            <Toolbar>
              <SearchField
                placeholder={personal ? `Search ${LISTS[tab].label}` : 'Search all presets'}
                onSearch={setQ}
              />
              {!personal && (
                <Sort aria-label='Sort'>
                  {sortOptions.map(({ name, label, hint, value }) => (
                    <SwitchKey
                      key={value}
                      name={name}
                      label={label}
                      hint={hint}
                      on={sort === value}
                      lit={colors.secondAccent}
                      onChange={() => setSort(value)}
                    />
                  ))}
                </Sort>
              )}
              {/* the key of the filters: lit while one is on, how many on it */}
              <FiltersKey
                aria-label='Filters'
                aria-expanded={filtersOpen}
                aria-pressed={choices > 0}
                onClick={() => setFiltersOpen(!filtersOpen)}
              >
                <AiOutlineFilter />
                {choices > 0 && choices}
              </FiltersKey>
            </Toolbar>
            {filtersOpen && <FilterPanel filter={filter} onChange={changeFilter} />}
            <PresetList
              key={tab}
              items={items}
              currentId={selectedId}
              loading={loading}
              hasMore={tab === 'all' && all.hasNextPage}
              onLoadMore={loadMore}
              onRetry={retry}
              onSelect={select}
              empty={q || isFiltered(filter) ? 'No presets' : LISTS[tab].empty}
              favorites={favoriteIds}
              auditioning={auditioning}
              auditionBlocked={auditionBlock && AUDITION_BLOCKS[auditionBlock]}
              onAudition={listen}
              onStopAudition={stopListening}
              editable={mineIds}
              onEditInfo={editRow}
            />
          </Main>
        </Body>
        <CurrentInfo
          keys={
            current && (
              <PresetKeys
                key={current.id}
                id={current.id}
                favorite={favoriteIds.has(current.id)}
                onEditInfo={mineIds.has(current.id) && edited ? () => setEditing(edited) : undefined}
              />
            )
          }
        />
      </DialogScreen>
      <Bar>
        <Current>
          <Ellipsis>{current?.name ?? INIT_NAME}</Ellipsis>
          {dirty && <DirtyDot title='Changed' role='img' aria-label='Changed' />}
        </Current>
        <Spacer />
        <Key onClick={onClose}>Done</Key>
      </Bar>
      <InfoDialog preset={editing} onClose={() => setEditing(null)} />
    </Dialog>
  );
};
