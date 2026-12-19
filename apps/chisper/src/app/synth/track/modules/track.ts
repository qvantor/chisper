import {
  BehaviorSubject,
  combineLatest,
  debounceTime,
  defer,
  distinctUntilChanged,
  filter,
  fromEvent,
  map,
  merge,
  pairwise,
  skip,
  startWith,
  Subject,
  Subscription,
  tap,
} from 'rxjs';
import { isEqual, omit, pick } from 'lodash';
import toast from 'react-hot-toast';
import { ArrayBS, PrimitiveBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import {
  AutoLine,
  AutoPoint,
  autoPointCount,
  CLIP_BAR,
  CLIP_LENGTH_DEFAULT,
  CLIP_LENGTH_MAX,
  CLIP_NOTES_MAX,
  CLIP_POINTS_MAX,
  CLIP_PPQ,
  Clip,
  ClipAuto,
  ClipNote,
  ClipResponse,
  clipHash,
  clipSchema,
  emptyClip,
  FollowedClip,
  hasContent,
  MacroId,
  MACROS,
  normalizeAuto,
  normalizeClip,
  normalizedClipHash,
  PresetClip,
} from '@chisper/preset-schema';
import type { AppModule } from '../../../app/modules';
import { readStored, writeStored } from '../../../common/services';
import { countBucket, featureUsed, track as trackEvent } from '../../../common/services/analytics';
import { ApiRequestError } from '../../../presets/services/api';
import { getUrlClipId, setUrlClipId } from '../../../presets/services/url';
import { midiToNote, noteToMidi } from '../../services';
import { sourceKey } from '../../common/modules/input-controller';
import { focusTakesKeys } from '../../common/modules/keyboard-controller';
import type { InputControllerModule, NoteSource } from '../../common/modules/input-controller';
import { DEFAULT_AMOUNT } from '../../common/modules/modulation';
import type { ModulationModule } from '../../common/modules/modulation';
import type { SynthCoreModule } from '../../common/modules/synth-core';
import type { SynthModule } from '../../common/modules/synth';
import type { TransportModule } from '../../common/modules/transport';
import { CreateTrackClock, createTrackClock } from '../track-clock';
import {
  autoWithLength,
  AutoPiece,
  Knot,
  lineKnots,
  lineLevel,
  loopPieces,
  movesOf,
  playedLine,
  playedLines,
  resumePieces,
  startPieces,
  stepTicks,
  timedPieces,
  valueOf,
} from '../track-auto';
import {
  keysOf,
  loopEvents,
  loopTick,
  passStart,
  PlayedNote,
  playedNotes,
  soundingAt,
  TrackEvent,
  withoutEnded,
} from '../track-events';
import { ClipBody, ClipHistory, emptyHistory, record, redo, undo } from '../track-history';
import { LinePart, replaceSpan, THIN_ERROR, thinPoints, tidyPoints } from '../auto-edit';
import { finishNote, HeldNote, insertNotes, loopLength, withLength } from '../track-edit';
import { MidiImport, MidiPart, parseMidiFile } from '../midi-file';
import { automatePlan, macroNameOf } from '../automate-knob';
import { fetchClip } from '../services/clips-api';
import { $clipsGone } from '../services/clip-edit-tokens';

// seconds: a note of the track goes to the synth this long before its time, in the order of their times (a note of
// the keys meanwhile doesn't mix up its phrase, its legato or the stack of mono): a step of currentTime (a device
// buffer: up to 40 ms on Android) and the way of a message to the audio thread
export const TRACK_LEAD = 0.05;

// the source the track presses its keys as (the input controller)
export const TRACK = 'track' as const;

// the inputs a recording takes: the computer keyboard and the piano on the screen, MIDI. Not the track's own notes,
// nor the roll's (its keys and the sound of its edits: an edit would be recorded again)
const RECORDED: ReadonlySet<NoteSource> = new Set<NoteSource>(['keys', 'midi']);

// no note held (the roll asks every frame)
const NO_NOTES: readonly ClipNote[] = [];
// no part of a line written that the clip doesn't have yet (the lane asks every frame)
const NO_PARTS: readonly LinePart[] = [];

// a .mid of several parts waiting for those to import to be chosen
export interface PendingMidi {
  bytes: Uint8Array | ArrayBuffer;
  parts: MidiPart[];
}

// the state of the tab (sessionStorage): the clip, its id and the hash it was saved or loaded with, so a reload
// keeps a clip not saved yet; whether a preset opened it, whether its link opens for its owner alone (missing: no)
const TAB_STATE_KEY = 'trackState';
interface TabState {
  clip: Clip;
  id: string | null;
  hash: string | null;
  byPreset?: boolean;
  private?: boolean;
}
const isTabState = (value: unknown): value is TabState => {
  const {
    clip,
    id,
    hash,
    byPreset,
    private: isPrivate,
  } = (value ?? {}) as Partial<Record<keyof TabState, unknown>>;
  return (
    (id === null || typeof id === 'string') &&
    (hash === null || typeof hash === 'string') &&
    (byPreset === undefined || typeof byPreset === 'boolean') &&
    (isPrivate === undefined || typeof isPrivate === 'boolean') &&
    clipSchema.safeParse(clip).success
  );
};

// changed since it was saved or loaded (by the hashes); not saved yet: once it has notes or points of lines
export const dirtyOf = (clip: Clip, hash: string | null) =>
  hash === null ? hasContent(clip) : clipHash(clip) !== hash;

// a clip of the track as it is put in place: its notes, its link and hash, its undo, its origin, whether its link opens
// for its owner alone (the clip of the track waits so aside while the clip of a preset is heard from the list of
// presets: it comes back as it was)
interface ClipState {
  clip: Clip;
  id: string | null;
  hash: string | null;
  history: ClipHistory;
  byPreset: boolean;
  isPrivate: boolean;
}

// a saved clip (of a link, of a preset) as the server gave it, with its hash; private as it told its owner
const savedOf = ({ id, clip, private: isPrivate }: PresetClip) => {
  const normalized = normalizeClip(clip);
  return { clip: normalized, id, hash: normalizedClipHash(normalized), isPrivate: isPrivate === true };
};

// why the clip of a preset can't be heard from the list now: REC records, a MIDI Clock leads the tempo
export type AuditionBlock = 'rec' | 'midi';

const bodyOf = ({ length, notes, auto }: ClipBody): ClipBody => ({ length, notes, ...(auto && { auto }) });

// a body with these points of the line of macro `id` (none or null: no line; switched off as it was, or `off`), the
// loop after it as `before` had it (loopLength: a point past it takes it to the end of its bar), the line as the clip
// keeps it (normalizeAuto), the others the same objects (the loop ends after their points; the player tells a line
// changed by its object); no line: auto undefined, so an edit takes them away. Null past CLIP_POINTS_MAX points in
// all (a toast says so)
const withLine = (
  body: ClipBody,
  id: MacroId,
  points: readonly AutoPoint[] | null,
  before = body,
  off = !!body.auto?.[id]?.off
): ClipBody | null => {
  const lines: ClipAuto = omit(body.auto, id);
  if (points?.length) lines[id] = { points: [...points], ...(off && { off: true as const }) };
  if (autoPointCount(lines) > CLIP_POINTS_MAX) {
    toast(`The clip is full: ${CLIP_POINTS_MAX} points of lines`, { id: 'clip-points-full' });
    return null;
  }
  const length = loopLength(before, body.notes, lines);
  const line = normalizeAuto(pick(lines, id), length)?.[id];
  const auto = MACROS.flatMap((other): [MacroId, AutoLine][] => {
    const kept = other === id ? line : body.auto?.[other];
    return kept ? [[other, kept]] : [];
  });
  return {
    length,
    notes: body.notes,
    auto: auto.length ? (Object.fromEntries(auto) as ClipAuto) : undefined,
  };
};

// how REC records: the loop runs on a bar at a time as the player comes to its end (Extend), or it goes round at its
// length, what is recorded over what it has (Overdub)
export type RecordMode = 'extend' | 'overdub';
// the mode of a clip by default: Overdub over notes or lines, Extend over none
const modeOf = (clip: Clip): RecordMode => (hasContent(clip) ? 'overdub' : 'extend');

// seconds without a move after which a CC stops writing the line of its macro (nor does a move of a hand that doesn't
// hold its knob, its menu, Default, tell a release): at the next tick of the player
export const TOUCH_PAUSE = 0.5;

// a macro REC writes into its line (a hand on its knob, a CC): the tick of the transport the pass it is in starts at,
// the part of the pass written from `from` (ticks of the loop), its points so far, its last position and value, and
// the time of the context of its last move (TOUCH_PAUSE after it it is over, unless a hand holds the knob)
interface Touch {
  pass: number;
  from: number;
  points: AutoPoint[];
  last: number;
  value: number;
  moved: number;
}

// a part of a take of the line of macro `k`: the points written from `from` to `to` (ticks of the loop)
interface WrittenPart extends LinePart {
  k: number;
}

// where the output plays (the tick of the transport its pass starts at) since the last point of a touch (in the pass
// from `touch`): gone back (a locate), in the same pass, over the seam into the next one, or past a whole pass held
// (`pass` is the start of a pass, rounded: half a loop of slack)
const passesSince = (touch: number, pass: number, length: number) =>
  pass < touch ? 'back' : pass === touch ? 'same' : pass - touch > 1.5 * length ? 'whole' : 'seam';

// a line as the player plays it: the tick of the transport its pieces were sent up to, the ticks of the steps of the
// knots they were sent along (stepTicks of a tempo: of a new one it goes on along new knots, resumePieces; none: it
// starts there with a step to its level, Play, a locate, a line changed: what was sent before is no more from there)
// and the end of the last piece sent since (seconds of the context: no new tempo before it)
interface LineState {
  sent: number;
  lead?: number;
  until?: number;
}

// the polyline of a line as it was made: for the line, the loop and the step of a tempo
interface LineKnots {
  line: AutoLine;
  length: number;
  lead: number;
  knots: Knot[];
}

interface Dependencies {
  app: AppModule;
  synthCore: SynthCoreModule;
  transport: TransportModule;
  inputController: InputControllerModule;
  synth: SynthModule;
  modulation: ModulationModule;
  // the clock of the player (a worker; the specs tick their own)
  createClock?: CreateTrackClock;
  // a clip by its id (the API)
  loadClip?: (id: string) => Promise<ClipResponse>;
}

// the track: one clip of notes and lines of the macros in a loop, played into the synth at the tempo and the position
// of the transport (a note of the source `track`, TRACK_LEAD ahead of its time; the pieces of a line to the engine as
// much ahead, its macro held: the level of the preset waits); edited by the piano roll with an undo, kept by the tab,
// saved apart from the presets and opened by a link (?clip=) or by a preset that names it
export const track = ({
  app: [{ $windowKeyDown }],
  synthCore: [{ audioCtx, engine }],
  transport: [
    {
      $bpm,
      $source,
      $tempo,
      $playing: $transportPlaying,
      $changes,
      scheduled,
      beatAt,
      timeAt,
      contextTimeAt,
    },
    { setBpm, locate, setPlaying, scheduleUntil },
  ],
  inputController: [{ $onPress, $onRelease }, { onPress, onRelease }],
  synth: [, { followFx }],
  modulation: [
    { $routes, $macros },
    { automate, releaseMacros, setAutomation, setLinesPlaying, endWritten, addRoute, setMacroName },
  ],
  createClock = createTrackClock,
  loadClip = fetchClip,
}: Dependencies) =>
  rxModel(() => {
    const $clip = new BehaviorSubject<Clip>(emptyClip($bpm.value));
    // the id it was saved or loaded under (null: not saved) and the hash then
    const $id = new PrimitiveBS<string | null>(null);
    const $savedHash = new PrimitiveBS<string | null>(null);
    // the clip saved under that id opens for its owner alone (an account's, private; not known: public)
    const $clipPrivate = new PrimitiveBS<boolean>(false);
    const $dirty = new PrimitiveBS<boolean>(false);
    // Play is on: the track plays while the transport does (a MIDI Clock starts and stops it)
    const $armed = new PrimitiveBS<boolean>(false);
    const $playing = new PrimitiveBS<boolean>(false);
    const $history = new BehaviorSubject<ClipHistory>(emptyHistory());
    // the piano roll is open (desktop: over the synth, the keys and the preview stay)
    const $rollOpen = new PrimitiveBS<boolean>(false);
    // the line of a macro the roll is asked to show (Automate in clip): its tab opened and chosen, the keys on it, as
    // it opens or while it is open; taken by it (null: none waits)
    const $shownLine = new PrimitiveBS<MacroId | null>(null);
    // a .mid of several parts imported: the dialog chooses its parts (null: none)
    const $midiImport = new BehaviorSubject<PendingMidi | null>(null);
    // the clip of a link the server doesn't have for this browser (deleted, or private: of another account, or of one
    // not signed in here): its id (the presets model opens it again at a sign-in), a toast tells it
    const $linkMissing = new BehaviorSubject<string | null>(null);
    // the pitches of the track the output plays now (the keys light them in their own color)
    const $sounding = new BehaviorSubject<number[]>([]);
    // the player: the tick of the transport (ticks over the loops from beat 0) up to which the notes were sent (null:
    // from where the transport is at the next tick), the pitches it holds in the synth, the time of the context its
    // play started at (the output before it is not the track), the notes as they play, whether it waits for the
    // transport to be located (a MIDI Start takes it to beat 0 at the next clock), and the tick of the transport the
    // loops count from: the start of the pass it starts in (beat 0 is tick 0 of the loop: a Song Position plays it at
    // its position modulo the length), of the one REC ran the loop on from its loop; the lines that hold their macros
    // (null: none holds it)
    const player = {
      next: null as number | null,
      held: new Set<number>(),
      from: 0,
      played: [] as PlayedNote[],
      waiting: false,
      offset: 0,
      lines: MACROS.map((): LineState | null => null),
    };
    // the macros a hand or a CC took from their lines while they played (the level of the preset): until Stop or
    // resumeLine
    const $takenOver = new ArrayBS<boolean[]>(MACROS.map(() => false));
    // the polylines of the lines, by macro
    const knotsCache = MACROS.map((): LineKnots | null => null);
    // an edit dragged over many moves is one step of the undo: the clip before its first change, and the history
    // then (a cancelled drag puts both back)
    const gesture: { before: ClipBody | null; history: ClipHistory | null; recorded: boolean } = {
      before: null,
      history: null,
      recorded: false,
    };
    // REC is on: the notes of the inputs go into the loop while the track plays, over its notes, and the macros a hand
    // or a CC moves into their lines; Extend runs the loop on to the bar the player comes to (up to the longest loop),
    // it doesn't go round; Overdub goes round
    const $recording = new PrimitiveBS<boolean>(false);
    const $recordMode = new PrimitiveBS<RecordMode>('extend');
    // notes recorded into the clip: the notes before and after (the roll keeps its selection on the same notes)
    const $recorded = new Subject<{ before: ClipNote[]; after: ClipNote[] }>();
    // the Stop of the track (its key, its Space, the one of the clip right of the keys, the export, a MIDI Clock gone),
    // not the stops of the clip of a preset heard from the browser as it steps (the browser's Play goes off with it)
    const $stops = new Subject<void>();
    // the recording: the notes the inputs hold (by sourceKey; each goes into the loop as it is released), those
    // recorded while a drag edits the notes (they go in once it ends: its moves would take them away), the history
    // after the last change of the take (one step of the undo while nothing else changed it) and whether it was told
    // the clip is full; the macros it writes (by index), the knobs a hand holds, the parts of lines written while a
    // drag edits the clip (as the notes); whether its mode was chosen by hand (else the clip's, modeOf)
    const recorder = {
      held: new Map<string, HeldNote>(),
      pending: [] as ClipNote[],
      history: null as ClipHistory | null,
      full: false,
      touches: MACROS.map((): Touch | null => null),
      grabbed: MACROS.map(() => false),
      parts: [] as WrittenPart[],
      modeChosen: false,
    };
    // where the clip came from: a preset opened it (the next preset may take its place while it is unchanged), a
    // clip of a link is loading (a preset meanwhile doesn't open its own)
    const origin = { byPreset: false, linkLoading: false };
    // the clip of a preset is heard from the list of presets (its Play) in place of the clip of the track, which
    // waits aside (null: the track was free, the clip of the preset stays after); whether it plays one pass alone
    // (a sound effect, the presets of a pack one after another) and the tick of the transport its pass ends at (null:
    // not playing yet)
    const $auditioning = new PrimitiveBS<boolean>(false);
    const audition = {
      stash: null as ClipState | null,
      once: false,
      passEnd: null as number | null,
    };
    // the clip heard came to the end of a pass where the output plays (its tail in it): of a loop at each pass; of one
    // played once at the end of its pass, the track stopped there
    const $passes = new Subject<void>();
    // why none can be heard now (null: it can)
    const $auditionBlocked = new PrimitiveBS<AuditionBlock | null>(null);
    // the clip in place as `put` takes it
    const clipState = (): ClipState => ({
      clip: $clip.value,
      id: $id.value,
      hash: $savedHash.value,
      history: $history.value,
      byPreset: origin.byPreset,
      isPrivate: $clipPrivate.value,
    });
    // ticks from beat 0 of the transport (over the loops) the output plays at `ms` of performance.now(), not before
    // the start of the play
    const tickAt = (ms = performance.now()) => beatAt(Math.max(contextTimeAt(ms), player.from)) * CLIP_PPQ;
    // a held note of a recording as a note of the loop up to `end` (ticks of the transport)
    const finish = (note: HeldNote, end: number) => finishNote(note, end, $clip.value.length, player.offset);
    // the position in the loop (ticks) at `tick` of the transport (the loops from the offset of the player)
    const loopAt = (tick: number) => loopTick(tick - player.offset, $clip.value.length);
    // the position of the loop (ticks) the output plays at `ms` of performance.now() (null: not playing, or before
    // its start)
    const positionAt = (ms = performance.now()) => {
      if (!$playing.value || player.waiting) return null;
      const t = contextTimeAt(ms);
      if (t < player.from) return null;
      return loopAt(beatAt(t) * CLIP_PPQ);
    };
    // where REC writes the moves of the macros at `ms` of performance.now(): the tick of the transport the pass the
    // output plays starts at, and the tick of the loop in it (whole, the end of the loop at most)
    const playsAt = (ms = performance.now()) => {
      const tick = tickAt(ms);
      const position = loopAt(tick);
      return { pass: Math.round(tick - position), at: Math.min($clip.value.length, Math.round(position)) };
    };
    // the polyline of the line of macro `k`, its steps `lead` ticks long
    const knotsOf = (k: number, line: AutoLine, lead: number) => {
      const { length } = $clip.value;
      const cached = knotsCache[k];
      if (cached?.line === line && cached.length === length && cached.lead === lead) return cached.knots;
      const knots = lineKnots(line.points, length, lead);
      knotsCache[k] = { line, length, lead, knots };
      return knots;
    };
    // the macros taken over: `taken` of each as it was (told only when one changes)
    const setTaken = (taken: (was: boolean, k: number) => boolean) => {
      const next = $takenOver.value.map(taken);
      if (next.some((value, k) => value !== $takenOver.value[k])) $takenOver.next(next);
    };
    // the end of the last piece sent of the lines that hold their macros (seconds of the context; 0: none)
    const linesUntil = () => player.lines.reduce((end, line) => Math.max(end, line?.until ?? 0), 0);
    // no new tempo before the notes sent nor before the pieces of the lines that still hold their macros (those of a
    // line let go or started again are no more: Stop, a locate, a line changed)
    const holdLines = () => scheduleUntil(scheduled.until, Math.max(scheduled.until, linesUntil()));
    // the lines let go of these macros: their levels of the preset, gliding from the next block (the pieces sent are
    // no more)
    const releaseLines = (indexes: readonly number[]) => {
      const released = indexes.filter((k) => player.lines[k] !== null);
      released.forEach((k) => (player.lines[k] = null));
      releaseMacros(released);
      holdLines();
    };
    // the lines of these macros that hold them start again where the notes were sent up to, with a step to their
    // level there (what was sent of them is no more from there, before the end of the notes sent)
    const restartLines = (indexes: readonly number[] = MACROS.map((_, k) => k)) => {
      const { next } = player;
      if (next === null) return;
      indexes.forEach((k) => {
        if (player.lines[k]) player.lines[k] = { sent: next };
      });
      holdLines();
    };
    // the notes the player holds in the synth released at `at` (none: now)
    const releaseHeld = (at?: number) => {
      player.held.forEach((pitch) =>
        onRelease(midiToNote(pitch), { source: TRACK, ...(at !== undefined && { at }) })
      );
      player.held.clear();
    };
    return {
      $clip,
      $id,
      $savedHash,
      $clipPrivate,
      $dirty,
      $linkMissing,
      $armed,
      $playing,
      $history,
      $rollOpen,
      $shownLine,
      $midiImport,
      $sounding,
      $recording,
      $recordMode,
      $recorded,
      $stops,
      $auditioning,
      $auditionBlocked,
      $passes,
      player,
      gesture,
      recorder,
      origin,
      audition,
      clipState,
      releaseHeld,
      $takenOver,
      tickAt,
      finish,
      loopAt,
      positionAt,
      playsAt,
      knotsOf,
      setTaken,
      linesUntil,
      releaseLines,
      restartLines,
      // the level of the line that holds macro `k` where the output plays (null: none holds it, or not yet playing;
      // every frame for the marks of the knobs: no garbage)
      lineLevelAt: (k: number) => {
        const line = player.lines[k] && playedLine($clip.value.auto, k);
        const position = line ? positionAt() : null;
        return line && position !== null ? lineLevel(line.points, position) : null;
      },
      // the notes the inputs hold while REC records, from where they were pressed to where the output plays at `ms`
      // (the roll draws them growing)
      recordingNotes: (ms = performance.now()): readonly ClipNote[] => {
        if (!recorder.held.size) return NO_NOTES;
        const end = tickAt(ms);
        return [...recorder.held.values()].map((note) => finish(note, end));
      },
      // the parts of the line of macro `k` REC wrote that the clip doesn't have yet (the lane draws them growing):
      // those that wait for the end of a drag, then its touch from where it started to where the output plays at `ms`,
      // its last value held up to there (the transport gone back: up to its last move; a seam crossed since its last
      // move: to the end of the loop, then from its start; a whole pass: all of it), as touchAt puts it into the line
      recordingLine: (k: number, ms = performance.now()): readonly LinePart[] => {
        const touch = recorder.touches[k];
        const waiting = recorder.parts.length ? recorder.parts.filter((part) => part.k === k) : NO_PARTS;
        if (!touch) return waiting;
        const { from, points, value, last } = touch;
        const { length } = $clip.value;
        const { pass, at } = playsAt(ms);
        const since = passesSince(touch.pass, pass, length);
        if (since === 'back' || since === 'same')
          return [...waiting, { from, to: since === 'back' ? last : at, points }];
        const again = since === 'whole' ? length : at;
        return [...waiting, { from, to: length, points }, { from: 0, to: again, points: [[0, value]] }];
      },
    };
  })
    .actions((model) => {
      const {
        $clip,
        $id,
        $savedHash,
        $armed,
        $history,
        $rollOpen,
        $shownLine,
        $midiImport,
        $recording,
        $recordMode,
        $recorded,
        $stops,
        $auditioning,
        $auditionBlocked,
        $playing,
        player,
        gesture,
        recorder,
        origin,
        audition,
        clipState,
        setTaken,
      } = model;
      // (the notes as they play before the clip: its subscribers play them; an edit of the lines keeps them)
      const setClip = (clip: Clip) => {
        const { notes, length } = $clip.value;
        if (clip.notes !== notes || clip.length !== length)
          player.played = playedNotes(clip.notes, clip.length);
        $clip.next(clip);
      };
      const applyBody = (body: ClipBody) => {
        const { auto: _, ...clip } = $clip.value;
        setClip({ ...clip, ...bodyOf(body) });
      };
      // the tempo of a clip opened or imported is the tempo of the synth; shown only while a MIDI Clock leads it
      const takeTempo = (bpm: number) => {
        if ($source.value !== 'midi') setBpm(bpm);
      };
      // the clip is saved (or loaded) under `id` with `hash` (null: not saved); whether a preset opened it, else it is
      // the user's; whether its link opens for its owner alone (not told: as it was under the same id, else public)
      const setSavedAs = (id: string | null, hash: string | null, byPreset = false, isPrivate?: boolean) => {
        origin.byPreset = byPreset;
        if (isPrivate !== undefined) model.$clipPrivate.next(isPrivate && id !== null);
        else if (id !== model.$id.value) model.$clipPrivate.next(false);
        $id.next(id);
        $savedHash.next(hash);
      };
      // a clip in place of the one before with its undo and tempo (nor a recording: the notes held go into no clip,
      // the lines written go into the one before)
      const put = ({ clip, id, hash, byPreset, history, isPrivate }: ClipState) => {
        endTouches(false);
        recorder.held.clear();
        recorder.pending = [];
        recorder.parts = [];
        recorder.history = null;
        setClip(clip);
        setSavedAs(id, hash, byPreset, isPrivate);
        $history.next(history);
        takeTempo(clip.bpm);
      };
      // a clip opened: no undo across it, in the url; REC in its mode by default
      const open = (
        clip: Clip,
        id: string | null,
        hash: string | null,
        byPreset = false,
        isPrivate = false
      ) => {
        recorder.modeChosen = false;
        put({ clip, id, hash, byPreset, history: emptyHistory(), isPrivate });
        // (the url as it is when it has the clip: a start keeps what else it has)
        if (getUrlClipId() !== id) setUrlClipId(id);
      };
      // none (no notes) or the one a preset opened, unchanged: the clip of a preset may take its place
      const isFree = () => {
        const current = $clip.value;
        return !hasContent(current) || (origin.byPreset && !dirtyOf(current, $savedHash.value));
      };
      // a saved clip (of a link, of a preset) opened as the server gave it
      const openSaved = (saved: PresetClip, byPreset = false) => {
        const { clip, id, hash, isPrivate } = savedOf(saved);
        open(clip, id, hash, byPreset, isPrivate);
      };
      const playFrom = (beat: number) => {
        $armed.next(true);
        if ($source.value === 'midi') return;
        locate(beat, audioCtx.currentTime + TRACK_LEAD);
        setPlaying(true);
      };
      const edit = (body: Partial<ClipBody>) => {
        const before = bodyOf($clip.value);
        const next = bodyOf({ ...before, ...body });
        if (isEqual(next, before)) return;
        $history.next(record($history.value, before));
        applyBody(next);
      };
      // a change of a take (a note recorded, the loop run on): one step of the undo a take, while nothing else
      // changed the history since its last change
      const takeStep = (before: ClipBody) => {
        if ($history.value !== recorder.history) $history.next(record($history.value, before));
        recorder.history = $history.value;
      };
      // notes recorded into the loop (over its notes): a change of the take; while a drag edits the notes they wait
      // for its end
      const addRecorded = (notes: readonly ClipNote[]) => {
        if (!notes.length) return;
        if (gesture.before) {
          recorder.pending.push(...notes);
          return;
        }
        const before = bodyOf($clip.value);
        const after = insertNotes(before.notes, notes);
        if (before.notes.length + notes.length > CLIP_NOTES_MAX && !recorder.full) {
          recorder.full = true;
          toast(`The clip is full: ${CLIP_NOTES_MAX} notes`);
        }
        if (after.length === before.notes.length) return;
        takeStep(before);
        applyBody({ ...before, notes: after, length: loopLength(before, after) });
        $recorded.next({ before: before.notes, after });
      };
      // the notes the inputs hold go into the loop up to where the output plays now
      const commitHeld = () => {
        const notes = model.recordingNotes();
        recorder.held.clear();
        addRecorded(notes);
      };
      // the loop run on to `length` by a recording (the player comes to its end): a change of the take; a drag that
      // edits the notes meanwhile keeps it (its moves would take it back)
      const extendLoop = (length: number) => {
        const before = bodyOf($clip.value);
        if (length <= before.length) return;
        if (gesture.before) gesture.before = { ...gesture.before, length };
        else takeStep(before);
        applyBody({ ...before, length });
      };
      // a part of a take of a line: its points thinned within THIN_ERROR (its jumps stay) in place of the line there,
      // the rest of the line as it was (replaceSpan: points at its edges), a line switched off kept off. A change of
      // the take; while a drag edits the clip it waits for its end (as the notes); none past the points of a clip (a
      // toast says so)
      const addWritten = (part: WrittenPart) => {
        if (gesture.before) {
          recorder.parts.push(part);
          return;
        }
        const { k, from, to, points } = part;
        const before = bodyOf($clip.value);
        const id = MACROS[k];
        const inner = thinPoints(tidyPoints(points), THIN_ERROR);
        const next = withLine(
          before,
          id,
          replaceSpan(before.auto?.[id]?.points ?? [], from, to, inner, before.length)
        );
        if (!next || isEqual(bodyOf(next), before)) return;
        takeStep(before);
        applyBody(next);
      };
      // where touch `k` is now (a tick of the loop): the parts of the passes it went through since its last point put
      // into its line (the rest of a pass at its value: a seam crossed, a whole pass held); null: the transport went
      // back (a locate), it is where it was
      const touchAt = (k: number, touch: Touch) => {
        const { length } = $clip.value;
        const { pass, at } = model.playsAt();
        const since = passesSince(touch.pass, pass, length);
        if (since === 'back') return null;
        if (since !== 'same') {
          const { value } = touch;
          addWritten({ k, from: touch.from, to: length, points: [...touch.points, [length, value]] });
          if (since === 'whole')
            addWritten({
              k,
              from: 0,
              to: length,
              points: [
                [0, value],
                [length, value],
              ],
            });
          Object.assign(touch, { pass, from: 0, points: [[0, value]], last: 0 });
        }
        return at;
      };
      // touch `k` over (let go, a pause of a CC, REC off; not `now`: where it was last, the transport stopped or
      // located): its part up to there into the line; the line plays its macro again at the next tick (one a hand
      // took over too), none (or the track stopped) gives it the level of the preset
      const endTouch = (k: number, now = true) => {
        const touch = recorder.touches[k];
        if (!touch) return;
        recorder.touches[k] = null;
        const end = (now ? touchAt(k, touch) : null) ?? touch.last;
        addWritten({ k, from: touch.from, to: end, points: [...touch.points, [end, touch.value]] });
        endWritten(k);
        setTaken((taken, i) => taken && i !== k);
        // (held by its line again: a Stop lets it go)
        if ($playing.value && player.next !== null && playedLine($clip.value.auto, k))
          player.lines[k] = { sent: player.next };
        else releaseMacros([k]);
      };
      const endTouches = (now = true) => MACROS.forEach((_, k) => endTouch(k, now));
      // the touches whose knobs no hand holds over TOUCH_PAUSE after their last moves (a tick of the player)
      const endIdleTouches = () =>
        recorder.touches.forEach((touch, k) => {
          if (touch && !recorder.grabbed[k] && audioCtx.currentTime - touch.moved >= TOUCH_PAUSE) endTouch(k);
        });
      // a move of a hand or a CC REC writes into the line of macro `k` (false: not now, REC off or the track not
      // playing) where the output plays: from its first move the line plays no more (the engine takes the level of the
      // hand) up to the release of the knob, or TOUCH_PAUSE after the last move while none holds it
      const recordMacro = (k: number, level: number) => {
        if (!$recording.value || !$playing.value || player.waiting) return false;
        const value = valueOf(level);
        let touch = recorder.touches[k];
        if (!touch) {
          const { pass, at: from } = model.playsAt();
          touch = { pass, from, points: [], last: from, value, moved: 0 };
          recorder.touches[k] = touch;
          player.lines[k] = null;
          featureUsed('track', 'line_rec');
        }
        const at = touchAt(k, touch) ?? touch.last;
        touch.points.push([at, value]);
        touch.last = at;
        touch.value = value;
        touch.moved = audioCtx.currentTime;
        return true;
      };
      // the knob of macro `k` pressed (true) and let go: a hand writes as long as it holds it
      const grabMacro = (k: number, active: boolean) => {
        recorder.grabbed[k] = active;
        if (!active) endTouch(k);
      };
      // REC off: the notes held and the lines written go into the clip up to now
      const stopRecording = () => {
        commitHeld();
        endTouches();
        if ($recording.value) $recording.next(false);
      };
      // REC: a new take (its notes one step of the undo); from a stop the track plays from beat 0 (a MIDI Clock
      // leads: armed, it records once its Start plays it)
      const startRecording = () => {
        if ($recording.value) return;
        featureUsed('track', 'rec');
        recorder.history = null;
        recorder.full = false;
        $recording.next(true);
        if (!$armed.value) playFrom(0);
      };
      // a move of a drag: its first change records the clip before it in the undo (false: no change yet, `same` as it)
      const recordGesture = (same: (before: ClipBody) => boolean) => {
        if (!gesture.before || gesture.recorded) return true;
        if (same(gesture.before)) return false;
        $history.next(record($history.value, gesture.before));
        gesture.recorded = true;
        return true;
      };
      const endGesture = () => {
        gesture.before = null;
        gesture.history = null;
        gesture.recorded = false;
        addRecorded(recorder.pending.splice(0));
        recorder.parts.splice(0).forEach(addWritten);
      };
      // a clip of its own: not saved, out of the url (a Save makes a new link, the clip saved before keeps its notes)
      const detach = () => {
        setSavedAs(null, null);
        setUrlClipId(null);
      };
      // the clip of a .mid in place of the notes (it can be undone): its tempo, its name (none without one). A new
      // clip, as New makes: a Save would put the file under the link of the clip before
      const applyMidi = ({ clip, truncated, tempo, parts }: MidiImport) => {
        trackEvent('midi_import', { parts: parts.length, notes: countBucket(clip.notes.length) });
        recorder.modeChosen = false;
        edit({ length: clip.length, notes: clip.notes, auto: undefined });
        const rest = omit($clip.value, 'name');
        setClip(clip.name ? { ...rest, name: clip.name } : rest);
        detach();
        if (tempo !== null) takeTempo(tempo);
        if (truncated) toast('The clip is cut to 32 bars and 2048 notes');
      };
      // a .mid read (or false: it isn't one, a toast says why)
      const readMidi = (bytes: ArrayBuffer | Uint8Array, parts?: readonly number[]) => {
        try {
          return parseMidiFile(bytes, { bpm: $bpm.value, parts });
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Not a MIDI file');
          return false;
        }
      };
      // the roll closed: a file waiting for its parts goes, so does a line it was to show
      const setRollOpen = (open: boolean) => {
        if (!open && $midiImport.value) $midiImport.next(null);
        if (!open) $shownLine.next(null);
        $rollOpen.next(open);
      };
      // the roll open on the line of a macro
      const showLine = (id: MacroId) => {
        $shownLine.next(id);
        setRollOpen(true);
      };
      // a step of the undo (undo, redo) from the clip as it is
      const stepHistory = (take: typeof undo) => {
        const step = take($history.value, bodyOf($clip.value));
        if (!step) return;
        $history.next(step.history);
        applyBody(step.body);
      };
      const stopPlaying = () => {
        stopRecording();
        audition.passEnd = null;
        if (!$armed.value) return;
        $armed.next(false);
        if ($source.value !== 'midi') setPlaying(false);
      };
      // the clip of a preset heard no more: the track stops, the clip put aside is back as it was (its notes, link,
      // undo and tempo); a track that was free keeps the clip of the preset
      const endAudition = () => {
        if (!$auditioning.value) return;
        audition.once = false;
        $auditioning.next(false);
        stopPlaying();
        const { stash } = audition;
        audition.stash = null;
        if (stash) put(stash);
      };
      // the clip of a preset heard leaves the browser (it closed, the roll opened): over a track that was free it is
      // the clip of the track now and plays on (its Stop stops it, nothing comes back); a clip of the user put aside
      // comes back as endAudition puts it
      const keepAudition = () => {
        if (!$auditioning.value) return;
        audition.once = false;
        if (audition.stash) endAudition();
        else $auditioning.next(false);
      };
      // a clip of the user the clip of a preset took the place of by hand: its notes one step of the undo back, the
      // clip taken the user's now (a preset opened after it doesn't take its place, nor its undo)
      const underTaken = ({ clip, history }: ClipState) => {
        origin.byPreset = false;
        $history.next(record(history, bodyOf(clip)));
      };
      // the clip of a preset taken into the track by hand for its editor (a click on it in the browser; false: not
      // now, REC records or a clip of a link loads): the one heard plays on as the clip of the track; one not heard
      // opens as a preset opens it, the transport as it was; the clip of the track already stays as it is (its edits)
      const takeClip = (saved: PresetClip) => {
        if ($recording.value || origin.linkLoading) return false;
        // (the clip of another preset heard: the track as it was first)
        if ($auditioning.value && $id.value !== saved.id) endAudition();
        if ($auditioning.value) {
          const { stash } = audition;
          audition.stash = null;
          $auditioning.next(false);
          if (stash) {
            recorder.modeChosen = false;
            underTaken(stash);
            setUrlClipId(saved.id);
          }
        } else if ($id.value !== saved.id) {
          const mine = isFree() ? null : clipState();
          openSaved(saved, !mine);
          if (mine) underTaken(mine);
        }
        return true;
      };
      // REC on, into the clip of the track: the one of a preset heard goes
      const recordTrack = () => {
        endAudition();
        startRecording();
      };
      return {
        // an edit of the notes (one step of the undo); the loop follows them and the lines (loopLength)
        setNotes: (notes: ClipNote[]) => {
          featureUsed('track', 'edit');
          edit({ notes, length: loopLength(bodyOf($clip.value), notes) });
        },
        // the length of the loop (its flag): the notes that start past it go, those through it end there, the lines
        // end there as they were (a point at the end)
        setLength: (length: number) => {
          featureUsed('track', 'edit');
          const { notes, auto } = $clip.value;
          edit({ length, notes: withLength(notes, length), auto: autoWithLength(auto, length) });
        },
        // a drag: its moves are one step of the undo
        startGesture: () => {
          gesture.before = bodyOf($clip.value);
          gesture.history = $history.value;
          gesture.recorded = false;
        },
        moveGesture: (notes: ClipNote[]) => {
          if (!recordGesture((before) => isEqual(notes, before.notes))) return;
          const length = loopLength(gesture.before ?? bodyOf($clip.value), notes);
          // (a move that changes nothing: the pointer within a step of the grid)
          if (length === $clip.value.length && isEqual(notes, $clip.value.notes)) return;
          featureUsed('track', 'edit');
          applyBody({ ...bodyOf($clip.value), length, notes });
        },
        endGesture,
        // an edit of the points of the line of a macro (one step of the undo; none or null: no line, switched off
        // as it was); the loop follows it as it follows the notes
        setLine: (id: MacroId, points: readonly AutoPoint[] | null) => {
          const next = withLine(bodyOf($clip.value), id, points);
          if (!next) return;
          featureUsed('track', 'line');
          edit(next);
        },
        // a move of a drag of the points of the line of a macro (its moves one step of the undo, as moveGesture)
        moveLineGesture: (id: MacroId, points: readonly AutoPoint[] | null) => {
          const current = bodyOf($clip.value);
          const edited = withLine(current, id, points, gesture.before ?? current);
          if (!edited) return;
          const next = bodyOf(edited);
          if (!recordGesture((before) => isEqual(next, before))) return;
          if (isEqual(next, current)) return;
          featureUsed('track', 'line');
          applyBody(next);
        },
        // the line of a macro on or off (kept in the clip, one step of the undo: off it plays nothing, the macro
        // keeps the level of the preset)
        switchLine: (id: MacroId, on: boolean) => {
          const line = $clip.value.auto?.[id];
          if (!line || !line.off === on) return;
          const body = bodyOf($clip.value);
          const next = withLine(body, id, line.points, body, !on);
          if (!next) return;
          featureUsed('track', 'line_switch');
          edit(next);
        },
        // a drag given up (Escape): the clip and the undo as they were before it
        cancelGesture: () => {
          const { before, history, recorded } = gesture;
          if (before && history && recorded) {
            $history.next(history);
            applyBody(before);
          }
          endGesture();
        },
        undo: () => stepHistory(undo),
        redo: () => stepHistory(redo),
        // (the notes as they play don't change)
        setName: (name: string) => {
          const rest = omit($clip.value, 'name');
          $clip.next(name.trim() ? { ...rest, name } : rest);
        },
        // a new empty clip of the default length, no lines (it can be undone; not saved, out of the url)
        newClip: () => {
          featureUsed('track', 'edit');
          recorder.modeChosen = false;
          edit({ notes: [], length: CLIP_LENGTH_DEFAULT, auto: undefined });
          setClip(omit($clip.value, 'name'));
          detach();
        },
        // a Standard MIDI File in place of the notes (it can be undone): its tempo, its name; false when it isn't one.
        // A file of several parts (channels of tracks) waits in $midiImport for those to import to be chosen
        importMidi: (bytes: ArrayBuffer | Uint8Array) => {
          const read = readMidi(bytes);
          if (!read) return false;
          if (read.parts.length > 1) $midiImport.next({ bytes, parts: read.parts });
          else applyMidi(read);
          return true;
        },
        // the parts of the file waiting chosen (indexes into its parts): their notes imported
        importParts: (parts: readonly number[]) => {
          const pending = $midiImport.value;
          if (!pending) return;
          $midiImport.next(null);
          const read = readMidi(pending.bytes, parts);
          if (read) applyMidi(read);
        },
        cancelImport: () => $midiImport.next(null),
        // saved (or updated) under `id` with the notes of `clip` (those sent: an edit while it went is not saved),
        // in the url; the clip of the user now (a preset doesn't take its place)
        setSaved: (id: string, clip: Clip, isPrivate?: boolean) => {
          setSavedAs(id, clipHash(clip), false, isPrivate);
          setUrlClipId(id);
        },
        // clips the server has no more (an account deleted with them, one not found): the clip of the track among
        // them, or the one aside while the clip of a preset is heard, is the user's, not saved (a Save makes a new
        // link), out of the url
        clipsGone: (ids: readonly string[]) => {
          const gone = (id: string | null) => id !== null && ids.includes(id);
          const { stash } = audition;
          if (stash && gone(stash.id))
            audition.stash = { ...stash, id: null, hash: null, byPreset: false, isPrivate: false };
          if (gone($id.value)) setSavedAs(null, null);
          if (gone(getUrlClipId())) setUrlClipId(null);
        },
        // clips that followed a preset of the account made private or public (a save, Mine, Edit info): the clip of the
        // track among them, or the one aside while the clip of a preset is heard, opens as the server has it now; one
        // left private while its preset opens with a public clip of the same notes (`to`) is that one (the same hash)
        clipsFollowed: (clips: readonly FollowedClip[]) => {
          const followed = (id: string | null) => clips.find((clip) => clip.id === id);
          const { stash } = audition;
          const aside = stash && followed(stash.id);
          if (stash && aside)
            audition.stash = aside.to
              ? { ...stash, id: aside.to, isPrivate: false }
              : { ...stash, isPrivate: aside.private };
          const current = followed($id.value);
          if (current?.to) setSavedAs(current.to, $savedHash.value, origin.byPreset, false);
          else if (current) model.$clipPrivate.next(current.private);
          const linked = followed(getUrlClipId());
          if (linked?.to) setUrlClipId(linked.to);
        },
        // the clip of a link: loaded, its tempo taken. One not there for this browser (404: deleted, or private) out of
        // the url, told (`$linkMissing`). `ifFree` (the link opened again at a sign-in): only over a track
        // that isn't the user's, as the clip of a preset, both as it is asked and as it is answered (notes
        // written meanwhile stay)
        loadById: async (id: string, { ifFree = false }: { ifFree?: boolean } = {}) => {
          const mayOpen = () => !ifFree || (!$recording.value && !$auditioning.value && isFree());
          if (!mayOpen()) return;
          origin.linkLoading = true;
          try {
            const { clip, private: isPrivate } = await loadClip(id);
            if (!mayOpen()) return;
            openSaved({ id, clip, ...(isPrivate && { private: true }) });
            if (model.$linkMissing.value === id) model.$linkMissing.next(null);
          } catch (error) {
            if (error instanceof ApiRequestError && error.status === 404) {
              if (getUrlClipId() === id) setUrlClipId(null);
              model.$linkMissing.next(id);
            } else toast.error('Clip from the link was not found');
          } finally {
            origin.linkLoading = false;
          }
        },
        // the state of the tab after a reload
        restore: ({ clip, id, hash, byPreset, private: isPrivate }: TabState) =>
          open(normalizeClip(clip), id, hash, byPreset, isPrivate),
        // the clip a preset opens with (as it is applied), its tempo taken; only in place of a clip that isn't the
        // user's: none (no notes) or the one a preset opened, unchanged. Not over a clip of a link still loading (the
        // link wins), nor while REC records, nor while a clip is heard (the track is its own until endAudition: a
        // preset opened late would take the url and the undo of the clip aside); the clip open already stays as it is
        // (its edits too)
        openPresetClip: (saved: PresetClip) => {
          if ($id.value === saved.id || origin.linkLoading || $recording.value || $auditioning.value) return;
          if (isFree()) openSaved(saved, true);
        },
        // the clip of a preset heard from the list of presets (its Play; false: not now, $auditionBlocked or a clip
        // of a link loading), stopped, in place of the clip of the track while it is heard: a free track opens it as a preset
        // does (it stays, in the url), a clip of the user waits aside, not in the url nor in the tab, until
        // endAudition. Another one heard after it takes its place: opened as well over a track that was free, the
        // clip aside stays
        auditionClip: (saved: PresetClip) => {
          if ($auditionBlocked.value !== null || origin.linkLoading) return false;
          stopPlaying();
          const free = $auditioning.value ? audition.stash === null : isFree();
          if (free) openSaved(saved, true);
          else {
            if (!$auditioning.value) audition.stash = clipState();
            put({ ...savedOf(saved), byPreset: true, history: emptyHistory() });
          }
          $auditioning.next(true);
          return true;
        },
        // the clip heard plays from its start, in a loop or one pass alone (`once`: the track stops at its end)
        playAudition: (once = false) => {
          if (!$auditioning.value || $armed.value) return;
          audition.once = once;
          playFrom(0);
        },
        // the clip heard from now on one pass alone (`once`: the track stops at the end of the pass it plays) or in a
        // loop (PLAY ALL of a pack turned on or off as it plays)
        setAuditionOnce: (once: boolean) => {
          if ($auditioning.value) audition.once = once;
        },
        // the track stops for the clip of a preset to come (heard once its sound plays)
        holdAudition: stopPlaying,
        endAudition,
        keepAudition,
        takeClip,
        // Play: from beat 0 TRACK_LEAD from now (the free LFOs of HOST with it); a MIDI Clock leads: armed, its Start
        // and Stop play it
        play: () => {
          featureUsed('track', 'play');
          if (!$armed.value) playFrom(0);
        },
        // Play from a beat of the loop (a bar of the ruler); while it plays the track goes there, what it holds goes;
        // a MIDI Clock leads: armed only (the clock places the transport)
        playFrom: (beat: number) => {
          featureUsed('track', 'play');
          playFrom(beat);
        },
        // (the clip of a preset heard stops for good: the clip of the track is back)
        stop: () => {
          if ($auditioning.value) endAudition();
          else stopPlaying();
          $stops.next();
        },
        record: recordTrack,
        // REC off: the notes held go into the loop up to now; the track plays on
        stopRecording,
        toggleRecording: () => ($recording.value ? stopRecording() : recordTrack()),
        // Extend or Overdub by hand (while REC records too: from the next tick), until another clip is opened, a .mid
        // imported or New
        setRecordMode: (mode: RecordMode) => {
          recorder.modeChosen = true;
          $recordMode.next(mode);
        },
        recordMacro,
        grabMacro,
        endTouches,
        endIdleTouches,
        // the line of a macro a hand took over plays it again (at the next tick, with a step to its level)
        resumeLine: (id: MacroId) => {
          const index = MACROS.indexOf(id);
          setTaken((taken, k) => taken && k !== index);
        },
        addRecorded,
        commitHeld,
        extendLoop,
        setRollOpen,
        toggleRoll: () => setRollOpen(!$rollOpen.value),
        showLine,
        // the roll took the line it was to show
        takeShownLine: () => $shownLine.next(null),
        // Automate in clip (the menu of a knob): the roll open on the line of the one macro on the knob, else of the
        // first free macro, routed to the knob (half its range, uni: at its level of 0 the knob stays where it is) and
        // named by it (`name`). The route and the name are of the preset (it is changed), the line it draws of the
        // clip: an undo of the clip leaves them. False when it can't be (automatePlan: why)
        automateKnob: (target: string, name: string) => {
          const plan = automatePlan(
            {
              routes: $routes.value,
              levels: $macros.value,
              auto: $clip.value.auto,
            },
            target
          );
          if ('blocked' in plan) return false;
          featureUsed('track', 'automate');
          if (plan.add) {
            addRoute(plan.macro, target, DEFAULT_AMOUNT, false);
            setMacroName(plan.macro, macroNameOf(name), false);
          }
          showLine(plan.macro);
          return true;
        },
      };
    })
    .subscriptions((model, actions) => {
      const { restore, loadById, play, stop, addRecorded, commitHeld, extendLoop, endAudition } = actions;
      const { endTouches, endIdleTouches, recordMacro, grabMacro, holdAudition } = actions;
      const {
        $clip,
        $id,
        $savedHash,
        $clipPrivate,
        $dirty,
        $armed,
        $playing,
        $rollOpen,
        $sounding,
        $recording,
        $recordMode,
        $auditioning,
        $auditionBlocked,
        $passes,
        $takenOver,
        player,
        recorder,
        audition,
        clipState,
        releaseHeld,
        knotsOf,
        setTaken,
        linesUntil,
        releaseLines,
        restartLines,
      } = model;
      const send = (event: TrackEvent) => {
        const at = timeAt(event.tick / CLIP_PPQ);
        keysOf(event, player.held).forEach(({ on, pitch, velocity }) => {
          if (on) onPress(midiToNote(pitch), velocity, { source: TRACK, at });
          else onRelease(midiToNote(pitch), { source: TRACK, at });
        });
      };
      const showSounding = (pitches: number[]) => {
        if (!isEqual(pitches, $sounding.value)) $sounding.next(pitches);
      };
      // the player starts at `tick` of the transport: the loops count from the start of its pass
      const startAt = (tick: number) => {
        player.next = tick;
        player.offset = tick - loopTick(tick, $clip.value.length);
        return tick;
      };
      // REC runs the loop on (Extend): as the notes would be sent past its end, it takes the bars up to the one they
      // would be sent to (the flag moves on; at most the longest loop, then it goes round), from the start of the pass
      // it is in (the loops count from there: the position doesn't move)
      const runOn = (next: number, horizon: number) => {
        const { length } = $clip.value;
        if (!$recording.value || $recordMode.value === 'overdub' || length >= CLIP_LENGTH_MAX) return;
        const start = passStart(next, player.offset, length);
        if (horizon - start < length) return;
        player.offset = start;
        extendLoop(Math.min(CLIP_LENGTH_MAX, (Math.floor((horizon - start) / CLIP_BAR) + 1) * CLIP_BAR));
      };
      // a tick whose time has passed (on the newest segment, as the notes are sent)
      const passed = (at: number) => timeAt(at / CLIP_PPQ) <= audioCtx.currentTime;
      // the pieces of the lines that start in [next, horizon) (ticks of the transport), in one message: a line that
      // takes its macro (Play, a locate, a line turned on or changed, a hand let go) starts with a step to its level
      // there; a macro a hand took over has none, nor one REC writes. Of the pieces that ended before now (the page
      // stood) only the last of a line, its level at once. The pieces of a tick and time of all the lines in one entry
      // of the engine; no new tempo starts before the end of the last one sent (its times stay)
      const playLines = (next: number, horizon: number, until: number) => {
        const { length } = $clip.value;
        const now = audioCtx.currentTime;
        const moves = movesOf(
          playedLines($clip.value.auto).flatMap((line, k) => {
            if (!line || $takenOver.value[k] || recorder.touches[k]) return [];
            const { sent, lead: was, until: sentUntil = 0 } = player.lines[k] ?? { sent: next };
            const lead = stepTicks($tempo.value);
            const knots = knotsOf(k, line, lead);
            let pieces: AutoPiece[];
            if (was === undefined) pieces = startPieces(knots, length, sent, horizon, player.offset, lead);
            else if (was !== lead) pieces = resumePieces(knots, length, sent, horizon, player.offset);
            else pieces = loopPieces(knots, length, sent, horizon, player.offset);
            const timed = timedPieces(pieces, k, (tick) => timeAt(tick / CLIP_PPQ));
            let ended = 0;
            timed.forEach((piece, i) => {
              if (piece.until <= now) ended = i;
            });
            const sentPieces = timed.slice(ended);
            player.lines[k] = {
              sent: horizon,
              lead,
              until: sentPieces.reduce((end, piece) => Math.max(end, piece.until), sentUntil),
            };
            return sentPieces;
          })
        );
        automate(moves);
        const lines = linesUntil();
        if (lines > until) scheduleUntil(until, lines);
      };
      // every tick: the notes up to TRACK_LEAD from now, at the times of their beats on the transport now (a new
      // tempo plays from the next notes on, from the time they are sent up to); after the page stood (a long task) those that ended meanwhile don't
      // play, one that still sounds plays from now. The fx follow a note whose time has come, the keys light those
      // the output plays
      // the clip heard: its pass counted from where it started; played once, nothing sent past the end of its pass (what
      // it holds released there) and the track stops once the output is there; a pass the output came to the end of
      // told ($passes). The end of the sending (ticks of the transport) up to `horizon`
      const passUntil = (horizon: number) => {
        if (!$auditioning.value) return horizon;
        audition.passEnd ??= player.offset + $clip.value.length;
        return audition.once ? Math.min(horizon, audition.passEnd) : horizon;
      };
      const countPass = () => {
        const end = audition.passEnd;
        if (!$auditioning.value || end === null || !passed(end)) return false;
        if (audition.once) holdAudition();
        else audition.passEnd = end + $clip.value.length;
        $passes.next();
        return audition.once;
      };
      const tick = () => {
        if (!$playing.value || player.waiting) return;
        const until = audioCtx.currentTime + TRACK_LEAD;
        // (a new tempo starts there at the soonest: the notes and the pieces sent keep their times; a locate after
        // the notes: the lines start again there)
        scheduleUntil(until, Math.max(until, linesUntil()));
        const end = beatAt(until) * CLIP_PPQ;
        const next = player.next ?? startAt(end);
        const horizon = passUntil(end);
        if (horizon > next) {
          runOn(next, horizon);
          const events = loopEvents(player.played, $clip.value.length, next, horizon, player.offset);
          withoutEnded(events, passed).forEach(send);
          playLines(next, horizon, until);
          player.next = horizon;
          if (audition.once && horizon === audition.passEnd) releaseHeld(timeAt(horizon / CLIP_PPQ));
        }
        if (countPass()) return;
        followFx();
        endIdleTouches();
        const position = model.positionAt();
        showSounding(position === null ? [] : soundingAt(player.played, position));
      };
      const clock = createClock(tick);
      // the clip changed while it plays: a note it holds that no longer sounds where the player is goes at the time
      // the notes were sent up to (its note off would never come)
      const reconcile = () => {
        if (!$playing.value || player.next === null || player.held.size === 0) return;
        const sounding = new Set(soundingAt(player.played, model.loopAt(player.next)));
        const at = timeAt(player.next / CLIP_PPQ);
        player.held.forEach((pitch) => {
          if (sounding.has(pitch)) return;
          onRelease(midiToNote(pitch), { source: TRACK, at });
          player.held.delete(pitch);
        });
      };
      // the tab keeps a clip with notes or lines, or an id (of the user while the clip of a preset is heard)
      const saveTabState = () => {
        const { clip, id, hash, byPreset, isPrivate } = audition.stash ?? clipState();
        const kept = hasContent(clip) || id !== null;
        const state: TabState = {
          clip,
          id,
          hash,
          ...(byPreset && { byPreset: true }),
          ...(isPrivate && { private: true }),
        };
        writeStored('sessionStorage', TAB_STATE_KEY, kept ? state : null);
      };
      // the lines tell the model of the modulation which macros they hold (one REC writes too) and their levels where
      // the output plays; REC takes the moves of the hands and the CCs into them, else a move takes its macro from the
      // line that holds it until Stop (or resumeLine: the level of now takes the pieces sent away)
      setAutomation({
        holds: (k) => player.lines[k] !== null || recorder.touches[k] !== null,
        level: model.lineLevelAt,
        record: (k, level) => {
          if (recordMacro(k, level)) return true;
          if (player.lines[k] !== null) {
            player.lines[k] = null;
            setTaken((taken, i) => taken || i === k);
          }
          return false;
        },
        touch: grabMacro,
      });
      return [
        // the clip of the link, or of the tab after a reload (unless it was given a link to another clip)
        defer(async () => {
          const urlId = getUrlClipId();
          const saved = readStored('sessionStorage', TAB_STATE_KEY, null, isTabState);
          if (saved && saved.id === urlId) restore(saved);
          else if (urlId) await loadById(urlId);
        }).subscribe(),
        // the tempo of the synth is the tempo of the clip (saved with it)
        $bpm.pipe(skip(1)).subscribe((bpm) => {
          if ($clip.value.bpm !== bpm) $clip.next({ ...$clip.value, bpm });
        }),
        $clip.pipe(skip(1)).subscribe(reconcile),
        // the macros its lines play (their knobs mark the levels they play, a frame loop while they do)
        combineLatest([$playing, $clip]).subscribe(([playing, clip]) =>
          setLinesPlaying(playedLines(clip.auto).map((line) => playing && !!line))
        ),
        // the lines changed while they play: one gone (or off) lets its macro go, one changed (or the loop) starts again
        // where the notes were sent up to (the pieces sent of it are no more from there), a new one takes its macro at
        // the next tick. A macro taken over without its line is no more
        $clip.pipe(pairwise()).subscribe(([before, clip]) => {
          if (before.auto === clip.auto && before.length === clip.length) return;
          const was = playedLines(before.auto);
          const lines = playedLines(clip.auto);
          releaseLines(MACROS.flatMap((_, k) => (lines[k] ? [] : [k])));
          restartLines(
            MACROS.flatMap((_, k) =>
              lines[k] && (lines[k] !== was[k] || before.length !== clip.length) ? [k] : []
            )
          );
          setTaken((taken, k) => taken && !!lines[k]);
        }),
        // a node of the engine made again (a retry) starts with the levels of the preset: the lines start again
        engine.$status
          .pipe(
            pairwise(),
            filter(([before, status]) => status === 'ready' && before !== 'ready')
          )
          .subscribe(() => restartLines()),
        merge($clip, $savedHash)
          .pipe(debounceTime(100))
          .subscribe(() => $dirty.next(dirtyOf($clip.value, $savedHash.value))),
        merge($clip, $id, $savedHash, $clipPrivate).pipe(skip(1), debounceTime(200)).subscribe(saveTabState),
        // a reload within the debounce
        fromEvent(window, 'pagehide').subscribe(saveTabState),
        $clipsGone.subscribe((ids) => {
          actions.clipsGone(ids);
          saveTabState();
        }),
        // it plays while Play is on and the transport plays
        combineLatest([$armed, $transportPlaying])
          .pipe(
            map(([armed, playing]) => [armed, playing] as const),
            startWith([false, false] as const),
            pairwise()
          )
          .subscribe(([[wasArmed, wasPlaying], [armed, playing]]) => {
            const on = armed && playing;
            if (on === $playing.value) return;
            if (on) {
              // a MIDI Start or Continue: from where the next clock locates the transport; Play while it runs: from
              // where it is
              player.waiting = $source.value === 'midi' && wasArmed && !wasPlaying;
              $playing.next(true);
              clock.start();
              tick();
              return;
            }
            $playing.next(false);
            // (the notes a recording holds go into the loop up to now: Stop, a MIDI Stop, the clock lost; the lines it
            // writes up to their last moves)
            commitHeld();
            endTouches(false);
            clock.stop();
            releaseHeld();
            // (the macros back to the levels of the preset, those taken over by a hand too)
            releaseLines(MACROS.map((_, k) => k));
            setTaken(() => false);
            player.next = null;
            player.waiting = false;
            player.offset = 0;
            showSounding([]);
          }),
        // the transport located (Play, a MIDI Start, a Song Position): the track plays from there, what it holds goes
        // (the notes a recording holds go into the loop up to now)
        $changes.subscribe(({ segment, locate: located }) => {
          if (!located || !$armed.value) return;
          // a Song Position while the clock stands (the transport goes on): its Continue plays from there, at the
          // locate of its next clock
          if ($source.value === 'midi' && !$transportPlaying.value) return;
          commitHeld();
          endTouches(false);
          releaseHeld(segment.time);
          startAt(segment.beat * CLIP_PPQ);
          player.from = segment.time;
          player.waiting = false;
          // (the lines from there, with a step to their levels: the pieces sent of before are no more from there)
          restartLines();
        }),
        // Space plays and stops the clip wherever the focus is (the roll too) but on a control that takes the key (a
        // text field, a select, a dialog). Nothing to play (stopped, no notes nor lines, the roll closed): the page keeps it. A
        // press, not its auto-repeat
        $windowKeyDown
          .pipe(
            filter((e) => e.key === ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && !focusTakesKeys(e)),
            filter(() => $armed.value || $rollOpen.value || hasContent($clip.value)),
            tap((e) => e.preventDefault()),
            filter((e) => !e.repeat)
          )
          .subscribe(() => ($armed.value ? stop() : play())),
        // the mode of REC by default as the clip has it, not chosen by hand: Overdub over notes or lines (a take keeps
        // the mode it started in)
        combineLatest([$clip, $recording]).subscribe(([clip, recording]) => {
          if (!recorder.modeChosen && !recording) $recordMode.next(modeOf(clip));
        }),
        combineLatest([$recording, $source])
          .pipe(
            map(([recording, source]): AuditionBlock | null =>
              recording ? 'rec' : source === 'midi' ? 'midi' : null
            ),
            distinctUntilChanged()
          )
          .subscribe($auditionBlocked),
        // the MIDI Clock is gone (or switched off) while Play is on and it stands: Play goes off
        $source.pipe(distinctUntilChanged(), skip(1)).subscribe((source) => {
          if (source === 'internal' && $armed.value && !$transportPlaying.value) stop();
          // (a MIDI Clock leads: the clip of a preset is heard no more)
          if (source === 'midi') endAudition();
        }),
        // REC: a note of an input pressed while the track plays is held from where the output plays (where it was
        // heard), it goes into the loop as it is released
        $onPress.subscribe(({ note, velocity, source }) => {
          if (!RECORDED.has(source) || !$recording.value || !$playing.value || player.waiting) return;
          recorder.held.set(sourceKey(source, note), {
            tick: model.tickAt(),
            pitch: noteToMidi(note),
            velocity,
          });
        }),
        $onRelease.subscribe(({ note, source }) => {
          if (!recorder.held.size) return;
          const key = sourceKey(source, note);
          const held = recorder.held.get(key);
          if (!held) return;
          recorder.held.delete(key);
          addRecorded([model.finish(held, model.tickAt())]);
        }),
        new Subscription(() => clock.destroy()),
        new Subscription(() => setAutomation(null)),
      ];
    })
    .destroy(({ releaseHeld }) => releaseHeld());

export const {
  ModelProvider: TrackProvider,
  useModel: useTrack,
  Context: TrackContext,
} = rxModelReact('track', track);

export type TrackModule = ReturnType<typeof useTrack>;
