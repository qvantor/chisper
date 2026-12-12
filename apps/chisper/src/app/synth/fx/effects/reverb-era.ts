import { number } from '@chisper/math';

export interface ReverbEra {
  id: string;
  label: string;
  // tube drive of the input stage, 0: clean
  drive: number;
  // lowpass of the input (Hz) like the converters of the old units, null: the full band
  bandwidth: number | null;
  // peaking boost (dB) at 300 Hz, Q 0.7 (the input stage of the core, dsp/reverb)
  body: number;
}

// the era param is an index into this list;
// the 80s units were clean but band-limited, the 70s ones darker with a touch of tube.
// The drive is set for synth levels (chord peaks 1..3): more turns chords into intermodulation whistles
export const REVERB_ERAS: ReverbEra[] = [
  { id: 'now', label: 'Now', drive: 0, bandwidth: null, body: 0 },
  { id: '80s', label: '80s', drive: 0, bandwidth: 10000, body: 1 },
  { id: '70s', label: '70s', drive: 0.15, bandwidth: 6500, body: 2 },
];

export const eraIndex = (value: number) => number.thresholds(Math.round(value), 0, REVERB_ERAS.length - 1);
