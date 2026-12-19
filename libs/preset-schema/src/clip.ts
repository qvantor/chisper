import { z } from 'zod';
import { TEMPO_MAX, TEMPO_MIN, tempoOf } from './tempo';
import { sha256Hex } from './hash';
import { isProfane } from './profanity';
import {
  editTokenSchema,
  ENVELOPE_CURVE_MAX,
  envelopeCurve,
  type MacroId,
  MACROS,
  normalizeName,
  turnstileTokenSchema,
} from './schema';

// a clip of the track: notes in a loop at its tempo, and the lines of the macros it moves (auto), kept apart from the
// presets (a link `?clip=`). Times are whole ticks, CLIP_PPQ a quarter note (a beat), never rounded as the numbers of
// a preset are

// ticks a quarter note (a beat)
export const CLIP_PPQ = 960;
// a bar of 4/4
export const CLIP_BAR = 4 * CLIP_PPQ;
// the length of the loop: a beat (CLIP_PPQ) .. 32 bars
export const CLIP_LENGTH_MAX = 32 * CLIP_BAR;
// the length of a new clip: 4 bars
export const CLIP_LENGTH_DEFAULT = 4 * CLIP_BAR;
export const CLIP_NOTES_MAX = 2048;
export const CLIP_NAME_MAX_LENGTH = 40;
// C0: no note under it (MIDI 12; C-1 is 0)
export const CLIP_PITCH_MIN = 12;
export const CLIP_PITCH_MAX = 127;
export const CLIP_VELOCITY_MIN = 1;
export const CLIP_VELOCITY_MAX = 127;
// the points of the lines of a clip, all of them
export const CLIP_POINTS_MAX = 2048;
// the level of a point: 0..CLIP_AUTO_MAX, a step of 0.1 % (a 14-bit pair of CCs takes it whole)
export const CLIP_AUTO_MAX = 1000;

// a note: its start and duration (ticks), its pitch (MIDI 12..127: C0 up, 60 = C4 of MIDI) and velocity (1..127)
export type ClipNote = [start: number, duration: number, pitch: number, velocity: number];

const tick = z.number().int().min(0);

// the shape of the segment from a point to the next one: none, a line; a number, the k of curveShape (as the points
// of an LFO: ±ENVELOPE_CURVE_MAX on a grid of 0.01, 0 never written); 'hold', its level up to the next point, a step
// there
export type AutoShape = number | 'hold';
// a point of a line: its tick (0..the length of the loop, both: a point at the end takes a ramp to the seam), its
// level (0..CLIP_AUTO_MAX) and the shape of the segment after it. Two points on a tick: a jump (the first one ends
// the segment before, the last one starts the next)
export type AutoPoint = [tick: number, value: number, shape?: AutoShape];
// a line of a macro: its points by tick, off: true switched off (it plays nothing, kept as it is)
export interface AutoLine {
  points: AutoPoint[];
  off?: true;
}
// the lines of a clip by the id of what they move (the macros; the bend later)
export type ClipAuto = Partial<Record<MacroId, AutoLine>>;

const autoShapeSchema = z.union([
  z.number().min(-ENVELOPE_CURVE_MAX).max(ENVELOPE_CURVE_MAX),
  z.literal('hold'),
]);
const autoPointSchema = z.tuple([
  tick.max(CLIP_LENGTH_MAX),
  z.number().int().min(0).max(CLIP_AUTO_MAX),
  autoShapeSchema.optional(),
]);
const autoLineSchema = z.object({ points: z.array(autoPointSchema), off: z.boolean().optional() });
// the points of the lines in all
export const autoPointCount = (auto: Partial<Record<MacroId, { points: readonly unknown[] }>> | undefined) =>
  MACROS.reduce((count, id) => count + (auto?.[id]?.points.length ?? 0), 0);
// the lines: an unknown key (a target of a newer clip) left out; CLIP_POINTS_MAX points in all
export const clipAutoSchema = z
  .object(
    Object.fromEntries(MACROS.map((id) => [id, autoLineSchema.optional()])) as Record<
      MacroId,
      z.ZodOptional<typeof autoLineSchema>
    >
  )
  .refine((auto) => autoPointCount(auto) <= CLIP_POINTS_MAX, {
    message: `At most ${CLIP_POINTS_MAX} points`,
  });

export const clipNoteSchema = z.tuple([
  tick.max(CLIP_LENGTH_MAX - 1),
  z.number().int().min(1).max(CLIP_LENGTH_MAX),
  z.number().int().min(CLIP_PITCH_MIN).max(CLIP_PITCH_MAX),
  z.number().int().min(CLIP_VELOCITY_MIN).max(CLIP_VELOCITY_MAX),
]);

// trimmed, whitespace collapsed, at most CLIP_NAME_MAX_LENGTH; empty: none. Any words: the track holds the name as it
// was typed, one the filter refuses only can't be saved (savedClipSchema)
export const clipNameSchema = z.string().transform(normalizeName).pipe(z.string().max(CLIP_NAME_MAX_LENGTH));

export const CLIP_NAME_REFUSED = 'Please choose another name';

// the error of a clip the server has no more (its link, its edit, a preset saved with it): the client saves its own
// anew
export const CLIP_NOT_FOUND = 'Clip not found';

// a name a clip can be saved under (none: yes): not one the profanity filter refuses
export const clipNameAllowed = (name?: string) => !name || !isProfane(normalizeName(name));

export const clipSchema = z.object({
  // the tempo of the clip (it sets the tempo of the synth), on the grid of the tempo field
  bpm: z.number().min(TEMPO_MIN).max(TEMPO_MAX).transform(tempoOf),
  length: z.number().int().min(CLIP_PPQ).max(CLIP_LENGTH_MAX),
  notes: z.array(clipNoteSchema).max(CLIP_NOTES_MAX),
  auto: clipAutoSchema.optional(),
  name: clipNameSchema.optional(),
});

export interface Clip {
  bpm: number;
  length: number;
  notes: ClipNote[];
  auto?: ClipAuto;
  name?: string;
}

// the order of the notes: by start, pitch, duration (then velocity: equal notes of other velocities stay apart)
export const compareNotes = (a: ClipNote, b: ClipNote) =>
  a[0] - b[0] || a[2] - b[2] || a[1] - b[1] || a[3] - b[3];

// the same note: start, duration, pitch and velocity
export const sameNote = (a: ClipNote, b: ClipNote) =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

// a point of a segment of this shape after it (none of k 0: a line)
export const autoPoint = (tick: number, value: number, shape?: AutoShape): AutoPoint =>
  shape === undefined || shape === 0 ? [tick, value] : [tick, value, shape];

// a point as normalizeClip writes it: a curve on its grid, none of k 0
const normalPoint = ([tick, value, shape]: readonly [number, number, AutoShape?]): AutoPoint =>
  autoPoint(tick, value, typeof shape === 'number' ? envelopeCurve(shape) : shape);

// the points of a line within the loop (up to its end, which they may be at), by tick in the order they were given
// (a stable sort), of the points on a tick only the first and the last one
const normalPoints = (points: readonly (readonly [number, number, AutoShape?])[], length: number) => {
  const sorted = points.filter(([tick]) => tick <= length).sort((a, b) => a[0] - b[0]);
  return sorted
    .filter(
      (point, i) =>
        i === 0 || i === sorted.length - 1 || point[0] !== sorted[i - 1][0] || point[0] !== sorted[i + 1][0]
    )
    .map(normalPoint);
};

// the lines in the order of MACROS, a line without points none, off only when it is; no line: none
export const normalizeAuto = (
  auto: Partial<
    Record<MacroId, { points: readonly (readonly [number, number, AutoShape?])[]; off?: boolean }>
  >,
  length: number
): ClipAuto | undefined => {
  const lines = MACROS.flatMap((id): [MacroId, AutoLine][] => {
    const line = auto[id];
    const points = line ? normalPoints(line.points, length) : [];
    return points.length ? [[id, { points, ...(line?.off && { off: true as const }) }]] : [];
  });
  return lines.length ? (Object.fromEntries(lines) as ClipAuto) : undefined;
};

// validates (throws ZodError), sorts the notes (compareNotes), drops exact duplicates and those that start at the
// end of the loop or after it, the lines as normalizeAuto gives them; an empty name is none. The keys in a fixed
// order: bpm, length, notes, auto, name
export const normalizeClip = (data: unknown): Clip => {
  const { bpm, length, notes, auto, name } = clipSchema.parse(data);
  const sorted = notes
    .filter(([start]) => start < length)
    .map((note) => [...note] as ClipNote)
    .sort(compareNotes)
    .filter((note, index, all) => index === 0 || !sameNote(note, all[index - 1]));
  const lines = auto && normalizeAuto(auto, length);
  return { bpm, length, notes: sorted, ...(lines && { auto: lines }), ...(name && { name }) };
};

// sha256 of a clip normalizeClip gave, without its name: the same notes and lines at the same tempo under another
// name are the same clip (a clip without lines hashes as before they were)
export const normalizedClipHash = ({ bpm, length, notes, auto }: Omit<Clip, 'name'>) =>
  sha256Hex(JSON.stringify({ bpm, length, notes, ...(auto && { auto }) }));

// the clip has something to play: notes, or points of a line
export const hasContent = ({ notes, auto }: Pick<Clip, 'notes' | 'auto'>) =>
  notes.length > 0 || autoPointCount(auto) > 0;

// the hash of any clip (validated and normalized first)
export const clipHash = (data: unknown) => normalizedClipHash(normalizeClip(data));

// an empty clip of CLIP_LENGTH_DEFAULT at `bpm`
export const emptyClip = (bpm: number): Clip => ({
  bpm: tempoOf(bpm),
  length: CLIP_LENGTH_DEFAULT,
  notes: [],
});

// API

// a clip as it is saved: under a name it can be saved under (the issue on its name: the server tells it)
const savedClipSchema = clipSchema.refine(({ name }) => clipNameAllowed(name), {
  message: CLIP_NAME_REFUSED,
  path: ['name'],
});

export const saveClipRequestSchema = z.object({
  clip: savedClipSchema,
  turnstileToken: turnstileTokenSchema,
  // its link opens for its owner alone (a save signed in; missing: for everyone)
  private: z.boolean().optional(),
});
export type SaveClipRequest = z.input<typeof saveClipRequestSchema>;

export const updateClipRequestSchema = z.object({
  clip: savedClipSchema,
  // the secret of the browser it was saved from; missing: the owner of the session edits it
  editToken: editTokenSchema.optional(),
});
export type UpdateClipRequest = z.input<typeof updateClipRequestSchema>;

export interface ClipResponse {
  id: string;
  clip: Clip;
  createdAt: string;
  // its link opens for its owner alone (the answer of its owner; missing: for everyone)
  private?: boolean;
}

export interface SaveClipResponse {
  id: string;
  // the same notes were saved before: their clip, no token
  existed: boolean;
  // the secret for editing the clip later, only when it was created
  editToken?: string;
  // its link opens for its owner alone (missing: for everyone; a private save of notes a public preset or a pack plays
  // leaves them public)
  private?: boolean;
}

export interface UpdateClipResponse {
  id: string;
}
