import type React from 'react';
import { number } from '@chisper/math';
import { ScaleMode, valueScale } from '../common/utils';

// what a knob is to a value typed into it
export interface TypedKnob {
  min: number;
  max: number;
  // the values of a knob of steps
  step?: number[];
  mode: ScaleMode;
  // the knob rounds to 1 / precision
  precision: number;
  formatValue?: (value: number) => React.ReactNode;
}

// a knob of at most this many values on its grid is read whole, a longer one at SAMPLES places of its travel and
// searched between them (ITERATIONS halvings: under 1e-14 of its travel)
const GRID_MAX = 4096;
const SAMPLES = 257;
const ITERATIONS = 48;

// the text of a value as the knob shows it (a node that is not a text: the value itself)
export const shownText = (formatValue: TypedKnob['formatValue'], value: number) => {
  const shown = formatValue?.(value) ?? value;
  return typeof shown === 'string' || typeof shown === 'number' ? `${shown}` : `${value}`;
};

// a text compared as typed: no case, no spaces, a decimal comma and a minus sign as the keys type them
const normalize = (text: string) =>
  text.toLowerCase().replace(/\s+/g, '').replaceAll('−', '-').replaceAll(',', '.');

// a sign, a side (L 12ms), a × (×1.25), a number or ∞, the rest
const NUMBER = /^([+-]?)([lr]?)[×x]?(\d+(?:\.\d*)?|\.\d+|∞|inf(?:inity)?)(.*)$/;
// 1/4, 1/8t: a division of the tempo, no number
const DIVISION = /^\/\d+[a-z]*$/;

interface Reading {
  // in the base unit of its kind (Hz, s; a pan from left, negative, to right)
  value: number;
  unit: string;
}

const scaleOf = (unit: string) => {
  if (unit.startsWith('k')) return 1000;
  return unit.startsWith('ms') ? 0.001 : 1;
};
const sideOf = (unit: string) => {
  if (unit === 'l') return -1;
  return unit === 'r' ? 1 : 0;
};
// a unit of a time
const TIME = /^m?s$/;
// the centre of a pan, as a unit
const CENTRE = 'c';

// the number a text says, in the base unit of its kind: 1.2kHz 1200, 850ms 0.85, 30 L -30, L 12ms -0.012, C 0 (the
// centre: of a knob, the number between those either side of it), -∞dB -∞, ×1.25 1.25, 4.0:1 4; of several
// ('-32.4 / -28.8 / -34.1dB') the first, the unit at the end; none of a division (1/4) or a word
export const readNumber = (text: string): Reading | null => {
  const typed = normalize(text);
  // the centre of a pan
  if (typed === CENTRE) return { value: 0, unit: CENTRE };
  const match = NUMBER.exec(typed);
  if (!match) return null;
  const [, sign, lead, digits, rest] = match;
  if (DIVISION.test(rest)) return null;
  const unit = rest.startsWith('/') ? (/[a-z%°]*$/.exec(rest)?.[0] ?? '') : rest;
  const magnitude = /^\d|^\./.test(digits) ? Number(digits) : Infinity;
  const side = lead ? sideOf(lead) : sideOf(unit);
  const signum = side !== 0 ? side : sign === '-' ? -1 : 1;
  return { value: signum * magnitude * scaleOf(unit), unit };
};

// the number typed in the base unit of its kind, a bare one always alike whatever the knob shows now: of a knob of a
// time in ms (1 is 1 ms, 1000 is 1 s), else as it is (a frequency in Hz, a pan right of the centre, left with a
// minus); C the centre of the knob (null: it shows none)
const typedNumber = (text: string, time: boolean, centre: number | null) => {
  const typed = readNumber(text);
  if (!typed) return null;
  if (typed.unit === CENTRE) return centre;
  return typed.unit === '' && time ? typed.value * 0.001 : typed.value;
};

// the number of the centre (C) of a knob: the one between the numbers it shows either side of it (0 of a pan of 50 L
// to 50 R, 50 of one of 0 to 100%); null where it shows none, or no number on a side of it
const centreOf = (readings: readonly (Reading | null)[]) => {
  const units = readings.map((reading) => reading?.unit);
  const [first, last] = [units.indexOf(CENTRE), units.lastIndexOf(CENTRE)];
  if (first < 0) return null;
  const numberAt = (i: number) => {
    const reading = readings[i];
    return reading && reading.unit !== CENTRE ? reading.value : null;
  };
  let before: number | null = null;
  for (let i = first - 1; i >= 0 && before === null; i--) before = numberAt(i);
  let after: number | null = null;
  for (let i = last + 1; i < readings.length && after === null; i++) after = numberAt(i);
  return before === null || after === null ? null : (before + after) / 2;
};

// whether the numbers (nulls left out) go one way: 1 up, -1 down, 0 either both ways or nowhere
const directionOf = (numbers: readonly (number | null)[]) => {
  const known = numbers.filter((one): one is number => one !== null);
  let up = false;
  let down = false;
  known.forEach((one, i) => {
    if (i === 0) return;
    if (one > known[i - 1]) up = true;
    if (one < known[i - 1]) down = true;
  });
  if (up === down) return 0;
  return up ? 1 : -1;
};

// the place of a match among the values: an end of the knob if it is one of them (Off, Open), else the middle of
// them (a text a run of values shows)
const middleOf = (indexes: number[], count: number) => {
  if (indexes.includes(0)) return 0;
  if (indexes.includes(count - 1)) return count - 1;
  return indexes[Math.floor((indexes.length - 1) / 2)];
};

// the roundest number in lo..hi: a multiple of the largest power of ten there, down to the step of the grid (1 /
// precision), of those the nearest to the middle. Of the 999.5..1050 Hz that show 1.0kHz 1000, of the 0.346..0.355
// that show 35% 0.35 (their middles 1025 and 0.351); null where none is
const roundestWithin = (lo: number, hi: number, precision: number) => {
  const middle = (lo + hi) / 2;
  const reach = Math.max(Math.abs(lo), Math.abs(hi));
  if (reach === 0) return 0;
  if (!Number.isFinite(reach)) return null;
  const finest = Math.floor(1e-9 - Math.log10(precision));
  for (let exponent = Math.ceil(Math.log10(reach)); exponent >= finest; exponent--) {
    // (k / 100, not k * 0.01: 0.35, not 0.35000000000000003)
    const of = (k: number) => (exponent < 0 ? k / 10 ** -exponent : k * 10 ** exponent);
    const k = Math.round(exponent < 0 ? middle * 10 ** -exponent : middle / 10 ** exponent);
    const inside = [k, k - 1, k + 1].map(of).filter((at) => at >= lo && at <= hi);
    if (inside.length > 0)
      return inside.reduce((best, at) => (Math.abs(at - middle) < Math.abs(best - middle) ? at : best));
  }
  return null;
};

// the values of the grid of a knob in their order (null: too many)
const gridOf = ({ min, max, step, precision }: TypedKnob) => {
  if (step) return step;
  const first = Math.ceil(min * precision);
  const last = Math.floor(max * precision);
  if (last - first + 1 > GRID_MAX) return null;
  const values = Array.from({ length: last - first + 1 }, (_, i) => (first + i) / precision);
  if (values[0] !== min) values.unshift(min);
  if (values[values.length - 1] !== max) values.push(max);
  return values;
};

// The value of a knob a text typed into it says, in what the knob shows (35%, 440Hz, 2k, -6dB, 500ms, 30 L, 1/4; a
// bare number of a time in ms, of a frequency in Hz), on its grid within min..max; null where it says none. A number
// is found where the numbers the knob shows reach it (one way along its travel: the laws of its knob as they are),
// among the values that show it the roundest; between two numbers it shows, the value as far between the roundest of
// each as the number typed is between them (2001 of 2.0kHz and 2.1kHz 2001 Hz, on the grid; of a knob of steps the
// nearest step); past the numbers it shows, the end of the knob there (Open), and past its finite ones next to an
// infinite one (-∞dB at its bottom) the value that shows that. A text it shows otherwise (a division, Off) is the
// value that shows it
export const typedValue = (text: string, knob: TypedKnob): number | null => {
  const { min, max, mode, precision, formatValue } = knob;
  const typed = normalize(text);
  if (typed === '') return null;
  const say = (at: number) => shownText(formatValue, at);
  const grid = gridOf(knob);
  const scale = valueScale(mode).domain([min, max]).range([0, 1]);
  // the value at a share of the travel, its ends exact (the inverse of a log scale at 1 is a hair under max)
  const valueAt = (share: number) => {
    if (share <= 0) return min;
    return share >= 1 ? max : scale.invert(share);
  };
  const snap = (at: number) => number.thresholds(Math.round(at * precision) / precision, min, max);
  // the values read: the whole grid, or SAMPLES along the travel (on the grid, its ends min and max as they are)
  const values =
    grid ??
    Array.from({ length: SAMPLES }, (_, i) => {
      const at = valueAt(i / (SAMPLES - 1));
      return i === 0 || i === SAMPLES - 1 ? at : snap(at);
    });
  const readings = values.map((at) => readNumber(say(at)));
  // (C: the centre of this knob)
  const centre = centreOf(readings);
  const numberOf = (reading: Reading | null) => {
    if (reading === null) return null;
    return reading.unit === CENTRE ? centre : reading.value;
  };
  const read = (at: number) => numberOf(readNumber(say(at)));
  const numbers = readings.map(numberOf);
  const direction = directionOf(numbers);

  if (direction !== 0) {
    // the number of a value as it goes up along the travel (null: none)
    const at = (i: number) => {
      const one = numbers[i];
      return one === null ? null : one * direction;
    };
    const end = values.length - 1;
    const known = numbers.flatMap((one) => (one === null ? [] : [one * direction]));
    // the numbers it shows at its ends: of a knob read at SAMPLES places, where an end shows a word (Open at the top
    // of a Tone) the number next to it, between the last place read that shows one and that end
    const edgeNumber = (shown: number, word: number) => {
      const readAt = (share: number) => read(snap(valueAt(share)));
      let [from, to] = [shown, word];
      for (let i = 0; i < ITERATIONS; i++) {
        const middle = (from + to) / 2;
        if (readAt(middle) === null) to = middle;
        else from = middle;
      }
      return (readAt(from) as number) * direction;
    };
    const sampledEdge = (word: number) => {
      let shown = word;
      while (at(shown) === null) shown += word === 0 ? 1 : -1;
      return edgeNumber(shown / end, word / end);
    };
    const low = grid || at(0) !== null ? Math.min(...known) : sampledEdge(0);
    const high = grid || at(end) !== null ? Math.max(...known) : sampledEdge(end);
    // (a knob of a time by any of its texts: one that shows Off at 0 too)
    const time = readings.some((reading) => reading !== null && TIME.test(reading.unit));
    const target = typedNumber(text, time, centre);
    if (target !== null) {
      const goal = target * direction;
      // past the numbers it shows: the end there (the number an end shows is found as any other: the roundest
      // value that shows it, 22 of the 21.53..22.5 Hz that show 22Hz, not the end)
      if (goal > high) return values[end];
      if (goal < low) return values[0];
      // the roundest value of a run lo..hi of values that show one number (none: its middle)
      const runValue = (lo: number, hi: number) => roundestWithin(lo, hi, precision) ?? (lo + hi) / 2;
      // a number no value shows, between the numbers below and above it of the runs at those values: as far between
      // the values as it is between the numbers, on the grid (2001 of 2000 and 2100 Hz 2001 Hz, 35.5 of 35% and 36%
      // 0.355)
      const between = (below: number, belowAt: number, above: number, aboveAt: number) =>
        snap(belowAt + ((goal - below) / (above - below)) * (aboveAt - belowAt));
      if (grid) {
        if (knob.step) {
          // the steps nearest to it (that show it, or the two that show the numbers around it); of those that show
          // it in other units (1 bar, 1 bar T, 1 bar D) the one of the unit typed, else of a unit the typed one varies
          // (1 bar of 1 bar T on a knob of no triplets, as TRIP switched off takes it), else the plainest (1 of 1 bar,
          // not 1 bar D); of those the middle
          const errors = numbers.map((one) => (one === null ? Infinity : Math.abs(one * direction - goal)));
          const best = Math.min(...errors);
          const typedUnit = readNumber(text)?.unit ?? '';
          const unitOf = (i: number) => readings[i]?.unit ?? '';
          const rankOf = (i: number) => {
            const unit = unitOf(i);
            if (unit === typedUnit) return 0;
            return typedUnit.startsWith(unit) ? 1 : 2;
          };
          const nearest = errors.flatMap((error, i) => (error === best ? [i] : []));
          const rank = Math.min(...nearest.map(rankOf));
          const ranked = nearest.filter((i) => rankOf(i) === rank);
          const plainest = Math.min(...ranked.map((i) => unitOf(i).length));
          const chosen = ranked.filter((i) => unitOf(i).length === plainest);
          return grid[chosen[Math.round((chosen.length - 1) / 2)]];
        }
        const signed = numbers.map((_, i) => at(i));
        const runAt = (one: number) => runValue(grid[signed.indexOf(one)], grid[signed.lastIndexOf(one)]);
        if (signed.includes(goal)) return snap(runAt(goal));
        const below = Math.max(...known.filter((one) => one < goal));
        const above = Math.min(...known.filter((one) => one > goal));
        // next to a number it shows as infinite (-∞dB at its bottom): the value that shows it (between them: NaN)
        if (!Number.isFinite(below)) return snap(runAt(below));
        if (!Number.isFinite(above)) return snap(runAt(above));
        return between(below, runAt(below), above, runAt(above));
      }
      // between the places where the numbers reach it and pass it (a run that shows it: its roundest value), on the
      // grid
      const along = (share: number) => {
        const one = read(valueAt(share));
        if (one === null) return share > 0.5 ? Infinity : -Infinity;
        return one * direction;
      };
      // the last share where the numbers haven't reached it and the first where they have (0 of both where its
      // start has)
      const firstWhere = (reached: (one: number) => boolean) => {
        if (reached(along(0))) return [0, 0] as const;
        let [from, to] = [0, 1];
        for (let i = 0; i < ITERATIONS; i++) {
          const middle = (from + to) / 2;
          if (reached(along(middle))) to = middle;
          else from = middle;
        }
        return [from, to] as const;
      };
      const [, reach] = firstWhere((one) => one >= goal);
      const [last, past] = firstWhere((one) => one > goal);
      const [below, above] = [along(last), along(past)];
      if (along(reach) !== goal && Number.isFinite(below) && Number.isFinite(above)) {
        // none shows it: between the runs of the numbers around it
        const belowFrom = firstWhere((one) => one >= below)[1];
        const aboveTo = firstWhere((one) => one > above)[1];
        const belowAt = runValue(valueAt(belowFrom), valueAt(last));
        const aboveAt = runValue(valueAt(past), valueAt(aboveTo));
        return between(below, belowAt, above, aboveAt);
      }
      const from = valueAt(reach);
      const to = valueAt(past);
      const errorOf = (at: number) => Math.abs((read(at) ?? Infinity) * direction - goal);
      // (the middle in value: of 1.15..1.25 kHz 1200 Hz, not the middle of their octaves)
      const found = (from + to) / 2;
      const nearest = [-1, 0, 1]
        .map((offset) => snap(Math.round(found * precision + offset) / precision))
        .map((at) => ({ at, error: errorOf(at) }))
        .reduce((best, one) =>
          one.error < best.error ||
          (one.error === best.error && Math.abs(one.at - found) < Math.abs(best.at - found))
            ? one
            : best
        );
      const round = roundestWithin(from, to, precision);
      const roundAt = round === null ? null : snap(round);
      return roundAt !== null && errorOf(roundAt) <= nearest.error ? roundAt : nearest.at;
    }
  }

  const matches = values.flatMap((at, i) => (normalize(say(at)) === typed ? [i] : []));
  return matches.length > 0 ? values[middleOf(matches, values.length)] : null;
};
