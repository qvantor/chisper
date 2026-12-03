import { BehaviorSubject, combineLatest, filter, map, skip, Subject, throttleTime } from 'rxjs';
import { PrimitiveBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import { divisionSeconds, TEMPO_DEFAULT, TEMPO_MAX, TEMPO_MIN, tempoOf } from '@chisper/preset-schema';
import { readStored, writeStored } from '../../../common/services';
import { featureUsed } from '../../../common/services/analytics';
import { LFO_LEAD, LFO_STATE_INTERVAL } from '../lfo/lfo-curve';
import {
  beatAt,
  firstSegment,
  nextSegment,
  segmentAt,
  TempoSegment,
  timeAt,
  withSegment,
} from '../transport/tempo-map';
import type { SoundCoreModule } from './synth-core';

interface Deps {
  synthCore: SoundCoreModule;
  // the tempo of its field, not kept (a render of the track: a copy of the transport at the tempo of the page); none:
  // the one the browser keeps, kept as it changes
  bpm?: number;
}

// internal: the tempo of the field; midi: a MIDI Clock leads the tempo and the position
export type TempoSource = 'internal' | 'midi';

// a new segment of the tempo map: a new tempo from its time on (the beat goes on), or the transport moved to a
// beat (locate: a MIDI Start or Song Position; a track of notes would Play from one)
export interface TempoChange {
  segment: TempoSegment;
  locate: boolean;
}

// the tempo of the field is kept by the browser (localStorage), not by a preset: a preset switch keeps it; where
// the storage keeps nothing it is 120 until the page reloads
const TEMPO_KEY = 'tempo';
const isTempo = (value: unknown): value is number =>
  typeof value === 'number' && value >= TEMPO_MIN && value <= TEMPO_MAX;
const readTempo = () => tempoOf(readStored('localStorage', TEMPO_KEY, TEMPO_DEFAULT, isTempo));

const newest = (segments: TempoSegment[]) => segments[segments.length - 1];

interface Segments {
  $tempo: PrimitiveBS<number>;
  $segments: BehaviorSubject<TempoSegment[]>;
  $changes: Subject<TempoChange>;
}
const applySegment = ({ $tempo, $segments, $changes }: Segments, segment: TempoSegment, locate: boolean) => {
  $segments.next(withSegment($segments.value, segment));
  if ($tempo.value !== segment.bpm) $tempo.next(segment.bpm);
  $changes.next({ segment, locate });
};

// the tempo and the transport: the beats on the clock of the context (tempo-map.ts), beat 0 at its time 0. A new
// tempo is a segment from now + LFO_LEAD on (not before the notes the track has sent: soonest) at the beat the
// transport is at there (the grid goes on), at most every LFO_STATE_INTERVAL (a drag of the field: each segment is a
// state of the LFOs in BPM to five threads). The LFOs, the envelopes, the delay and the voices read it; the MIDI
// controller leads it by a MIDI Clock
export const transport = ({ synthCore: [{ clock }], bpm }: Deps) =>
  rxModel(() => {
    // the tempo of the field (kept, unless given)
    const $bpm = new PrimitiveBS<number>(bpm === undefined ? readTempo() : tempoOf(bpm));
    const $source = new PrimitiveBS<TempoSource>('internal');
    // the tempo in effect: of the newest segment (the field's, or of the MIDI Clock, not kept)
    const $tempo = new PrimitiveBS<number>($bpm.value);
    // a MIDI Start up to its Stop (a track of notes would Play)
    const $playing = new PrimitiveBS<boolean>(false);
    const $segments = new BehaviorSubject<TempoSegment[]>([firstSegment($bpm.value)]);
    const $changes = new Subject<TempoChange>();
    // the time of the context the track has sent its notes up to, and the pieces of its lines (their ends: past the
    // notes), at the times of their beats on the segments as they are (0: none)
    const scheduled = { until: 0, lines: 0 };
    return {
      $bpm,
      $source,
      $tempo,
      $playing,
      $segments,
      $changes,
      scheduled,
      // the time a segment can start at: its states reach the audio threads before it, and the notes the track has
      // sent stay at their times (one before them would move their beats: a note off of a faster tempo would come
      // before the note on sent at the tempo before); so do the pieces of its lines for a new tempo. Not for a locate
      // (`located`): the lines start again there with a step, the pieces sent are no more from it (one after them
      // came up to a piece after its time, its beat past the one asked for: the note on it left out)
      soonest: (located = false) =>
        Math.max(clock.currentTime + LFO_LEAD, scheduled.until, located ? 0 : scheduled.lines),
      // the beat the transport is at at `t` (seconds of the context)
      beatAt: (t: number) => beatAt($segments.value, t),
      // the tempo at `t`
      tempoAt: (t: number) => segmentAt($segments.value, t).bpm,
      // the time it comes to `beat` at, at the tempo of now
      timeAt: (beat: number) => timeAt($segments.value, beat),
      // seconds of a division (TEMPO_DIVISIONS) at the tempo in effect
      secondsOf: (division: number) => divisionSeconds(division, $tempo.value),
      // the time of the context the output plays at `ms` of performance.now() (an event, a MIDI Clock)
      contextTimeAt: (ms: number) => clock.contextTimeAt(ms),
    };
  })
    .actions((model) => {
      const { $bpm, $source, $tempo, $playing, scheduled, soonest } = model;
      const apply = (segment: TempoSegment, locate: boolean) => applySegment(model, segment, locate);
      return {
        // the tempo of the field (on its grid of 0.01, within 20..300)
        setBpm: (bpm: number) => {
          const next = tempoOf(bpm);
          if (next !== $bpm.value) $bpm.next(next);
        },
        // the transport at `beat` at `at` (at `bpm`, by default the tempo in effect); at the soonest (now +
        // LFO_LEAD, after the notes of the track sent), on the line of the beats from there
        locate: (beat: number, at: number, bpm = $tempo.value) => {
          const time = Math.max(at, soonest(true));
          apply({ time, beat: beat + ((time - at) * bpm) / 60, bpm }, true);
        },
        // a segment of a MIDI Clock: its tempo from `time` on, at `beat` there (no step of the beat when it is on
        // the line before); at the soonest, on its line
        follow: ({ time, beat, bpm }: TempoSegment) => {
          const at = Math.max(time, soonest());
          apply({ time: at, beat: beat + ((at - time) * bpm) / 60, bpm }, false);
        },
        setSource: (source: TempoSource) => {
          if (source === $source.value) return;
          // (a MIDI Clock of a device took the tempo over: the user's set up)
          if (source === 'midi') featureUsed('midi_clock');
          $source.next(source);
        },
        setPlaying: (playing: boolean) => {
          if (playing !== $playing.value) $playing.next(playing);
        },
        // the track has sent its notes up to `time` (seconds of the context), the pieces of its lines up to `lines`:
        // no segment starts before the notes, no new tempo before the pieces
        scheduleUntil: (time: number, lines = time) => {
          scheduled.until = time;
          scheduled.lines = lines;
        },
      };
    })
    .subscriptions((model) => [
      ...(bpm === undefined
        ? [model.$bpm.pipe(skip(1)).subscribe((next) => writeStored('localStorage', TEMPO_KEY, next))]
        : []),
      // the tempo of the field, while no MIDI Clock leads it
      combineLatest([model.$bpm, model.$source])
        .pipe(
          filter(([, source]) => source === 'internal'),
          map(([bpm]) => bpm),
          // (the first emission is the tempo of the first segment: it would hold back the first change). Not a
          // filter of the tempo in effect before the throttle: a last value equal to it would leave the one
          // between them waiting, applied after it
          skip(1),
          throttleTime(LFO_STATE_INTERVAL * 1000, clock.scheduler, { leading: true, trailing: true })
        )
        // (a value equal to the tempo in effect, the last one of a drag back to it, changes nothing)
        .subscribe((bpm) => {
          const segments = model.$segments.value;
          if (newest(segments).bpm === bpm) return;
          applySegment(model, nextSegment(segments, model.soonest(), bpm), false);
        }),
    ]);

export const {
  ModelProvider: TransportProvider,
  useModel: useTransport,
  Context: TransportContext,
} = rxModelReact('transport', transport);

export type TransportModule = ReturnType<typeof useTransport>;
