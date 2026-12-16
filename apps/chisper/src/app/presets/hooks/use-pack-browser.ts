import React from 'react';
import { uniqBy } from 'lodash';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { Genre, Pack, PackListItem, PackPreset } from '@chisper/preset-schema';
import { featureUsed } from '../../common/services/analytics';
import type { AuditionBlock } from '../../synth/track/modules/track';
import { isHeard, ListedPreset, stepIndex, usePresets } from '../modules/presets';
import { getPack, getPacks, getUrlPackSlug, setUrlPackSlug } from '../services';
import {
  genreCounts,
  matchesPack,
  NO_PACK_FILTER,
  PackFilter,
  packGroups,
  packRoles,
  PackSort,
  packTempos,
  rowIndex,
  sortPacks,
} from './pack-list';
import { failed, refetching, useSearch } from './list-query';

// the screen of the browser: the presets, or the packs
export type BrowserScreen = 'presets' | 'packs';

// the list of the packs (each whole) and a pack with its presets, kept as long as the list of the server (5 minutes)
export const PACKS_KEY = ['packs', 'list'] as const;
const packKey = (slug: string) => ['packs', 'pack', slug] as const;
const PACKS_STALE = 5 * 60 * 1000;

// a list or a pack that failed is seen: reported (app/query-client.ts)
const PACKS_LOAD = { load: 'pack_list' };
const PACK_LOAD = { load: 'pack' };

// the query of a pack, for its card and for a cover clicked (its first preset heard once it is there)
const packQuery = (slug: string) => ({
  queryKey: packKey(slug),
  queryFn: () => getPack(slug),
  staleTime: PACKS_STALE,
  meta: PACK_LOAD,
});

const NO_PACKS: PackListItem[] = [];

// the presets of a pack once each, in its order: ◀ ▶ of the header walk them (a preset of several rows is one sound)
const presetsOf = (pack: Pack): ListedPreset[] => uniqBy(pack.presets, 'id');

// what the browser of the presets gives the packs: whether it is open, the preset selected (the one opening, else the
// current one; now: for a key), a preset of a list opened (its clip not heard), the question before another preset
// replaces a drawn table, why a clip can't play, a clip heard, Stop of a clip heard, Stop of whatever plays (false:
// nothing did)
interface Browser {
  open: boolean;
  selectedId: string | undefined;
  selectedNow: () => string | undefined;
  openItem: (item: ListedPreset, list: ListedPreset[]) => void;
  guardOther: (id: string, action: () => void) => void;
  auditionBlock: AuditionBlock | null;
  auditioning: string | null;
  stopListening: () => void;
  stopPlaying: () => boolean;
}

// The tab of the packs of the browser, whatever its layout: the list of the server filtered, searched and sorted here,
// the pack chosen (its card: its presets, Play, PLAY ALL), the keys. Its choices stay while the browser is closed. A
// link `?pack=` opens the window on its pack; the url has the pack shown while it is
export const usePackBrowser = ({
  open,
  selectedId,
  selectedNow,
  openItem,
  guardOther,
  auditionBlock,
  auditioning,
  stopListening,
  stopPlaying,
}: Browser) => {
  const [
    { $browserOpen, $browserPlay, $auditioning, $auditionClip },
    { setBrowserOpen, setBrowserPlay, setList, playPack, setPlayAll },
  ] = usePresets();
  const auditionClip = useBehaviorSubject($auditionClip);
  const queryClient = useQueryClient();
  // the pack of a link (none: null)
  const [linked] = React.useState(getUrlPackSlug);
  const [screen, setScreen] = React.useState<BrowserScreen>(linked === null ? 'presets' : 'packs');
  const [slug, setSlug] = React.useState<string | null>(linked);
  // the card of the pack in place of its covers (a phone, a narrow window): open on the pack of a link
  const [cardOpen, setCardOpen] = React.useState(linked !== null);
  const [$search, q] = useSearch();
  const [sort, setSort] = React.useState<PackSort>('popular');
  const [filter, setFilter] = React.useState<PackFilter>(NO_PACK_FILTER);
  // PLAY ALL: each preset of the pack after the one before (a mode of the browser, on until turned off)
  const [playAll, setPlayAllMode] = React.useState(false);
  // the row of the selected preset chosen last (clicked, stepped to, heard: the id of its clip; null: none), its row
  // as long as it is selected (a preset of several rows: the one played stays lit after Stop); as it is now for a key
  const [chosenClip, setChosenClip] = React.useState<string | null>(null);
  const chosenNow = React.useRef<string | null>(null);
  const choose = (row: PackPreset) => {
    chosenNow.current = row.clip.id;
    setChosenClip(row.clip.id);
  };

  React.useEffect(() => {
    if (linked !== null) setBrowserOpen(true);
  }, [linked, setBrowserOpen]);

  const list = useQuery({
    queryKey: PACKS_KEY,
    queryFn: getPacks,
    enabled: open,
    staleTime: PACKS_STALE,
    meta: PACKS_LOAD,
  });
  const packs = list.data ?? NO_PACKS;
  // the tab is there once there are packs (the window of a link waits for the list on it; a list that failed there
  // keeps it, its Retry on the screen of the packs)
  const shownScreen: BrowserScreen =
    screen === 'packs' && (packs.length > 0 || list.isPending || list.isError) ? 'packs' : 'presets';
  const hasPacks = packs.length > 0 || (shownScreen === 'packs' && list.isError);
  const onPacks = open && shownScreen === 'packs';
  const chosen = useQuery({ ...packQuery(slug ?? ''), enabled: onPacks && slug !== null });
  const pack = slug === null ? undefined : chosen.data;

  // the url has the pack shown (the window open on the packs), else none; the window of a link opens before it is
  // told (its pack stays)
  React.useEffect(() => {
    const shown = $browserOpen.value && shownScreen === 'packs' ? slug : null;
    if (shown !== getUrlPackSlug()) setUrlPackSlug(shown);
  }, [open, shownScreen, slug, $browserOpen]);

  const shownPacks = React.useMemo(
    () => sortPacks(packs, sort).filter((item) => matchesPack(item, filter, q)),
    [packs, sort, filter, q]
  );
  const groups = React.useMemo(() => packGroups(shownPacks, filter), [shownPacks, filter]);
  const genres = React.useMemo(() => genreCounts(packs), [packs]);
  const tempos = React.useMemo(() => packTempos(packs), [packs]);
  const roles = React.useMemo(() => packRoles(packs), [packs]);
  const presetCount = React.useMemo(() => packs.reduce((sum, item) => sum + item.presetCount, 0), [packs]);
  const choices = filter.tempos.length + filter.roles.length;

  const rows = pack?.presets;
  // the place in the pack of the row heard (-1: none of it) and of the row selected (-1: none of it)
  const heardIndex = rows?.findIndex((row) => isHeard(row, auditioning, auditionClip)) ?? -1;
  const heard = heardIndex >= 0;
  const index = rows ? rowIndex(rows, { selectedId, heard: heardIndex, chosen: chosenClip }) : -1;
  // (PLAY ALL went on to it: chosen, it stays lit after Stop)
  const heardClip = rows && heard ? rows[heardIndex].clip.id : null;
  React.useEffect(() => {
    if (heardClip === null) return;
    chosenNow.current = heardClip;
    setChosenClip(heardClip);
  }, [heardClip]);
  // as they are now, for a key or a click (a step before the render of the one before)
  const heardNow = (of: Pack) =>
    of.presets.findIndex((row) => isHeard(row, $auditioning.value, $auditionClip.value));
  const indexNow = (of: Pack) =>
    rowIndex(of.presets, { selectedId: selectedNow(), heard: heardNow(of), chosen: chosenNow.current });

  // a sound of the pack heard as a Play of a row (its preset and its clip): its clip in a loop, a sound effect once;
  // with PLAY ALL each row once, then the next (`all`: PLAY ALL turned on with it, a cover). The browser stays open,
  // ◀ ▶ of the header walk the presets of the pack
  const listen = (of: Pack, row: PackPreset, all = false) =>
    guardOther(row.id, () => {
      choose(row);
      setBrowserPlay(true);
      setList(presetsOf(of));
      if (all && !playAll) {
        featureUsed('pack', 'play_all');
        setPlayAllMode(true);
      }
      playPack(row, { once: of.kind === 'sfx', queue: all || playAll ? of.presets : null });
    });
  // its preset opens, its clip not heard (REC, a MIDI Clock: no clip plays; an arrow while nothing plays); a row of the
  // preset selected is chosen alone (its sound stays)
  const openRow = (of: Pack, row: PackPreset) => {
    if (row.id === selectedNow()) return choose(row);
    openItem(row, presetsOf(of));
    choose(row);
  };
  // a row clicked (its Play, or the row): its preset opens and its clip plays, a use of the pack (Stop of the one heard)
  const playRow = (row: PackPreset) => {
    if (!pack) return;
    if (auditionBlock) return openRow(pack, row);
    if (pack.presets.indexOf(row) === heardNow(pack)) return stopListening();
    featureUsed('pack', 'play');
    listen(pack, row);
  };
  // Play of the card: the selected row of the pack (none: its first), Stop while one of it plays (`all`: PLAY ALL
  // turned on as it plays, the Play of a cover)
  const togglePack = (of: Pack | undefined = pack, all = false) => {
    if (!of) return;
    if (heardNow(of) >= 0) return stopListening();
    const row = of.presets[Math.max(indexNow(of), 0)];
    if (!row) return;
    if (auditionBlock) return openRow(of, row);
    listen(of, row, all);
  };

  // all of a pack heard from its first sound (PLAY ALL on), whatever of it is heard or selected (REC, a MIDI Clock: its
  // first preset opens, nothing heard)
  const playFromStart = (of: Pack) => {
    const row = of.presets[0];
    if (!row) return;
    if (auditionBlock) return openRow(of, row);
    listen(of, row, true);
  };

  // a cover clicked (its Play): its pack chosen, all of it heard (PLAY ALL on) from its first sound once it is known
  // (the cover of the pack chosen: Play of it from its selected preset, or Stop); a cover clicked meanwhile takes its
  // place
  const picking = React.useRef(0);
  const pickPack = (item: PackListItem) => {
    if (item.slug === slug && pack) return togglePack(pack, true);
    const chosenBefore = item.slug === slug;
    if (!chosenBefore) featureUsed('pack', 'open');
    setSlug(item.slug);
    const request = ++picking.current;
    // (its retries those of the query of the card: fetchQuery has none of its own)
    queryClient
      .fetchQuery({ retry: queryClient.getDefaultOptions().queries?.retry ?? 3, ...packQuery(item.slug) })
      .then((of) => {
        if (request !== picking.current || !$browserOpen.value) return;
        if (chosenBefore) togglePack(of, true);
        else playFromStart(of);
      })
      .catch(() => undefined);
  };

  // an arrow or ◀ ▶ of the card: the row after or before the selected one in the pack (not in it: the first or the
  // last), its clip heard while one of the pack plays or Play is on
  const step = (direction: 1 | -1) => {
    if (!pack || pack.presets.length === 0) return;
    const at = indexNow(pack);
    const next = stepIndex(pack.presets.length, at, direction, false);
    if (next === at) return;
    const row = pack.presets[next];
    const playing = $browserPlay.value || heardNow(pack) >= 0;
    if (playing && !auditionBlock) listen(pack, row);
    else openRow(pack, row);
  };

  // Space: what plays stops (a clip heard, the loop of the track), else Play of the card
  const togglePlay = () => {
    if (!stopPlaying()) togglePack();
  };

  // PLAY ALL on or off: a preset of the pack heard goes on to the next after its pass (on), a clip heard once ends
  // after it, a loop plays on (off: of whatever pack plays)
  const togglePlayAll = () => {
    const on = !playAll;
    if (on) featureUsed('pack', 'play_all');
    setPlayAllMode(on);
    if (!on) setPlayAll(null);
    else if (pack && heard) setPlayAll(pack.presets);
  };

  return {
    screen: shownScreen,
    // the tab of the packs is there (none yet: the presets alone)
    hasPacks,
    chooseScreen: setScreen,
    // the pack of a preset (its card): the tab of the packs on it, its card
    showPack: (to: string) => {
      featureUsed('pack', 'open');
      setScreen('packs');
      setSlug(to);
      setCardOpen(true);
    },
    $search,
    sort,
    setSort,
    filter,
    changeFilter: (patch: Partial<PackFilter>) => setFilter((before) => ({ ...before, ...patch })),
    // a genre chosen (none: all of them), its subgenre off
    chooseGenre: (genre: Genre | undefined) =>
      setFilter((before) => ({ ...before, genre, subgenre: undefined })),
    // Clear all: the tempos and the roles (the genre stays)
    clearFilters: () => setFilter((before) => ({ ...before, tempos: [], roles: [] })),
    // how many tempos and roles are chosen (0: none)
    choices,
    filtered: choices > 0,
    count: packs.length,
    presetCount,
    loading: list.isLoading || refetching(list),
    retry: failed(list, list.refetch),
    shown: shownPacks,
    groups,
    genres,
    tempos,
    roles,
    slug,
    pack,
    packLoading: slug !== null && chosen.isLoading,
    packError: slug !== null && chosen.isError ? chosen.error.message : null,
    retryPack: () => void chosen.refetch(),
    // the place in the pack of the selected row and of the one heard (-1: none)
    index,
    heardIndex,
    heard,
    pickPack,
    // a pack chosen and its card open, nothing heard (a cover of a phone, its ◀ ▶ of the packs)
    openPack: (item: PackListItem) => {
      if (item.slug !== slug) featureUsed('pack', 'open');
      setSlug(item.slug);
      setCardOpen(true);
    },
    // the card of the pack chosen in place of the covers (none chosen: the covers)
    cardOpen: cardOpen && slug !== null,
    openCard: () => setCardOpen(true),
    closeCard: () => setCardOpen(false),
    playRow,
    togglePack: () => togglePack(),
    step,
    togglePlay,
    playAll,
    togglePlayAll,
  };
};

export type PackBrowserState = ReturnType<typeof usePackBrowser>;
