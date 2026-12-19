import React from 'react';
import { uniqBy } from 'lodash';
import { distinctUntilChanged, map } from 'rxjs';
import { InfiniteData, keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import {
  countPresets,
  EMPTY_PRESET_INFO,
  hasContent,
  isFiltered,
  matchesPresetFilter,
  OwnPresetItem,
  PRESET_FEATURES,
  Clip,
  PresetCounts,
  PresetFeature,
  PresetFilter,
  PresetInfo,
  PresetListItem,
  PresetPack,
  PresetsPage,
  PresetSort,
  PresetTag,
  TAG_SLUGS,
} from '@chisper/preset-schema';
import { useAccountKey } from '../../account/hooks/use-signed-in';
import { featureUsed } from '../../common/services/analytics';
import type { SavedPreset } from '../../synth/track/components/export-wav-dialog';
import { AuditionBlock, useTrack } from '../../synth/track/modules/track';
import { useTableReplaceGuard } from '../../synth/wave-table-editor/edited-tables';
import {
  CurrentPreset,
  keepOrder,
  ListedPreset,
  OpenedPreset,
  OpeningPreset,
  selectedOf,
  stepIndex,
  usePresets,
} from '../modules/presets';
import { getPresetCounts, getPresetsByIds, listPresets, queryPreset } from '../services';
import type { EditedPreset } from '../components/info-dialog';
import { isDeletable, useOwnActions } from '../components/own-dialogs';
import { useBrowserKeys } from './use-browser-keys';
import { usePackBrowser } from './use-pack-browser';
import { failed, refetching, useSearch } from './list-query';

// the list of the browser: of every preset (of the server), or one of this browser
export type ListTab = 'all' | 'favorites' | 'recent' | 'mine';

// the note of a list of this browser while it is empty: how to fill it
const LIST_EMPTY: Record<ListTab, string> = {
  all: 'No presets',
  favorites: 'No favorites yet: the star of a preset adds it here',
  recent: 'No presets opened yet',
  mine: 'No presets saved from this browser',
};

// Mine of an account: its presets, who sees each (all, private, public), by what
export type VisibilityFilter = 'all' | 'private' | 'public';
export type MineSort = 'new' | 'name' | 'listeners';

const MINE_EMPTY = 'No presets in your profile yet: Save keeps one here';

// names in the order of a list, whatever their case and accents (one collator: localeCompare with options makes one
// a call)
const NAME_ORDER = new Intl.Collator('en', { sensitivity: 'base' });

// (New: as the server gives them, the newest first)
const byMineSort: Record<Exclude<MineSort, 'new'>, (a: OwnPresetItem, b: OwnPresetItem) => number> = {
  name: (a, b) => NAME_ORDER.compare(a.name, b.name),
  listeners: (a, b) => b.uniqueUsers - a.uniqueUsers,
};

// the filter of the lists as the browser has it (the search apart)
export interface FilterChoice extends Omit<PresetFilter, 'q'> {
  tags: PresetTag[];
  features: PresetFeature[];
}

// a choice of the filter and its use (none: a choice taken off)
export type FilterChange = (patch: Partial<FilterChoice>, used?: 'category' | 'tag' | 'filter') => void;

const NO_FILTER: FilterChoice = { tags: [], features: [] };

// a list with `value` in it once (or out of it), in the order of `all`: the same choices are one query
export const toggled = <T>(all: readonly T[], list: readonly T[], value: T) =>
  all.filter((item) => (item === value) !== list.includes(item));

// the tags, what the presets do and whose they are of a filter (not the category: its own column)
const filterChoices = ({ tags, features, origin }: FilterChoice) =>
  tags.length + features.length + (origin ? 1 : 0);

// the choices of the filters but the category, one at a time (the chips and the sheet of a phone, the column)
export const filterKeys = (filter: FilterChoice, onChange: FilterChange) => ({
  tag: (tag: PresetTag) =>
    onChange({ tags: toggled(TAG_SLUGS, filter.tags, tag) }, filter.tags.includes(tag) ? undefined : 'tag'),
  feature: (feature: PresetFeature) =>
    onChange(
      { features: toggled(PRESET_FEATURES, filter.features, feature) },
      filter.features.includes(feature) ? undefined : 'filter'
    ),
  origin: (origin: FilterChoice['origin']) => onChange({ origin }, origin && 'filter'),
});

// the list of every preset failing is seen: reported (app/query-client.ts)
const LIST_LOAD = { load: 'preset_list' };

const NO_IDS: string[] = [];

// why the clip of a preset can't play now
const AUDITION_BLOCKS: Record<AuditionBlock, string> = {
  rec: 'Not while REC records',
  midi: 'Not while a MIDI Clock leads the tempo',
};

export const infoOf = ({ category, subcategory, description, tags }: PresetInfo): PresetInfo => ({
  category,
  subcategory,
  description,
  tags,
});

// the rows of the pages of the list of every preset, each preset once: one whose score moved between two pages (the
// scores are counted again every 30 minutes) may come again in the next one
const pageItems = (data: InfiniteData<PresetsPage> | undefined) =>
  uniqBy(data?.pages.flatMap((page) => page.items) ?? [], 'id');

// what the presets model knows of the preset opening and of the current one
interface Known {
  current: CurrentPreset | null;
  opening: OpeningPreset | null;
  opened: OpenedPreset | null;
}

// whether a preset has a clip as known now: the one opening by the answer of its opening, the current one (none opening
// after it) by the clip it has (a save over it gives it one or takes it away, its row stays as it was loaded), another
// by its row
const clipKnown = (id: string, item: PresetListItem | undefined, { current, opening, opened }: Known) => {
  if (opening?.id === id && opened?.id === id) return opened.clip !== null;
  if (!opening && current?.id === id) return current.clipId !== undefined;
  return !!item?.features.includes('clip');
};

// what a row of a list does: opens its preset, plays its clip or stops it, stars it
export interface RowActions {
  select: (item: PresetListItem) => void;
  listen: (item: PresetListItem) => void;
  stopListening: () => void;
  toggleFavorite: (id: string) => void;
}

// the preset the card shows: the one opening, else the current one
export interface SelectedPreset {
  id: string;
  name: string;
  factory: boolean;
  features: PresetFeature[];
  // (empty while not known: `infoKnown`)
  info: PresetInfo;
  // its info is known (its row, the answer of its opening, the info of the current one): Edit info waits for it
  infoKnown: boolean;
  // its listeners (undefined: not known, a preset of a link in no list)
  uniqueUsers?: number;
  // its clip (null: none; undefined: not known yet, it opens)
  clip: Clip | null | undefined;
  // its data and its clip as it was saved, what a download of its clip plays (undefined: not known yet, or no clip)
  saved: SavedPreset | undefined;
  // the pack it is of (null: none, or not known yet)
  pack: PresetPack | null;
  // of Mine of a guest: when the cleanup deletes it (null: kept; undefined: not known)
  expires?: string | null;
}

// what the browser of the presets shows and does, whatever its layout (a window over the synth, the screen of a
// phone): its lists, its filters, the preset selected, Play, the keys. Its choices stay while it is closed
export const usePresetBrowser = () => {
  const [
    {
      $browserOpen,
      $current,
      $currentInfo,
      $opening,
      $opened,
      $favorites,
      $recent,
      $mine,
      $signedIn,
      $own,
      $ownLoading,
      $mineAsked,
      $auditioning,
      $top,
      $browserPlay,
    },
    {
      loadById,
      mineShown,
      loadOwn,
      setList,
      audition,
      stopAudition,
      setBrowserOpen,
      setBrowserPlay,
      toggleFavorite,
      takeClip: takePresetClip,
    },
  ] = usePresets();
  const [{ $auditionBlocked, $armed, $clip }, { play: playTrack, stop: stopTrack }] = useTrack();
  // the track has notes or lines to play under a preset without a clip (its loop)
  const loop = useObservable(
    React.useMemo(() => $clip.pipe(map(hasContent), distinctUntilChanged()), [$clip]),
    hasContent($clip.value)
  );
  const open = useBehaviorSubject($browserOpen);
  const current = useBehaviorSubject($current);
  const currentInfo = useBehaviorSubject($currentInfo);
  const opening = useBehaviorSubject($opening);
  const opened = useBehaviorSubject($opened);
  const favorites = useBehaviorSubject($favorites);
  const recent = useBehaviorSubject($recent);
  const mine = useBehaviorSubject($mine);
  const auditioning = useBehaviorSubject($auditioning);
  const browserPlay = useBehaviorSubject($browserPlay);
  const armed = useBehaviorSubject($armed);
  const top = useBehaviorSubject($top);
  const auditionBlock = useBehaviorSubject($auditionBlocked);
  const signedIn = useBehaviorSubject($signedIn);
  // (the account whose session the server answers a list by ids and a preset for: the private presets of its own)
  const account = useAccountKey();
  const ownList = useBehaviorSubject($own);
  const ownLoading = useBehaviorSubject($ownLoading);
  const mineAsked = useBehaviorSubject($mineAsked);
  const [tab, setTab] = React.useState<ListTab>('all');
  // Mine of an account: who sees them, its sort, the rows chosen for a change of them all (ids)
  const [visibilityFilter, setVisibilityFilter] = React.useState<VisibilityFilter>('all');
  const [mineSort, setMineSort] = React.useState<MineSort>('new');
  const [checked, setChecked] = React.useState<ReadonlySet<string>>(NO_CHECKED);
  // a phone chooses them from a long press of a row until its ×
  const [picking, setPicking] = React.useState(false);
  const ownMine = signedIn && tab === 'mine';
  const own = useOwnActions();
  const [$search, q] = useSearch();
  // the sort of the list of every preset, kept across categories
  const [sort, setSort] = React.useState<PresetSort>('popular');
  // the filter of the server (the search apart: the list of every preset sends it, those of this browser are filtered
  // and searched here)
  const [filter, setFilter] = React.useState<FilterChoice>(NO_FILTER);
  // the preset whose info is edited (null: none)
  const [editing, setEditing] = React.useState<EditedPreset | null>(null);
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

  // the track unable to play a clip (REC, a MIDI Clock): Play is off (closed too: the model)
  React.useEffect(() => {
    if (auditionBlock) setBrowserPlay(false);
  }, [auditionBlock, setBrowserPlay]);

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
  const allItems = React.useMemo(() => pageItems(all.data), [all.data]);

  // the ids of the list of this browser open, asked for as a set (Recent moved by an opening asks nothing), shown in
  // their order; the rows known stay while a changed set is asked for (a star taken off: none missing)
  const ids = ownIds[tab] ?? NO_IDS;
  const idSet = React.useMemo(() => [...ids].sort(), [ids]);
  // (signed in, the server shows a list the private presets of the account too)
  const byIds = useQuery({
    queryKey: ['presets', 'ids', idSet, account],
    queryFn: () => getPresetsByIds(idSet),
    enabled: open && personal && !ownMine && idSet.length > 0,
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
    meta: LIST_LOAD,
  });
  // its rows known, filtered; whether the rows of the list before stand in for some missing (it loads); the counts of
  // its categories (null: not known yet, nor while those rows stand in: the counts of the presets of both lists alone)
  const [ownItems, ownStale, ownCounts] = React.useMemo(() => {
    const byId = new Map(byIds.data?.map((item) => [item.id, item]));
    const known = ids.flatMap((id) => byId.get(id) ?? []);
    const shown = known.filter((item) => matchesPresetFilter(item, { ...filter, q }));
    const stale = byIds.isPlaceholderData && ids.some((id) => !byId.has(id));
    const counted = ids.length === 0 || (byIds.data !== undefined && !stale);
    return [shown, stale, counted ? countPresets(known) : null];
  }, [byIds.data, byIds.isPlaceholderData, ids, filter, q]);

  // Mine of an account: its rows filtered, of the visibility chosen, sorted; how many of each visibility
  const [accountItems, visibilityCounts, accountCounts] = React.useMemo(() => {
    const rows = ownList ?? [];
    const shown = rows
      .filter((item) => matchesPresetFilter(item, { ...filter, q }))
      .filter((item) => visibilityFilter === 'all' || item.private === (visibilityFilter === 'private'));
    const sorted = mineSort === 'new' ? shown : [...shown].sort(byMineSort[mineSort]);
    const privateCount = rows.filter((item) => item.private).length;
    return [
      sorted,
      { all: rows.length, private: privateCount, public: rows.length - privateCount },
      ownList ? countPresets(rows) : null,
    ];
  }, [ownList, filter, q, visibilityFilter, mineSort]);
  const ownById = React.useMemo(() => new Map(ownList?.map((item) => [item.id, item])), [ownList]);

  // the rows chosen that are still there (signed out, deleted, the tab left: none)
  React.useEffect(() => {
    if (ownMine) return;
    setChecked(NO_CHECKED);
    setPicking(false);
  }, [ownMine]);
  // (those the search, the filters and who sees them show: a change of them all never touches a row out of sight)
  const checkedItems = React.useMemo(
    () => (ownMine ? accountItems.filter(({ id }) => checked.has(id)) : []),
    [ownMine, checked, accountItems]
  );

  const toggleChecked = React.useCallback(
    (id: string) =>
      setChecked((before) => {
        const next = new Set(before);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    []
  );
  const pick = React.useCallback((id: string) => {
    setPicking(true);
    setChecked((before) => new Set(before).add(id));
  }, []);

  // the toast of a first sign-in asks for Mine
  React.useEffect(() => {
    if (!mineAsked) return;
    setTab('mine');
    mineShown();
  }, [mineAsked, mineShown]);

  // the list of the tab, whether it loads, what loads it again where it failed (a Retry of the list instead of its
  // empty note; loading again after a failure too), how many presets it has (null: not known yet)
  const [items, loading, retry, total]: [PresetListItem[], boolean, (() => void) | undefined, number | null] =
    tab === 'all'
      ? [
          allItems,
          all.isLoading || all.isFetchingNextPage || refetching(all),
          failed(all, all.isFetchNextPageError ? all.fetchNextPage : all.refetch),
          // (an answer without it: the rows of its last page)
          all.data?.pages[0]?.total ?? (all.data && !all.hasNextPage ? allItems.length : null),
        ]
      : ownMine
        ? [
            accountItems,
            ownLoading && ownList === null,
            ownList === null && !ownLoading ? () => void loadOwn() : undefined,
            ownList === null ? null : accountItems.length,
          ]
        : [
            ownItems,
            byIds.isLoading || ownStale || refetching(byIds),
            failed(byIds, byIds.refetch),
            ownCounts === null ? null : ownItems.length,
          ];
  const categoryCounts: PresetCounts | null = ownMine
    ? accountCounts
    : personal
      ? ownCounts
      : (counts.data ?? null);

  // the selected preset (lit in the list, shown by the card); as it is now for a key (a step before the render of the
  // one before)
  const selectedId = selectedOf(opening, current);
  const selectedNow = () => selectedOf($opening.value, $current.value);
  const knownNow = (): Known => ({ current: $current.value, opening: $opening.value, opened: $opened.value });
  const playable = (item: PresetListItem) => !auditionBlock && clipKnown(item.id, item, knownNow());

  // what is known of it: its row (in the list, else of the popular ones), the answer of its opening or what a save of
  // it wrote; the current preset of no row nor answer (a sound saved before, a reload) asked for alone where its clip
  // or what it is is missing
  const row = selectedId
    ? (items.find((item) => item.id === selectedId) ?? top?.find((item) => item.id === selectedId))
    : undefined;
  const isCurrent = selectedId !== undefined && selectedId === current?.id;
  const known = opened && opened.id === selectedId ? opened : undefined;
  const lookup = useQuery({
    // (its clip too: a save over it with another clip is asked again, not the answer of before shown)
    queryKey: ['presets', 'preset', selectedId, current?.clipId, account],
    queryFn: () => queryPreset(selectedId ?? ''),
    enabled: open && isCurrent && !opening && !known && (!row || current?.clipId !== undefined),
    staleTime: 60 * 1000,
  });
  const answer = known ?? (isCurrent && !opening ? lookup.data : undefined);
  const hasClip = selectedId !== undefined && clipKnown(selectedId, row, { current, opening, opened });
  const features = row?.features ?? answer?.features ?? [];
  const selected: SelectedPreset | null =
    selectedId === undefined
      ? null
      : {
          id: selectedId,
          // (the current one by its own: a save over it may have renamed it since its row and its answer)
          name:
            (isCurrent && !opening ? current?.name : undefined) ??
            row?.name ??
            answer?.name ??
            opening?.name ??
            'Loading…',
          factory: row?.factory ?? answer?.factory ?? false,
          // (With clip as its clip is known)
          features:
            features.includes('clip') === hasClip ? features : toggled(PRESET_FEATURES, features, 'clip'),
          // (Edit info and a save change the info of the current one)
          info: (isCurrent && currentInfo) || (row ? infoOf(row) : (answer?.info ?? EMPTY_PRESET_INFO)),
          infoKnown: !!(isCurrent && currentInfo) || !!row || !!answer,
          uniqueUsers: row?.uniqueUsers,
          clip: answer ? (answer.clip?.clip ?? null) : undefined,
          saved: answer?.clip ? { data: answer.data, clip: answer.clip.clip } : undefined,
          pack: row?.pack ?? answer?.pack ?? null,
          expires: row?.expires,
        };
  // its clip as the server gave it, known (its answer): a click on it in the card takes it into the track for its
  // editor (not while REC records)
  const clipToTake = answer?.clip ?? null;
  // its place in the list (-1: not in it)
  const index = selectedId === undefined ? -1 : items.findIndex((item) => item.id === selectedId);

  // the preset is applied right away, the browser stays open to compare sounds (◀ ▶ walk this list, `list`: the rows
  // as a step has them, a page loaded by it; loadById opens the preset of a link too: the use is the click's); a clip
  // heard stops. Another preset over a drawn table asks first (its dialog takes the keys of the browser meanwhile)
  const { guard, dialog: replaceDialog, asking } = useTableReplaceGuard();
  const openNow = (item: ListedPreset, list: ListedPreset[] = items) => {
    stopAudition();
    featureUsed('preset', 'open');
    setList(list);
    loadById(item.id);
  };
  const openItem = (item: ListedPreset, list: ListedPreset[] = items) => guard(() => openNow(item, list));
  const select = (item: PresetListItem) => {
    setBrowserPlay(false);
    openItem(item);
  };
  // its preset opens as a click would, its clip plays (the clip of the current preset asks nothing: its sound stays)
  const listenNow = (item: PresetListItem, list = items) => {
    setBrowserPlay(true);
    setList(list);
    audition(item.id);
  };
  // the question before another preset replaces a drawn table, none for the current one (its sound stays)
  const guardOther = (id: string, action: () => void) =>
    id === $current.value?.id ? action() : guard(action);
  const listen = (item: PresetListItem, list = items) => guardOther(item.id, () => listenNow(item, list));
  const stopListening = () => {
    setBrowserPlay(false);
    stopAudition();
  };
  // the list shown: another object as its tab, search, sort or filter change (a step that waited for a page is of
  // the list it began in)
  const shownList = React.useMemo(() => ({ tab, q, sort, filter }), [tab, q, sort, filter]);
  const shownNow = React.useRef(shownList);
  // what a row does, the same functions from a render to the next (a row renders again only as what it shows changes),
  // each the one of the last render
  const latest = React.useRef({ select, listen, stopListening });
  React.useLayoutEffect(() => {
    latest.current = { select, listen, stopListening };
    shownNow.current = shownList;
  });
  const rowActions = React.useMemo<RowActions>(
    () => ({
      select: (item) => latest.current.select(item),
      listen: (item) => latest.current.listen(item),
      stopListening: () => latest.current.stopListening(),
      toggleFavorite,
    }),
    [toggleFavorite]
  );

  // the loop of the track (the piano roll) under a preset without a clip, as the Space of the track plays it: none
  // without notes nor lines
  const playLoop = () => {
    if ($armed.value || !hasContent($clip.value)) return;
    setBrowserPlay(true);
    playTrack();
  };

  // the clip of the selected preset heard (false: it has none, or it can't now: REC, a MIDI Clock); not in this list (◀
  // ▶ of the header, a link), ◀ ▶ keep their list
  const playClip = () => {
    const id = selectedNow();
    if (!id || auditionBlock) return false;
    const item = items.find((other) => other.id === id);
    if (!clipKnown(id, item, knownNow())) return false;
    if (item) listen(item);
    else {
      setBrowserPlay(true);
      audition(id);
    }
    return true;
  };

  // what plays stops (a clip heard, the loop of the track); false: nothing played
  const stopPlaying = () => {
    if (!$browserPlay.value && $auditioning.value === null && !$armed.value) return false;
    stopListening();
    if ($armed.value) stopTrack();
    return true;
  };
  // Space: what plays stops, else the clip of the selected preset plays, without one (or unable to: REC, a MIDI Clock)
  // the loop of the track
  const togglePlay = () => {
    if (!stopPlaying() && !playClip()) playLoop();
  };
  // a step waits for the next page of the list (one at a time: the presses meanwhile are dropped)
  const paging = React.useRef(false);
  // an arrow: the preset after or before the selected one in this list (not in it: the first or the last), its clip
  // heard while Play is on. Past the last row loaded of every preset its next page first (the card of a phone covers
  // the end of the list, the end of a window may be just under its view: no scroll loads it); none if that page
  // failed (the list tells it), the selection moved or the browser closed meanwhile, or the list is another
  const step = async (direction: 1 | -1) => {
    let list = items;
    const id = selectedNow();
    let at = list.findIndex((item) => item.id === id);
    if (direction === 1 && at !== -1 && at === list.length - 1 && tab === 'all' && all.hasNextPage) {
      if (paging.current) return;
      paging.current = true;
      const shown = shownNow.current;
      const page = await all.fetchNextPage({ cancelRefetch: false }).finally(() => (paging.current = false));
      if (
        page.isFetchNextPageError ||
        selectedNow() !== id ||
        !$browserOpen.value ||
        shownNow.current !== shown
      )
        return;
      list = pageItems(page.data);
      at = list.findIndex((item) => item.id === id);
      if (at === -1) return;
    }
    if (list.length === 0) return;
    const next = stepIndex(list.length, at, direction, false);
    if (next === at) return;
    const item = list[next];
    if (!$browserPlay.value) return openItem(item, list);
    if (playable(item)) return listen(item, list);
    // (a clip heard stops: the loop of the track is back, stopped)
    guard(() => {
      openNow(item, list);
      playLoop();
    });
  };
  const close = () => setBrowserOpen(false);
  const packs = usePackBrowser({
    open,
    selectedId,
    selectedNow,
    openItem,
    guardOther,
    auditionBlock,
    auditioning,
    stopListening,
    stopPlaying,
  });
  const onPacks = packs.screen === 'packs';
  useBrowserKeys(open && editing === null && !asking, {
    onToggle: onPacks ? packs.togglePlay : togglePlay,
    onStep: onPacks ? packs.step : step,
    onClose: close,
  });

  const changeFilter: FilterChange = (patch, used) => {
    if (used) featureUsed('preset', used);
    setFilter((before) => ({ ...before, ...patch }));
  };
  // Clear all: the tags, what the presets do, whose they are (the category stays)
  const clearFilters = () =>
    setFilter((before) => ({ ...NO_FILTER, category: before.category, subcategory: before.subcategory }));
  // a tab of the header: its list (All: every preset again)
  const chooseList = (list: ListTab) => {
    if (list === 'favorites') featureUsed('preset', 'favorites');
    setTab(list);
  };

  const { fetchNextPage } = all;
  const loadMore = React.useCallback(() => fetchNextPage(), [fetchNextPage]);
  const favoriteIds = React.useMemo(() => new Set(favorites), [favorites]);
  const mineIds = React.useMemo(() => new Set(mine), [mine]);
  const playing = auditioning !== null || armed || browserPlay;

  return {
    open,
    close,
    tab,
    chooseList,
    personal,
    $search,
    sort,
    setSort,
    filter,
    changeFilter,
    clearFilters,
    choices: filterChoices(filter),
    categoryCounts,
    // every preset of the server (undefined: not known yet)
    categoryTotal: counts.data?.total,
    items,
    loading,
    retry,
    hasMore: tab === 'all' && all.hasNextPage,
    loadMore,
    total,
    empty:
      q || isFiltered(filter) || (ownMine && visibilityFilter !== 'all')
        ? 'No presets'
        : ownMine
          ? MINE_EMPTY
          : LIST_EMPTY[tab],
    selectedId,
    selected,
    // the selected preset opens: the synth still has the one before (its macros)
    opening: opening !== null,
    hasClip,
    index,
    favorites: favoriteIds,
    mine: mineIds,
    toggleFavorite,
    auditioning,
    // a clip or the loop of the track plays, or Play is on over a preset with nothing to play (the next one with a clip
    // plays): Stop of Space, of the player and of the card of a phone
    playing,
    // Space can play or stop: what plays, the clip of the selected preset, else the loop of the track
    canPlay: playing || (hasClip && !auditionBlock) || loop,
    auditionBlocked: auditionBlock && AUDITION_BLOCKS[auditionBlock],
    select,
    listen,
    stopListening,
    rowActions,
    playClip,
    togglePlay,
    step,
    canTakeClip: clipToTake !== null && auditionBlock !== 'rec',
    // the clip of the selected preset into the track (the one heard plays on; false: it isn't known, or not now): the
    // layout opens its editor
    takeClip: () => clipToTake !== null && takePresetClip(clipToTake),
    editing,
    // Edit info of the selected preset (its info as known: a Save may have changed it since its row was loaded)
    editSelected: () =>
      selected?.infoKnown && setEditing({ id: selected.id, name: selected.name, ...selected.info }),
    closeEditing: () => setEditing(null),
    // the question before another preset replaces a drawn table
    replaceDialog,
    // the tab of the packs
    packs,
    // an account is signed in: Mine is its presets (their rows, `mineItems`), who sees each; Mine of a guest the
    // presets of this browser, when each is deleted
    signedIn,
    ownMine,
    mineItems: accountItems,
    guestMine: tab === 'mine' && !signedIn,
    ownOf: (id: string) => ownById.get(id),
    visibilityFilter,
    setVisibilityFilter,
    visibilityCounts,
    mineSort,
    setMineSort,
    // the rows of Mine chosen for a change of them all, whether they are all of the list, what they can be made
    checked,
    checkedItems,
    allChecked: accountItems.length > 0 && checkedItems.length === accountItems.length,
    canMakePrivate: checkedItems.some((item) => !item.private),
    canMakePublic: checkedItems.some((item) => item.private),
    // (one of the synth or of a pack stays: the pages of the site have it)
    canDelete: checkedItems.some(isDeletable),
    toggleChecked,
    checkAll: (on: boolean) => setChecked(on ? new Set(accountItems.map(({ id }) => id)) : NO_CHECKED),
    picking,
    setPicking,
    // a long press of a row of a phone: choosing, that row chosen
    pick,
    // what Mine does with own presets and its dialogs
    own,
  };
};

export type PresetBrowserState = ReturnType<typeof usePresetBrowser>;

const NO_CHECKED: ReadonlySet<string> = new Set();
