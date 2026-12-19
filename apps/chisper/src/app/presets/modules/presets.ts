import {
  BehaviorSubject,
  combineLatest,
  debounceTime,
  defer,
  distinctUntilChanged,
  EMPTY,
  filter,
  fromEvent,
  map,
  merge,
  Observable,
  Subject,
  Subscription,
  take,
} from 'rxjs';
import toast from 'react-hot-toast';
import { omit } from 'lodash';
import { PrimitiveBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import type { LoadShare } from '@chisper/ui-kit';
import {
  CLAIM_MAX,
  ClaimResponse,
  DataFeature,
  EMPTY_PRESET_INFO,
  FAVORITES_MAX,
  FollowedClip,
  macroLevels,
  MACROS,
  normalizePreset,
  OwnPresetItem,
  presetDataSchema,
  presetHash,
  Preset,
  PresetClip,
  PresetData,
  PresetFeature,
  PresetInfo,
  presetInfoSchema,
  PresetListItem,
  sortFeatures,
} from '@chisper/preset-schema';
import { applySnapshot, getSnapshot, $snapshotChanges } from '../../app';
import { readStored, writeStored } from '../../common/services';
import { captureLoadError, featureUsed } from '../../common/services/analytics';
import type { AccountModule } from '../../account/modules/account';
import type { SoundSwitchModule } from '../../synth/common/modules/sound-switch';
import type { TrackModule } from '../../synth/track/modules/track';
import { clipTokens } from '../../synth/track/services/clip-edit-tokens';
import {
  $presetTokensRemoved,
  ApiRequestError,
  claimBrowser,
  clearUrlPresetId,
  deletePresets,
  editTokenIds,
  getEditToken,
  getMine,
  getPreset,
  getTopPresets,
  getUrlPresetId,
  markPresetOpened,
  preloadSound,
  presetTokens,
  setEditToken,
  setFavorite,
  setPresetsVisibility,
  setUrlPresetId,
} from '../services';

export interface CurrentPreset {
  id: string;
  name: string;
  // opened on start without a choice of the user, its listens and stays are not counted (see usePresetUsageTracker);
  // not in the url: after a reload it would open from the link as chosen
  auto?: boolean;
  // opened by PLAY ALL of a pack after the one before, not by a hand, while PLAY ALL plays on: neither its listen nor
  // its stay is counted, nor is it of Recent (a pack heard through would weigh on its presets and itself); PLAY ALL
  // turned off, the user's from there; at the end of its list it stays so until another opens (the notes of its clip
  // count as played a while after: a listen of them without a stay). Not in the url nor kept by a reload
  advanced?: boolean;
  // the clip it opens with (missing: none)
  clipId?: string;
}

// a preset as the server gives it saved (or opened, by the id of its clip): the clip it opens with (null or missing:
// none), its info, the edit token of a new one; what its data does as it was saved (an overwrite: its rows change);
// what the save wrote (missing: not known, a sound saved before keeps its own clip)
export interface SavedPreset {
  id: string;
  name: string;
  clipId?: string | null;
  info?: PresetInfo;
  editToken?: string;
  dataFeatures?: DataFeature[];
  written?: WrittenPreset;
  // its owner alone opens it (missing: everyone)
  private?: boolean;
  // a sound saved before: nothing written, the preset as it was
  existed?: boolean;
  // of the account signed in (missing: not told; a save of a sound saved before tells it)
  own?: boolean;
  // the clip of the account as it followed the preset (missing: none moved)
  clips?: FollowedClip[];
}

// what a save wrote: the sound and the clip the preset opens with (null: none)
export interface WrittenPreset {
  data: PresetData;
  clip: PresetClip | null;
}

// a preset as it was opened or written (the time of its creation is of no use here)
export type OpenedPreset = Omit<Preset, 'createdAt'>;

// the presets this browser keeps a list of: marked with a star (Favorites), opened last (Recent)
const FAVORITES_KEY = 'presetFavorites';
const RECENT_KEY = 'presetRecent';
export const RECENT_MAX = 50;
const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string');
// (none stored or unreadable: `initial`)
const readIds = (key: string, initial: string[] = []) => readStored('localStorage', key, initial, isIds);
// a list of ids with `id` first, once, cut at `max`
const toFront = (ids: string[], id: string, max = Infinity) =>
  [id, ...ids.filter((other) => other !== id)].slice(0, max);
// the Favorites with `id` first (`on`) or without it
const withFavorite = (favorites: string[], id: string, on: boolean) =>
  on ? toFront(favorites, id, FAVORITES_MAX) : favorites.filter((other) => other !== id);
// a star the server refused taken back: `id` where it was in the Favorites `before` the click, before the first of
// those after it there (none of them left: last; not in them: out), the others as they are now
export const undoFavorite = (favorites: string[], before: string[], id: string) => {
  const rest = favorites.filter((other) => other !== id);
  const at = before.indexOf(id);
  if (at < 0) return rest;
  const after = new Set(before.slice(at + 1));
  const next = rest.findIndex((other) => after.has(other));
  return next < 0 ? [...rest, id] : [...rest.slice(0, next), id, ...rest.slice(next)];
};

// `ids` in the order of `shown`, those new to it first (a list on the screen whose rows don't move); `shown` itself
// when it has the same ids
export const keepOrder = (shown: string[], ids: string[]) => {
  const kept = shown.filter((id) => ids.includes(id));
  const added = ids.filter((id) => !shown.includes(id));
  return added.length === 0 && kept.length === shown.length ? shown : [...added, ...kept];
};

// the rows of a list with the row of `id` changed (the same list without it)
export const withRow = <T extends PresetListItem>(items: T[], id: string, change: (item: T) => T): T[] =>
  items.some((item) => item.id === id) ? items.map((item) => (item.id === id ? change(item) : item)) : items;

// the rows of a list with the info of `id`
export const withInfo = <T extends PresetListItem>(items: T[], id: string, info: PresetInfo): T[] =>
  withRow(items, id, (item) => ({ ...item, ...info }));

// what a preset overwritten does: AI as it was, its clip and what its data does as saved
export const savedFeatures = (
  before: readonly PresetFeature[],
  { clipId, dataFeatures = [] }: SavedPreset
): PresetFeature[] =>
  sortFeatures([
    ...before.filter((feature) => feature === 'ai'),
    ...(clipId ? ['clip' as const] : []),
    ...dataFeatures,
  ]);

// a row of a preset overwritten: its name, its info (missing: as it was) and what it does as saved
export const savedRow = <T extends PresetListItem>(item: T, saved: SavedPreset): T => ({
  ...item,
  name: saved.name,
  ...saved.info,
  features: savedFeatures(item.features, saved),
});

// the presets of the account (Mine) as a save of one of them left them (another's: as they are): a sound saved anew or
// overwritten first, saved now (a new one with no listeners yet); one saved before (its sound, `existed`) where it is,
// as it was but who sees it. Null: one saved before they don't have (they are to load again)
export const ownSaved = (
  own: OwnPresetItem[],
  saved: SavedPreset,
  savedAt = new Date().toISOString()
): OwnPresetItem[] | null => {
  const before = own.find(({ id }) => id === saved.id);
  if (!before && !saved.own) return own;
  if (!saved.dataFeatures) {
    if (!before) return null;
    // (who sees it as the answer tells it, of the account)
    return saved.own
      ? own.map((item) => (item === before ? { ...before, private: saved.private === true } : item))
      : own;
  }
  const fresh: OwnPresetItem = {
    id: saved.id,
    name: saved.name,
    uniqueUsers: 0,
    ...EMPTY_PRESET_INFO,
    features: [],
    factory: false,
    pack: null,
    private: saved.private === true,
    savedAt,
  };
  return [{ ...savedRow(before ?? fresh, saved), savedAt }, ...own.filter((item) => item !== before)];
};

// the index a step goes to from `index` in a list of `length` (-1: not in it, on from the first, back from the
// last), around its ends (◀ ▶) or stopped at them (the arrows of the browser)
export const stepIndex = (length: number, index: number, direction: 1 | -1, wrap: boolean) => {
  if (index === -1) return direction === 1 ? 0 : length - 1;
  return wrap ? (index + direction + length) % length : Math.min(Math.max(index + direction, 0), length - 1);
};

// a preset as a save wrote it; of the one known before it (the same preset: an overwrite) whether it is a factory one,
// AI and its pack, none of a new one
const writtenPreset = (
  saved: SavedPreset & { written: WrittenPreset },
  before: OpenedPreset | null
): OpenedPreset => ({
  id: saved.id,
  name: saved.name,
  data: saved.written.data,
  clip: saved.written.clip,
  info: saved.info ?? before?.info ?? EMPTY_PRESET_INFO,
  factory: before?.factory ?? false,
  features: savedFeatures(before?.features ?? [], { ...saved, clipId: saved.written.clip?.id ?? null }),
  pack: before?.pack ?? null,
  ...(saved.private && { private: true }),
});

// the current preset of one the server gave (its other fields left out)
const currentOf = (
  { id, name, clipId }: SavedPreset,
  { auto = false, advanced = false } = {}
): CurrentPreset => ({
  id,
  name,
  ...(auto && { auto }),
  ...(advanced && { advanced }),
  ...(clipId && { clipId }),
});

// the current preset as the user's: PLAY ALL is over for it
const chosenOf = (current: CurrentPreset): CurrentPreset => omit(current, 'advanced');

// a preset being opened while it isn't the current one yet: its id (null: Init), its name (null: not known yet, a
// link) and whether its request is still on
export interface OpeningPreset {
  id: string | null;
  name: string | null;
  requested: boolean;
}

// a sound of a pack heard: a preset and the clip it plays (a preset of several sounds plays another in each row)
export interface HeardSound {
  id: string;
  clip: PresetClip;
}

// whether a sound is the one heard: its preset, and its clip where the one heard was named (a Play of a list: the clip
// of its preset)
export const isHeard = ({ id, clip }: HeardSound, auditioning: string | null, auditionClip: string | null) =>
  id === auditioning && (auditionClip === null || clip.id === auditionClip);

// the Plays of the browser off (its Play, PLAY ALL)
const browserPlaysOff = ({
  $browserPlay,
  $playAll,
}: {
  $browserPlay: PrimitiveBS<boolean>;
  $playAll: BehaviorSubject<HeardSound[] | null>;
}) => {
  $browserPlay.next(false);
  $playAll.next(null);
};

// a preset of a list ◀ ▶ walk
export type ListedPreset = Pick<PresetListItem, 'id' | 'name'>;

// the selected preset (lit in the list of the browser, shown by its card; where ◀ ▶ step from): the one being opened
// (none while Init opens), else the current one
export const selectedOf = (opening: OpeningPreset | null, current: CurrentPreset | null) =>
  opening ? (opening.id ?? undefined) : current?.id;

// the name of the sound without a preset
export const INIT_NAME = 'Init';

// the progress of a preset opening (0..1): REQUEST_SHARE while its request is on (a click shows at once; on start
// the request of the popular presets too, before one is picked), then SWITCH_FROM + the rest of the switch (the
// fade, then the tables and the noise of the sound: sound-switch.ts); failed once one ended without its sound
const REQUEST_SHARE = 0.1;
const SWITCH_FROM = 0.15;
const loadProgress = (
  opening: OpeningPreset | null,
  popularRequest: boolean,
  switching: number | null,
  failed: boolean
): LoadShare => {
  if (opening?.requested || popularRequest) return REQUEST_SHARE;
  if (switching !== null) return SWITCH_FROM + (1 - SWITCH_FROM) * switching;
  if (opening) return SWITCH_FROM;
  return failed ? 'failed' : null;
};

// the id the url keeps: of a chosen preset, none of Init or an auto one
export const chosenId = (current: CurrentPreset | null) => (current && !current.auto ? current.id : null);

// null: params out of the schema
const hashOf = (data: Record<string, unknown>) => {
  try {
    return presetHash(data);
  } catch {
    return null;
  }
};
const currentHash = () => hashOf(getSnapshot());

// Init is the default sound: every missing key of a preset is its default
const INIT_HASH = presetHash({});
const isInit = () => currentHash() === INIT_HASH;
const isDirty = (loadedHash: string | null, hash = currentHash()) =>
  loadedHash !== null && hash !== loadedHash;

// the state of the tab (sessionStorage): what a reload would lose, the url keeps only the id of a chosen preset.
// Not `presetState`: the tabs of before 2026-12-16 kept there the paths of the old library of tables (`ESW Core
// Tables/…`, gone since 13.12), each reload loaded them again into a 404; a new key forgets them once
const TAB_STATE_KEY = 'presetTabState';

interface TabState {
  current: CurrentPreset | null;
  loadedHash: string | null;
  data: PresetData;
  // the info of the current preset (missing: not known)
  info?: PresetInfo;
  // the levels of the macros of the current preset as it was opened or saved (missing: not known, a state of before)
  macros?: number[];
}

const isCurrentPreset = (value: unknown): value is CurrentPreset => {
  const { id, name, auto, clipId } = (value ?? {}) as Partial<Record<keyof CurrentPreset, unknown>>;
  return (
    typeof id === 'string' &&
    typeof name === 'string' &&
    (auto === undefined || auto === true) &&
    (clipId === undefined || typeof clipId === 'string')
  );
};

// a level of each macro, within 0..1
const isMacroLevels = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length === MACROS.length &&
  value.every((level) => typeof level === 'number' && level >= 0 && level <= 1);

// params out of the schema drop the state, those of another version of the app get its defaults (`restore`)
const isTabState = (value: unknown): value is TabState => {
  const { current, loadedHash, data, info, macros } = (value ?? {}) as Partial<
    Record<keyof TabState, unknown>
  >;
  return (
    (current === null || isCurrentPreset(current)) &&
    (loadedHash === null || typeof loadedHash === 'string') &&
    (info === undefined || presetInfoSchema.safeParse(info).success) &&
    (macros === undefined || isMacroLevels(macros)) &&
    presetDataSchema.safeParse(data).success
  );
};

interface Dependencies {
  // a preset switch silences the synth until the next preset can play
  soundSwitch: SoundSwitchModule;
  // the track opens the clip of a preset with its sound (or plays it, heard from the list); its roll and the browser
  // are over the synth one at a time
  track: TrackModule;
  // the account signed in (none: a guest, always; the specs without accounts): Mine and Favorites are its own, the
  // presets, clips and Favorites of this browser go to it at a sign-in
  account?: AccountModule;
}

// what a link opens that isn't there for this browser (deleted, or private): a toast tells it
export type LinkMissing = 'preset' | 'clip';

// the presets and clips an account signed in here left of no one (`left` of a claim: it has their sound or notes): their
// tokens stay here, sent at no start signed in, only at the next sign-in after a sign-out (of this account or another)
const CLAIM_LEFT_KEY = 'claimLeft';

// what this browser kept before a sign-in: the edit tokens of its presets and clips, its Favorites (CLAIM_MAX of each a
// request: the newest, but those of `sent`; null: nothing)
const keptHere = (sent: ReadonlySet<string> = new Set()) => {
  const newest = (tokens: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(tokens)
        .filter(([id]) => !sent.has(id))
        .slice(-CLAIM_MAX)
    );
  const kept = {
    presetEditTokens: newest(presetTokens.all()),
    clipEditTokens: newest(clipTokens.all()),
    presetFavorites: readIds(FAVORITES_KEY).slice(0, CLAIM_MAX),
  };
  const empty =
    Object.keys(kept.presetEditTokens).length === 0 &&
    Object.keys(kept.clipEditTokens).length === 0 &&
    kept.presetFavorites.length === 0;
  return empty ? null : kept;
};

// what an account took of this browser: all it kept, a request of CLAIM_MAX of each after the other, forgotten here as
// each is answered (what a request sent: those the account did not take are of no one, or of another account), but
// a preset or a clip the server left of no one, of a sound or notes the account has (`left`: their tokens stay, this
// browser's still; a request after it sends them no more, nor a start signed in: CLAIM_LEFT_KEY, those of `skip`). A
// request that fails leaves the rest here (the next sign-in, or the next start signed in, sends it), so does a storage
// that forgets nothing (as many requests as it had at first, no more)
const claimKept = async (skip: ReadonlySet<string>) => {
  const claimed: ClaimResponse = { presets: 0, clips: 0, favorites: 0 };
  const most = Math.max(presetTokens.ids().length, clipTokens.ids().length, readIds(FAVORITES_KEY).length);
  const sentTokens = new Set(skip);
  const leftHere = new Set(skip);
  let kept = keptHere(sentTokens);
  try {
    for (let request = 0; kept && request < Math.ceil(most / CLAIM_MAX); request += 1) {
      const answer = await claimBrowser(kept);
      const left = new Set([...(answer.left?.presets ?? []), ...(answer.left?.clips ?? [])]);
      const isLeft = (id: string) => left.has(id.toLowerCase());
      const sentIds = [...Object.keys(kept.presetEditTokens), ...Object.keys(kept.clipEditTokens)];
      presetTokens.remove(Object.keys(kept.presetEditTokens).filter((id) => !isLeft(id)));
      clipTokens.remove(Object.keys(kept.clipEditTokens).filter((id) => !isLeft(id)));
      sentIds.forEach((id) => sentTokens.add(id));
      sentIds.filter(isLeft).forEach((id) => leftHere.add(id));
      const sent = new Set(kept.presetFavorites);
      const favorites = readIds(FAVORITES_KEY).filter((id) => !sent.has(id));
      writeStored('localStorage', FAVORITES_KEY, favorites.length > 0 ? favorites : null);
      claimed.presets += answer.presets;
      claimed.clips += answer.clips;
      claimed.favorites += answer.favorites;
      kept = keptHere(sentTokens);
    }
  } catch {
    // (the rest kept here)
  } finally {
    // (those whose tokens are here still)
    const tokens = { ...presetTokens.all(), ...clipTokens.all() };
    const stays = [...leftHere].filter((id) => id in tokens);
    writeStored('localStorage', CLAIM_LEFT_KEY, stays.length > 0 ? stays : null);
  }
  return claimed;
};

export const presets = ({
  soundSwitch: [{ $progress: $switchProgress, $switching }, { switchSound }],
  track: [
    {
      $auditioning: $trackAuditioning,
      $rollOpen,
      $stops: $trackStops,
      $passes: $trackPasses,
      $linkMissing: $clipLinkMissing,
    },
    {
      loadById: loadClipById,
      openPresetClip,
      auditionClip,
      playAudition,
      setAuditionOnce,
      holdAudition,
      endAudition,
      keepAudition,
      takeClip: takeTrackClip,
      setRollOpen,
      clipsFollowed,
    },
  ],
  account,
}: Dependencies) =>
  rxModel(() => {
    const $current = new BehaviorSubject<CurrentPreset | null>(null);
    // what the author tells of the current preset (its category, description, tags; null: Init, or not known): the
    // Save dialog starts from it
    const $currentInfo = new BehaviorSubject<PresetInfo | null>(null);
    // the presets of this browser's lists (ids, the last added first); Mine: those saved from it (their edit tokens).
    // Signed in, Favorites and Mine are the account's (Recent stays this browser's)
    const $favorites = new BehaviorSubject<string[]>(readIds(FAVORITES_KEY));
    const $recent = new BehaviorSubject<string[]>(readIds(RECENT_KEY));
    const $mine = new BehaviorSubject<string[]>(editTokenIds());
    // an account is signed in; its presets, who sees each (null: a guest, or not known yet), whether they load
    const $signedIn = new PrimitiveBS<boolean>(false);
    const $own = new BehaviorSubject<OwnPresetItem[] | null>(null);
    const $ownLoading = new PrimitiveBS<boolean>(false);
    // a preset of a link not there for this browser, the presets, clips and Favorites an account took from it: told
    // by toasts (PresetToasts)
    const $linkMissing = new Subject<LinkMissing>();
    const $claimed = new Subject<ClaimResponse>();
    // what the first sign-in took into the account, told over Mine until its × (null: nothing, or dismissed)
    const $claimNote = new BehaviorSubject<ClaimResponse | null>(null);
    // the browser asked to open on Mine (the toast of a first sign-in): taken by it
    const $mineAsked = new PrimitiveBS<boolean>(false);
    // the preset whose clip is heard from the list (its Play: null, none), from the click to Stop; the clip a row of a
    // pack named for it (null: the clip of the preset)
    const $auditioning = new BehaviorSubject<string | null>(null);
    const $auditionClip = new BehaviorSubject<string | null>(null);
    const $loadedHash = new BehaviorSubject<string | null>(null);
    // the levels of the macros of the current preset as it was opened or saved (RESET of the card of the browser: back
    // to them); null: Init, or not known (the state of the tab of a version before them)
    const $presetMacros = new BehaviorSubject<number[] | null>(null);
    const $dirty = new PrimitiveBS<boolean>(false); // params were changed after the preset was loaded
    // list for ◀ ▶ (popular, the last search, a pack): the ids and the names of its presets
    const $list = new BehaviorSubject<ListedPreset[]>([]);
    // popular presets, loaded once on start: one opened by a start without a link, ◀ ▶ without a list; null until
    // loaded
    const $top = new BehaviorSubject<PresetListItem[] | null>(null);
    // the preset being opened (null: none), whether the last opening ended without its sound (its request failed,
    // the preset was refused, the start stayed in Init) and the progress of the opening, until its sound is loaded
    // (null: none)
    const $opening = new BehaviorSubject<OpeningPreset | null>(null);
    const $openingFailed = new PrimitiveBS<boolean>(false);
    const $loadProgress = new BehaviorSubject<LoadShare>(null);
    // on start the popular presets are requested, none picked yet (it shows in the progress only: the name stays);
    // over once an opening starts: the start opens nothing after it
    const $popularRequest = new PrimitiveBS<boolean>(false);
    // the preset the server gave last as it was opened (its clip, what it is: the card of the browser shows it as
    // soon as it is answered), or as a save wrote it (the answer of the server is the one of before until the CDN
    // purges it, after the save has answered); null after a save of what is not known (a sound saved before keeps
    // its own clip) and on a reload
    const $opened = new BehaviorSubject<OpenedPreset | null>(null);
    // the browser of the presets, a window over the synth (the piano roll closes it, and it the roll)
    const $browserOpen = new PrimitiveBS<boolean>(false);
    // Play of the browser on (its key, Space): a step of its arrows plays the clip of the next preset, one without a
    // clip the loop of the track (none: it opens silent, Play stays on); off by Space, Stop, a click on a row, the
    // browser closed, ◀ ▶ and Init of the header, the track unable to play a clip (REC, MIDI Clock), the Stop of the
    // track and the clip heard ended by it
    const $browserPlay = new PrimitiveBS<boolean>(false);
    // PLAY ALL of a pack: the sounds it plays in their order (its rows: a preset and its clip), each once, then the next
    // (null: off); off as the Play of the browser goes off, at the end of the list, by a Play of a preset of the list
    // of presets
    const $playAll = new BehaviorSubject<HeardSound[] | null>(null);
    return {
      $current,
      $currentInfo,
      $favorites,
      $recent,
      $mine,
      $signedIn,
      $own,
      $ownLoading,
      $linkMissing,
      $claimed,
      $claimNote,
      $mineAsked,
      $auditioning,
      $auditionClip,
      $loadedHash,
      $presetMacros,
      $dirty,
      $list,
      $top,
      $opening,
      $openingFailed,
      $loadProgress,
      $popularRequest,
      $opened,
      $browserOpen,
      $browserPlay,
      $playAll,
    };
  })
    .actions((model) => {
      const {
        $current,
        $currentInfo,
        $favorites,
        $recent,
        $mine,
        $signedIn,
        $own,
        $ownLoading,
        $linkMissing,
        $auditioning,
        $auditionClip,
        $loadedHash,
        $presetMacros,
        $dirty,
        $list,
        $top,
        $opening,
        $openingFailed,
        $popularRequest,
        $opened,
        $browserOpen,
        $browserPlay,
        $playAll,
      } = model;
      // the current preset (null: Init) with the hash of its params and the levels of its macros, clean and in the url
      // unless auto; its info (missing: not known)
      const setCurrent = (
        current: CurrentPreset | null,
        hash: string | null,
        macros: number[] | null,
        info?: PresetInfo
      ) => {
        $current.next(current);
        $currentInfo.next(current && info ? info : null);
        $loadedHash.next(hash);
        $presetMacros.next(current && macros);
        $dirty.next(false);
        const id = chosenId(current);
        if (id !== null) setUrlPresetId(id);
        else clearUrlPresetId();
      };

      // a list of this browser changed as it is stored now (another tab may have changed it since: its ids stay;
      // the storage unreadable, as this one has it), kept
      const changeIds = (
        $ids: BehaviorSubject<string[]>,
        key: string,
        change: (ids: string[]) => string[]
      ) => {
        const ids = change(readIds(key, $ids.value));
        $ids.next(ids);
        writeStored('localStorage', key, ids);
      };
      // a preset opened by the user (not on start by itself, nor by PLAY ALL after the one before) or saved is the first
      // of Recent
      const addRecent = (id: string) => changeIds($recent, RECENT_KEY, (ids) => toFront(ids, id, RECENT_MAX));

      // opening own preset (saved from this browser) keeps it from the cleanup; the server counts days, so once
      // a session is enough, a failed request is sent again on the next opening
      const opened = new Set<string>();
      const markOpened = (id: string) => {
        const editToken = getEditToken(id);
        if (!editToken || opened.has(id)) return;
        opened.add(id);
        markPresetOpened(id, { editToken }).catch(() => opened.delete(id));
      };

      // the state the tab had before a reload, edits included (no PLAY ALL plays after it: its preset is the user's)
      const restore = ({ current, loadedHash, data, info, macros }: TabState) => {
        applySnapshot(normalizePreset(data));
        setCurrent(current && chosenOf(current), loadedHash, macros ?? null, info);
        $dirty.next(isDirty(loadedHash));
        if (current && !current.auto) markOpened(current.id);
      };

      const loadFailed = (e: unknown, message?: string) =>
        toast.error(message ?? (e instanceof Error ? e.message : 'Preset loading failed'));

      // the opening started last owns $opening: one started before it (a slower request, a preset applied after
      // a later click) changes nothing
      let lastOpening = 0;
      const startOpening = (opening: OpeningPreset) => {
        $opening.next(opening);
        $openingFailed.next(false);
        $popularRequest.next(false);
        return ++lastOpening;
      };
      const setOpening = (token: number, opening: OpeningPreset | null) => {
        if (token === lastOpening) $opening.next(opening);
      };
      // it ended without its sound: the progress fades where it is
      const failOpening = (token: number) => {
        if (token !== lastOpening) return;
        $openingFailed.next(true);
        $opening.next(null);
      };

      // the clip of a preset heard from the list: the request of the last Play (a Play after it, Stop end it), the
      // start of its notes once the sound plays, whether its sound is one played once (a sound effect: PLAY ALL turned
      // off leaves it once, a loop loops again)
      let auditionRequest = 0;
      let auditionStart: Subscription | undefined;
      let soundOnce = false;
      // the place in PLAY ALL of the sound heard (-1: none, not of it)
      const heardInQueue = () =>
        $playAll.value?.findIndex((sound) => isHeard(sound, $auditioning.value, $auditionClip.value)) ?? -1;
      // whether the clip heard plays one pass alone: a sound played once, or one of PLAY ALL
      const playsOnce = () => soundOnce || heardInQueue() >= 0;
      const cancelAudition = () => {
        auditionRequest++;
        auditionStart?.unsubscribe();
        if ($auditioning.value !== null) $auditioning.next(null);
        if ($auditionClip.value !== null) $auditionClip.next(null);
      };
      // no clip to hear after all (its preset failed, has none any more, the track can't now): the track as it was;
      // PLAY ALL ends there, the Play of the browser with it (the preset it opened last the user's)
      const failAudition = (request: number) => {
        if (request === 0 || request !== auditionRequest) return;
        if ($playAll.value !== null) browserPlaysOff(model);
        cancelAudition();
        endAudition();
      };
      // the notes start once the switch of the sound is over (not in its fade): the clip from its start, in a loop or
      // one pass alone
      const startAudition = (request: number) => {
        auditionStart?.unsubscribe();
        auditionStart = $switching
          .pipe(
            filter((switching) => !switching),
            take(1)
          )
          .subscribe(() => {
            if (request === auditionRequest) playAudition(playsOnce());
          });
      };

      // the clip of a preset heard, once its sound plays (none, or the track can't now: the track as it was)
      const hearPresetClip = (clip: PresetClip | null, request: number) => {
        if (clip && auditionClip(clip)) startAudition(request);
        else failAudition(request);
      };
      // the clip of the current preset heard as it sounds: the one a row of a pack names, else the one it opened with,
      // else its request for the clip alone (not known: a reload, a save)
      const hearClip = async (id: string, request: number, named?: PresetClip) => {
        try {
          const opened = $opened.value;
          const clip = named ?? (opened?.id === id ? opened.clip : (await getPreset(id)).clip);
          if (request === auditionRequest) hearPresetClip(clip, request);
        } catch (e) {
          if (request === auditionRequest) loadFailed(e);
          failAudition(request);
        }
      };

      // in silence, once the sound of the preset before has faded out (a preset chosen meanwhile replaces it), its
      // clip with it (the track keeps a clip of the user; one heard from the list, `audition`, takes the place of
      // the clip of the track while it is heard: the one a row of a pack names, `clip`, else its own); one that throws
      // as it is applied doesn't become the current one. Its opening (`token`) ends with it. Data the schema refuses
      // throws at once; that and a throw as it is applied are reported (its id is public), whoever opened it
      const applyPreset = (
        preset: Preset,
        token: number,
        {
          auto = false,
          advanced = false,
          audition = 0,
          clip: named,
        }: { auto?: boolean; advanced?: boolean; audition?: number; clip?: PresetClip } = {}
      ) => {
        let data: PresetData;
        try {
          data = normalizePreset(preset.data);
        } catch (e) {
          captureLoadError(e, 'preset', preset.id);
          throw e;
        }
        const { clip } = preset;
        $opened.next(preset);
        setOpening(token, { id: preset.id, name: preset.name, requested: false });
        switchSound(() => {
          try {
            applySnapshot(data);
          } catch (e) {
            captureLoadError(e, 'preset', preset.id);
            loadFailed(e);
            failOpening(token);
            failAudition(audition);
            return;
          }
          if (audition && audition === auditionRequest) hearPresetClip(named ?? clip, audition);
          else if (clip) openPresetClip(clip);
          // (its info as Edit info changed it while it opened: `setInfo`; PLAY ALL turned off meanwhile: the user's)
          const info = $opened.value?.id === preset.id ? $opened.value.info : preset.info;
          const advancedNow = advanced && $playAll.value !== null;
          setCurrent(
            currentOf({ ...preset, clipId: clip?.id }, { auto, advanced: advancedNow }),
            presetHash(data),
            macroLevels(data),
            info
          );
          if (!auto && !advancedNow) addRecent(preset.id);
          setOpening(token, null);
          markOpened(preset.id);
        });
      };

      // a preset asked for ahead (the next of PLAY ALL): its answer waits for its opening, its sound loads meanwhile
      let prefetched: { id: string; preset: Promise<Preset> } | null = null;
      const prefetch = (id: string) => {
        if (prefetched?.id === id) return;
        const preset = getPreset(id);
        prefetched = { id, preset };
        preset.then((answer) => preloadSound(normalizePreset(answer.data))).catch(() => undefined);
      };
      const requestPreset = (id: string) => {
        const ahead = prefetched?.id === id ? prefetched.preset : null;
        prefetched = null;
        return ahead ? ahead.catch(() => getPreset(id)) : getPreset(id);
      };

      // its name in the list of ◀ ▶ is shown while it loads (none: a link); a failed request shows the current one
      // again. Its clip heard (the request of a Play: `audition`; the clip of a row of a pack: `clip`); opened by PLAY
      // ALL after the one before: `advanced`
      let lastRequest = 0;
      // the preset of a link not there for this browser and the request it was (opened again at a sign-in: it may be the
      // account's)
      let missingLink: { id: string; request: number } | null = null;
      const loadById = async (
        id: string,
        {
          errorMessage,
          audition = 0,
          advanced = false,
          clip,
          link = false,
        }: {
          errorMessage?: string;
          audition?: number;
          advanced?: boolean;
          clip?: PresetClip;
          // the preset of a link: one not there (deleted, or private) is told, a popular one opens
          link?: boolean;
        } = {}
      ) => {
        const request = ++lastRequest;
        const name = $list.value.find((item) => item.id === id)?.name ?? null;
        const token = startOpening({ id, name, requested: true });
        try {
          const preset = await requestPreset(id);
          if (missingLink?.id === id) missingLink = null;
          // fast ◀ ▶ clicks: only the last requested preset is applied
          if (request === lastRequest) applyPreset(preset, token, { audition, advanced, clip });
          else failAudition(audition);
        } catch (e) {
          const missing = link && e instanceof ApiRequestError && e.status === 404;
          if (missing) {
            missingLink = { id, request };
            $linkMissing.next('preset');
          } else loadFailed(e, errorMessage);
          failOpening(token);
          failAudition(audition);
          return missing;
        }
        return false;
      };

      // parallel calls share one request; on failure $top stays null and the next call retries
      let topRequest: Promise<PresetListItem[] | null> | null = null;
      const loadTop = ({ silent = false } = {}) => {
        if (!topRequest) {
          topRequest = getTopPresets()
            .then((list) => {
              $top.next(list);
              return list;
            })
            .catch((e) => {
              if (!silent) toast.error(e instanceof Error ? e.message : 'Presets loading failed');
              return null;
            })
            .finally(() => {
              topRequest = null;
            });
        }
        return topRequest;
      };

      const stopAudition = () => {
        $playAll.next(null);
        if ($auditioning.value === null) return;
        cancelAudition();
        endAudition();
      };
      // Play of the browser off, a clip heard from it stopped: a preset opened by the header (◀ ▶, Init)
      const endBrowserPlay = () => {
        browserPlaysOff(model);
        stopAudition();
      };
      // the presets of the account and its Favorites, as the server has them (a session gone: signed out here too)
      let ownRequest = 0;
      // the browser or the Save window opened once: the presets of an account are of use (loaded at its sign-in from
      // then on); none before (a session that never opens them asks nothing). Each opening asks for them while they
      // aren't loaded: a load that failed is asked again (else the Save window had no own preset to overwrite)
      let ownWanted = false;
      const wantOwn = () => {
        ownWanted = true;
        if ($signedIn.value && $own.value === null && !$ownLoading.value) void loadOwn();
      };
      // the stars of the account clicked here whose request isn't answered yet: an answer of Mine asked meanwhile may
      // be of before them, they are laid on its Favorites (but one the server refused); `loadStars`: those of the load
      // that runs (none: none runs), the unanswered ones as it was asked and those clicked since
      interface Star {
        id: string;
        on: boolean;
        refused: boolean;
      }
      const unansweredStars = new Set<Star>();
      let loadStars: Set<Star> | null = null;
      const loadOwn = async () => {
        const request = ++ownRequest;
        const stars = new Set(unansweredStars);
        loadStars = stars;
        $ownLoading.next(true);
        try {
          const { presets: own, favorites } = await getMine();
          if (request !== ownRequest || !$signedIn.value) return;
          $own.next(own);
          $mine.next(own.map(({ id }) => id));
          $favorites.next(
            [...stars].reduce(
              (list, { id, on, refused }) => (refused ? list : withFavorite(list, id, on)),
              favorites
            )
          );
        } catch (e) {
          if (request !== ownRequest) return;
          if (e instanceof ApiRequestError && e.status === 401) account?.[1].sessionGone();
          else toast.error(e instanceof Error ? e.message : 'Your presets could not be loaded');
        } finally {
          if (request === ownRequest) {
            $ownLoading.next(false);
            loadStars = null;
          }
        }
      };

      // the browser closed (by itself, or for the piano roll: a click on the clip right of the keys), its Play off: a
      // clip heard from it plays on as the clip of the track where the track was free, else the clip of the user is
      // back, the track stopped (one still to come isn't heard)
      const setBrowserOpen = (open: boolean) => {
        if (open) {
          setRollOpen(false);
          wantOwn();
        } else {
          browserPlaysOff(model);
          if ($auditioning.value !== null) {
            cancelAudition();
            keepAudition();
          }
        }
        $browserOpen.next(open);
      };

      // the clip of a preset heard (a Play of a row, PLAY ALL): its preset opens, the current one (none opening after
      // it) isn't opened again; the clip a row of a pack names (`clip`), else its own. In PLAY ALL the next one is asked
      // for and loaded ahead
      const hear = (
        id: string,
        { advanced = false, clip }: { advanced?: boolean; clip?: PresetClip } = {}
      ) => {
        cancelAudition();
        const request = auditionRequest;
        $auditioning.next(id);
        if (clip) $auditionClip.next(clip.id);
        holdAudition();
        const opening =
          $current.value?.id === id && $opening.value === null
            ? hearClip(id, request, clip)
            : loadById(id, { audition: request, advanced, clip });
        // (after its own request: one asked for ahead is its answer)
        prefetchNext();
        return opening;
      };
      // the one after the sound heard in PLAY ALL (none: not in it, or the last)
      const nextInQueue = () => {
        const at = heardInQueue();
        return at >= 0 ? $playAll.value?.[at + 1] : undefined;
      };
      // (a preset after itself, another sound of it, is the current one: nothing to ask for)
      const prefetchNext = () => {
        const next = nextInQueue();
        if (next && next.id !== $auditioning.value) prefetch(next.id);
      };
      // the clip heard came to the end of a pass: PLAY ALL plays the next of its list (none: it ends by itself, the
      // preset it opened last the user's), a clip heard once ends (the clip of the track is back, the Play of the
      // browser off: nothing plays, Space plays again, an arrow opens), a loop plays on. The pass of a sound effect
      // holds its tail (its clip is as long as its sound at least: scripts/packs/pack.mjs)
      const passed = () => {
        if ($auditioning.value === null) return;
        const next = nextInQueue();
        if (next) hear(next.id, { advanced: true, clip: next.clip });
        else if (playsOnce()) endBrowserPlay();
      };

      // the rows of Mine of the account as a change made here left them: an answer of the server asked before it is
      // stale (it would put them back as they were), asked again
      const setOwn = (rows: OwnPresetItem[]) => {
        $own.next(rows);
        if ($ownLoading.value) void loadOwn();
      };
      // the rows of own presets changed (who sees them, a name), the current one and the one opened with them
      const changeOwn = (ids: string[], patch: Partial<OwnPresetItem>) => {
        if ($own.value)
          setOwn($own.value.map((item) => (ids.includes(item.id) ? { ...item, ...patch } : item)));
        const opened = $opened.value;
        if (opened && ids.includes(opened.id))
          $opened.next({
            ...opened,
            ...(patch.name !== undefined && { name: patch.name }),
            ...(patch.private !== undefined && { private: patch.private }),
          });
        const current = $current.value;
        if (current && patch.name !== undefined && ids.includes(current.id))
          $current.next({ ...current, name: patch.name });
      };
      // clips of the account that followed its presets (the answer of a save or a change of who sees them): the track
      // and the clip the preset opened opens with know them as the server has them now
      const followClips = (clips: readonly FollowedClip[] | undefined) => {
        if (!clips || clips.length === 0) return;
        clipsFollowed(clips);
        const opened = $opened.value;
        const followed = opened?.clip && clips.find(({ id }) => id === opened.clip?.id);
        if (!opened?.clip || !followed) return;
        const { private: _, ...clip } = opened.clip;
        $opened.next({
          ...opened,
          clip: followed.to
            ? { ...clip, id: followed.to }
            : { ...clip, ...(followed.private && { private: true }) },
        });
      };

      const step = async (direction: 1 | -1) => {
        // without a list (Init, a preset from the link) ◀ ▶ walk the popular presets
        if ($list.value.length === 0) {
          // clicks while loading are dropped
          if (topRequest) return;
          const top = $top.value ?? (await loadTop());
          if (top) $list.next(top);
        }
        const list = $list.value;
        if (list.length === 0) return;
        // (a step taken: ◀ ▶ opened a preset of the list)
        featureUsed('preset', 'open');
        endBrowserPlay();
        // from the selected preset (a row of the browser clicked opens while its sound is still to come); not in the
        // list: ▶ starts from the first (most popular), ◀ from the last
        const selected = selectedOf($opening.value, $current.value);
        const index = list.findIndex(({ id }) => id === selected);
        await loadById(list[stepIndex(list.length, index, direction, true)].id);
      };

      // start without a link (or after a link not there): a random popular preset, unless something was loaded, saved
      // or changed meanwhile; random, not the first: none of them is opened for every visitor; fails silently, the
      // synth stays in Init. Its request shows in the progress, its name once it is picked
      const openPopular = async () => {
        const start = lastRequest;
        const untouched = () => lastRequest === start && !$current.value && isInit();
        $popularRequest.next(true);
        const top = await loadTop({ silent: true });
        if (!top?.length || !untouched()) {
          $popularRequest.next(false);
          return;
        }
        const picked = top[Math.floor(Math.random() * top.length)];
        const token = startOpening({ id: picked.id, name: picked.name, requested: true });
        const preset = await getPreset(picked.id).catch(() => null);
        // (data the schema refuses throws before anything changed: it stays in Init too)
        try {
          if (preset && untouched()) return applyPreset(preset, token, { auto: true });
        } catch (e) {
          console.error('The popular preset could not be applied', e);
        }
        failOpening(token);
      };

      return {
        restore,
        loadById,
        loadTop,
        openPopular,
        // the next or the one before of the list (◀ ▶): opened by the user
        next: () => step(1),
        prev: () => step(-1),
        setList: (list: ListedPreset[]) => $list.next(list),
        // the saved preset becomes current, current params are its params, it is as the save wrote it (the card of the
        // browser, the clip heard); a new one is of Mine (its edit token kept); one overwritten (what its data does
        // told) in the popular presets as saved
        setSaved: (preset: SavedPreset) => {
          // (private: a private preset written; a sound saved before is a save as before, whoever sees it)
          featureUsed('preset', preset.private && !preset.existed ? 'save_private' : 'save');
          const own = $own.value;
          if (preset.editToken) {
            setEditToken(preset.id, preset.editToken);
            $mine.next(toFront($mine.value, preset.id));
          } else if ($signedIn.value && (preset.own || own?.some(({ id }) => id === preset.id))) {
            // (one of the account: its row as the answer tells it; not loaded yet, they load whole, one load asked before
            // the save again)
            $mine.next(toFront($mine.value, preset.id));
            const rows = own && ownSaved(own, preset);
            if (rows) setOwn(rows);
            else if (own || $ownLoading.value) void loadOwn();
          }
          const before = $opened.value?.id === preset.id ? $opened.value : null;
          setCurrent(currentOf(preset), currentHash(), macroLevels(getSnapshot()), preset.info);
          const { written } = preset;
          $opened.next(written ? writtenPreset({ ...preset, written }, before) : null);
          addRecent(preset.id);
          if (preset.dataFeatures && $top.value)
            $top.next(withRow($top.value, preset.id, (item) => savedRow(item, preset)));
          // (the clip it opens with as written, then as it followed it)
          followClips(preset.clips);
        },
        // Edit info of an own preset: the current one, the one opening (it becomes current with it) and the popular
        // presets know it (the lists of the browser its queries: InfoDialog)
        setInfo: (id: string, info: PresetInfo) => {
          if ($current.value?.id === id) $currentInfo.next(info);
          const opened = $opened.value;
          if (opened?.id === id) $opened.next({ ...opened, info });
          if ($top.value) $top.next(withInfo($top.value, id, info));
        },
        // a star of a row: in Favorites (the last first) or out of it; signed in, the account's (shown at once, back
        // where the request fails; an answer of Mine asked before it keeps it)
        toggleFavorite: (id: string) => {
          // (of this browser: as stored now, another tab may have changed it)
          if (!$signedIn.value)
            return changeIds($favorites, FAVORITES_KEY, (favorites) => {
              const on = !favorites.includes(id);
              if (on) featureUsed('preset', 'favorites');
              return withFavorite(favorites, id, on);
            });
          const before = $favorites.value;
          const on = !before.includes(id);
          if (on) featureUsed('preset', 'favorites');
          $favorites.next(withFavorite(before, id, on));
          const star: Star = { id, on, refused: false };
          unansweredStars.add(star);
          loadStars?.add(star);
          setFavorite(id, on)
            .catch((e: unknown) => {
              star.refused = true;
              $favorites.next(undoFavorite($favorites.value, before, id));
              toast.error(e instanceof Error ? e.message : 'The favorite was not saved');
            })
            .finally(() => unansweredStars.delete(star));
        },
        // own presets made private or public (a user's choice): the rows of Mine as the server changed them; those of a
        // name a public preset has stay private (`taken`: the browser asks for another name). Throws as the request does
        setVisibility: async (ids: string[], isPrivate: boolean) => {
          const answer = await setPresetsVisibility(ids, isPrivate);
          // (none changed, all `taken` or `duplicate`: no use; one renamed then is told by the rename)
          if (answer.changed.length > 0) featureUsed('preset', isPrivate ? 'make_private' : 'make_public');
          changeOwn(answer.changed, { private: isPrivate });
          followClips(answer.clips);
          return answer;
        },
        // an own preset of the account as Edit info changed it (its name, who sees it; its clip as it followed it)
        changeOwn: (id: string, patch: Partial<OwnPresetItem>, clips?: readonly FollowedClip[]) => {
          changeOwn([id], patch);
          followClips(clips);
        },
        // own presets deleted (a user's choice): out of Mine and Favorites; the current one among them is no preset
        // any more (its sound stays). Throws as the request does
        deleteOwn: async (ids: string[]) => {
          const { deleted } = await deletePresets(ids);
          featureUsed('preset', 'delete');
          const gone = (id: string) => deleted.includes(id);
          if ($own.value) setOwn($own.value.filter((item) => !gone(item.id)));
          $mine.next($mine.value.filter((id) => !gone(id)));
          $favorites.next($favorites.value.filter((id) => !gone(id)));
          const current = $current.value;
          if (current && gone(current.id)) {
            $current.next(null);
            $currentInfo.next(null);
            $presetMacros.next(null);
            clearUrlPresetId();
          }
          return deleted;
        },
        // the presets of the account signed in again (Mine), its Favorites
        loadOwn,
        // the presets of the account are of use (the Save window opened): loaded once
        wantOwn,
        // an account signed in: what this browser kept goes to it (its edit tokens and Favorites here no more, a toast
        // tells how many), then its own presets and Favorites where the browser or the Save window opened since the
        // page did (else as one of them opens); a preset or a clip of a link that wasn't there may be its own (opened
        // again)
        signedIn: async () => {
          $signedIn.next(true);
          // (Mine and the Save window wait for the claim as for a load: failed, a Retry would race it; one wanted
          // meanwhile is loaded after it. What the account left before is not sent again)
          const left = new Set(readIds(CLAIM_LEFT_KEY));
          const claiming = keptHere(left) !== null;
          const request = ownRequest;
          if (claiming) {
            $ownLoading.next(true);
            const claimed = await claimKept(left);
            if (claimed.presets + claimed.clips + claimed.favorites > 0) {
              model.$claimNote.next(claimed);
              model.$claimed.next(claimed);
            }
          }
          if (!$signedIn.value) return;
          if (ownWanted || $browserOpen.value) await loadOwn();
          else if (claiming && request === ownRequest) $ownLoading.next(false);
          // (only over the sound opened in its place, untouched: nothing chosen, opened or changed since)
          const link = missingLink;
          const current = $current.value;
          const untouched =
            link !== null &&
            lastRequest === link.request &&
            (current ? current.auto === true && !$dirty.value : isInit());
          // (not there again: a popular one in its place, as at the start; the link opened again cut the one that was
          // coming, a session sent with the first request too: /api/me answered after it)
          if (link && untouched && $signedIn.value)
            void loadById(link.id, { link: true }).then((missing) => (missing ? openPopular() : undefined));
          // (the clip of a link over a track that isn't the user's, as the clip of a preset: no notes, or the
          // clip a preset opened, unchanged; never over a clip of the user)
          const clipLink = $clipLinkMissing.value;
          if (clipLink && $signedIn.value) void loadClipById(clipLink, { ifFree: true });
        },
        // signed out (or never in): Mine and Favorites of this browser (what the account took stays its own); out of
        // an account, what it left goes to the next sign-in again
        signedOut: () => {
          if ($signedIn.value) writeStored('localStorage', CLAIM_LEFT_KEY, null);
          ownRequest++;
          loadStars = null;
          $signedIn.next(false);
          model.$claimNote.next(null);
          $own.next(null);
          $ownLoading.next(false);
          $mine.next(editTokenIds());
          $favorites.next(readIds(FAVORITES_KEY));
        },
        // Play of a row: its preset opens and its clip is heard (once its sound plays, from the start, in a loop) in
        // place of the clip of the track, until Stop; a Play of another row takes its place. The track stops at once.
        // The current preset (none opening after it) isn't opened again: its clip is heard with the sound as it is
        // (its knobs turned since stay)
        audition: (id: string) => {
          featureUsed('preset', 'audition');
          $playAll.next(null);
          soundOnce = false;
          return hear(id);
        },
        // a sound of a pack heard (its row, its cover: a preset and the clip of the row) as a Play of a row: its clip in
        // a loop, or once (`once`: a sound effect); with PLAY ALL (`queue`: the rows of the pack in their order) each
        // once, then the next one opens and plays (its sound loaded ahead; another sound of the same preset plays with
        // its sound as it is), off at the end of the list. The browser counts the use
        playPack: (
          sound: HeardSound,
          { once = false, queue = null }: { once?: boolean; queue?: HeardSound[] | null } = {}
        ) => {
          $playAll.next(queue);
          soundOnce = once;
          return hear(sound.id, { clip: sound.clip });
        },
        // PLAY ALL turned on (`queue`) or off as a sound of the pack plays: on, the next one after its pass (the one
        // heard plays one pass); off, a clip heard once ends after it, a loop plays on
        setPlayAll: (queue: HeardSound[] | null) => {
          $playAll.next(queue);
          if ($auditioning.value === null) return;
          setAuditionOnce(playsOnce());
          prefetchNext();
        },
        // Stop (a row clicked): the clip of the track is back, the track stopped; the preset stays. None heard: nothing
        stopAudition,
        // whether the clip heard from the browser plays one pass alone (a sound effect, PLAY ALL): its notes are heard,
        // not played (usePresetUsageTracker)
        heardOnce: () => $auditioning.value !== null && playsOnce(),
        // a click on the clip of a preset in the browser (its card): the clip of the track, for its editor (false: not
        // now, REC records or a clip of a link loads); the one heard plays on (not heard yet: it doesn't start), Play of
        // the browser off
        takeClip: (saved: PresetClip) => {
          if (!takeTrackClip(saved)) return false;
          featureUsed('preset', 'take_clip');
          cancelAudition();
          browserPlaysOff(model);
          return true;
        },
        // the browser over the synth in place of the piano roll; closed, its Play goes off, a clip heard from it plays
        // on where the track was free, else stops
        setBrowserOpen,
        passed,
        // Play of the browser on (Space, the Play of a clip) or off
        setBrowserPlay: (on: boolean) => $browserPlay.next(on),
        toggleBrowser: () => setBrowserOpen(!$browserOpen.value),
        // the browser open on Mine (the browser takes the ask), or the ask taken
        openMine: () => {
          model.$mineAsked.next(true);
          setBrowserOpen(true);
        },
        mineShown: () => model.$mineAsked.next(false),
        // the note over Mine of what the first sign-in took: dismissed
        dismissClaimNote: () => model.$claimNote.next(null),
        // back to Init: the default sound without a preset
        reset: () => {
          endBrowserPlay();
          lastRequest++; // a preset still loading is not applied over Init
          const token = startOpening({ id: null, name: INIT_NAME, requested: false });
          switchSound(() => {
            try {
              applySnapshot(normalizePreset({}));
              setCurrent(null, null, null);
            } finally {
              setOpening(token, null);
            }
          });
        },
      };
    })
    .subscriptions((model, { restore, loadById, loadTop, openPopular }) => {
      const { $current, $currentInfo, $loadedHash, $presetMacros, $dirty, $favorites, $recent, $signedIn } =
        model;
      // a clean preset opens from the url by itself, a start without one opens a popular preset instead of Init
      const saveTabState = (data = getSnapshot(), hash = hashOf(data)) => {
        const current = $current.value;
        const kept = current ? current.auto || hash !== $loadedHash.value : hash !== INIT_HASH;
        const info = $currentInfo.value;
        const macros = $presetMacros.value;
        const state = {
          current,
          loadedHash: $loadedHash.value,
          data,
          ...(info && { info }),
          ...(macros && { macros }),
        };
        writeStored('sessionStorage', TAB_STATE_KEY, kept ? state : null);
      };
      return [
        defer(() => {
          const urlId = getUrlPresetId();
          const saved = readStored('sessionStorage', TAB_STATE_KEY, null, isTabState);
          // after a reload the tab keeps its state, unless it was given a link to another preset
          if (saved && chosenId(saved.current) === urlId) {
            restore(saved);
            return loadTop({ silent: true });
          }
          // with a link only its preset opens, the popular list loads meanwhile for ◀ ▶; one not there for this
          // browser (deleted, or private) is told and a popular one opens in its place
          return urlId
            ? Promise.all([
                loadTop({ silent: true }),
                loadById(urlId, { errorMessage: 'Preset from the link was not found', link: true }).then(
                  (missing) => (missing ? openPopular() : undefined)
                ),
              ])
            : openPopular();
        }).subscribe(),
        merge($snapshotChanges, $current, $currentInfo)
          .pipe(debounceTime(200))
          .subscribe(() => {
            const data = getSnapshot();
            const hash = hashOf(data);
            $dirty.next(isDirty($loadedHash.value, hash));
            saveTabState(data, hash);
          }),
        // a reload within the debounce, while a knob is dragged
        fromEvent(window, 'pagehide').subscribe(() => saveTabState()),
        // presets of this browser gone (its account deleted): Mine without them
        $presetTokensRemoved.subscribe((ids) =>
          model.$mine.next(model.$mine.value.filter((id) => !ids.includes(id)))
        ),
        // another tab changed a list of this browser (null: the storage cleared): this one shows it
        fromEvent<StorageEvent>(window, 'storage').subscribe(({ key }) => {
          if ((key === null || key === FAVORITES_KEY) && !$signedIn.value)
            $favorites.next(readIds(FAVORITES_KEY));
          if (key === null || key === RECENT_KEY) $recent.next(readIds(RECENT_KEY));
        }),
      ];
    })
    // an account signed in or out (none: a guest)
    .subscriptions((_, { signedIn, signedOut }) => {
      const $user: Observable<unknown> = account?.[0].$user ?? EMPTY;
      return $user
        .pipe(
          map((user) => user !== null),
          distinctUntilChanged()
        )
        .subscribe((on) => (on ? void signedIn() : signedOut()));
    })
    // the progress of an opening follows its request, then the switch of the sound
    .subscriptions(({ $opening, $popularRequest, $openingFailed, $loadProgress }) =>
      combineLatest([$opening, $popularRequest, $switchProgress, $openingFailed])
        .pipe(
          map(([opening, popularRequest, switching, failed]) =>
            loadProgress(opening, popularRequest, switching, failed)
          ),
          distinctUntilChanged()
        )
        .subscribe($loadProgress)
    )
    // the track ended the clip heard (its Stop, REC, a MIDI Clock): no Play of a row is on, the browser's Play off;
    // so the Stop of the track off a loop the browser played (the window doesn't cover the clip right of the keys):
    // the arrows open alone
    .subscriptions((model, { passed }) => [
      $trackAuditioning
        .pipe(filter((auditioning) => !auditioning && model.$auditioning.value !== null))
        .subscribe(() => {
          model.$auditioning.next(null);
          model.$auditionClip.next(null);
          browserPlaysOff(model);
        }),
      $trackStops.subscribe(() => browserPlaysOff(model)),
      // the clip heard played a pass: the next of PLAY ALL, or its end
      $trackPasses.subscribe(passed),
      // PLAY ALL off (Stop, the window closed, a preset chosen, the end of its list): the preset it opened last is the
      // user's from there, its listen and stay counted from a note the user plays (the notes of its clips are heard,
      // not played: usePresetUsageTracker)
      model.$playAll
        .pipe(
          map((queue) => queue === null),
          distinctUntilChanged(),
          filter((off) => off)
        )
        .subscribe(() => {
          const current = model.$current.value;
          if (current?.advanced) model.$current.next(chosenOf(current));
        }),
    ])
    // the piano roll opened (its preview, Automate in clip): the browser closes (the roll shows the clip heard, which
    // plays on, where the track was free, else the clip of the user)
    .subscriptions(({ $browserOpen }, { setBrowserOpen }) =>
      $rollOpen.pipe(filter((open) => open && $browserOpen.value)).subscribe(() => setBrowserOpen(false))
    );

export const {
  ModelProvider: PresetsProvider,
  useModel: usePresets,
  // (null outside the provider: the roll of a spec)
  Context: PresetsContext,
} = rxModelReact('presets', presets);
