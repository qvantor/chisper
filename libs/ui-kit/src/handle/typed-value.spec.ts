import React from 'react';
import { formatTime, TIME_PRECISION } from '../adsr-envelope';
import { formatCutoff, formatEqGain } from '../filter/services/knobs';
import { readNumber, TypedKnob, typedValue } from './typed-value';

// the texts of knobs of the app
const percent = (value: number) => `${Math.round(value * 100)}%`;
const formatHz = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}kHz` : `${Math.round(value)}Hz`;
const formatMs = (value: number) => `${Math.round(value * 1000)}ms`;
const formatSeconds = (value: number) => (value < 1 ? formatMs(value) : `${value.toFixed(1)}s`);
const formatDb = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}dB`;
const formatPan = (pan: number) => {
  const side = Math.round(Math.abs(pan) * 50);
  return side === 0 ? 'C' : `${side} ${pan < 0 ? 'L' : 'R'}`;
};
// the Stereo offset of the delay (s): its side before the ms
const formatOffset = (value: number) => {
  const ms = Math.round(value * 1000);
  if (ms === 0) return '0ms';
  return `${ms < 0 ? 'L' : 'R'} ${Math.abs(ms)}ms`;
};
// the Pan of the FX Filter (0..100): % of its travel, C in the middle
const formatFxPan = (value: number) => (Math.round(value) === 50 ? 'C' : `${Math.round(value)}%`);

const knob = (patch: Partial<TypedKnob>): TypedKnob => ({
  min: 0,
  max: 1,
  mode: 'linear',
  precision: 1000,
  ...patch,
});

describe('readNumber', () => {
  it.each([
    ['1.2kHz', 1200],
    ['440Hz', 440],
    ['850ms', 0.85],
    ['1.5s', 1.5],
    ['30 L', -30],
    ['30 R', 30],
    ['L 12ms', -0.012],
    ['R 12ms', 0.012],
    ['r20', 20],
    ['C', 0],
    ['-∞dB', -Infinity],
    ['-∞', -Infinity],
    ['×1.25', 1.25],
    ['4.0:1', 4],
    ['−6,5 dB', -6.5],
    ['+12 st', 12],
    ['-32.4 / -28.8 / -34.1dB', -32.4],
  ])('%s is %s in the base unit of its kind', (text, value) => {
    expect(readNumber(text)?.value).toBe(value);
  });

  it.each(['1/4', '1/8T', 'Open', 'Off', '', 'abc'])('%s says no number', (text) => {
    expect(readNumber(text)).toBeNull();
  });
});

describe('typedValue', () => {
  it('a knob in % (0..1): the roundest value that shows it; past its ends, an end', () => {
    const percentKnob = knob({ formatValue: percent });
    expect(typedValue('35', percentKnob)).toBe(0.35);
    expect(typedValue('35%', percentKnob)).toBe(0.35);
    expect(typedValue(' 35 % ', percentKnob)).toBe(0.35);
    // between two that it shows: as typed (on the grid)
    expect(typedValue('35.5', percentKnob)).toBe(0.355);
    expect(typedValue('100', percentKnob)).toBe(1);
    expect(typedValue('150', percentKnob)).toBe(1);
    expect(typedValue('-5', percentKnob)).toBe(0);
  });

  it('a frequency on a log knob: Hz or kHz, a bare number always in Hz', () => {
    const cutoff = knob({ min: 20, max: 20000, mode: 'log', precision: 1, formatValue: formatHz });
    expect(typedValue('440', cutoff)).toBe(440);
    expect(typedValue('800', cutoff)).toBe(800);
    expect(typedValue('2k', cutoff)).toBe(2000);
    expect(typedValue('2kHz', cutoff)).toBe(2000);
    expect(typedValue('1.2 kHz', cutoff)).toBe(1200);
    expect(typedValue('25k', cutoff)).toBe(20000);
    // (3 Hz: under the knob)
    expect(typedValue('3', cutoff)).toBe(20);
  });

  it('a number between two it shows, which the knob holds: that number', () => {
    // (read at places of its travel)
    const fxCutoff = knob({ min: 8.176, max: 22050, mode: 'log', precision: 1, formatValue: formatHz });
    expect(typedValue('2001', fxCutoff)).toBe(2001);
    expect(typedValue('1234', fxCutoff)).toBe(1234);
    expect(typedValue('2.05k', fxCutoff)).toBe(2050);
    const cutoff = knob({ min: 10, max: 22050, mode: 'log', precision: 1, formatValue: formatCutoff });
    expect(typedValue('2001', cutoff)).toBe(2001);
    expect(typedValue('12340', cutoff)).toBe(12340);
    const attack = knob({ min: 0, max: 20, mode: 'pow', precision: TIME_PRECISION, formatValue: formatTime });
    expect(typedValue('1.234s', attack)).toBe(1.234);
    expect(typedValue('12.34s', attack)).toBe(12.34);
    // (1200 ms of a knob that shows 1.2s: 1.2000000000000002 s, between its numbers)
    const decay = knob({ min: 0, max: 10, formatValue: formatSeconds });
    expect(typedValue('1200ms', decay)).toBe(1.2);
    expect(typedValue('1.05s', decay)).toBe(1.05);
    // (read whole)
    const res = knob({ min: 0, max: 100, precision: 10, formatValue: (value) => `${Math.round(value)}%` });
    expect(typedValue('35.5', res)).toBe(35.5);
    expect(typedValue('35', res)).toBe(35);
  });

  it('a time: s or ms, a bare number always in ms', () => {
    const decay = knob({ min: 0, max: 10, formatValue: formatSeconds });
    expect(typedValue('1', decay)).toBe(0.001);
    expect(typedValue('2', decay)).toBe(0.002);
    expect(typedValue('500', decay)).toBe(0.5);
    expect(typedValue('1000', decay)).toBe(1);
    expect(typedValue('250ms', decay)).toBe(0.25);
    expect(typedValue('2s', decay)).toBe(2);
    // a time of an envelope: the same, whatever was typed before (1000 then 2: 1 s, then 2 ms)
    const attack = knob({ min: 0, max: 20, mode: 'pow', precision: TIME_PRECISION, formatValue: formatTime });
    expect(typedValue('1000', attack)).toBe(1);
    expect(typedValue('2', attack)).toBe(0.002);
    expect(typedValue('1', attack)).toBe(0.001);
    expect(typedValue('1.5s', attack)).toBe(1.5);
    // a knob of a time whose 0 is a word
    const delay = knob({
      min: 0,
      max: 10,
      formatValue: (value) => (value === 0 ? 'Off' : formatSeconds(value)),
    });
    expect(typedValue('500', delay)).toBe(0.5);
    expect(typedValue('off', delay)).toBe(0);
  });

  it('a knob of a law (a level in dB of its position): where the dB it shows reach the number', () => {
    const formatValue = (value: number) =>
      value <= 0 ? '-∞dB' : formatDb(20 * Math.log10(4 * value * value));
    const level = knob({ formatValue });
    const typed = typedValue('-6', level) ?? NaN;
    expect(formatValue(typed)).toBe('-6.0dB');
    expect(typed).toBeCloseTo(0.354, 2);
    expect(typedValue('-∞', level)).toBe(0);
    expect(typedValue('+12.0dB', level)).toBe(1);
    // (under the -108 dB of its lowest step: the -∞ of its 0)
    expect(typedValue('-120', level)).toBe(0);
    expect(typedValue('-200dB', level)).toBe(0);
  });

  it('a number past the last finite one it shows next to an infinite one (-∞ at its bottom): the value of that', () => {
    // (the Master: -∞ at its -40 dB)
    const master = knob({
      min: -40,
      max: 12,
      precision: 10,
      formatValue: (db) => (db <= -40 ? '-∞' : formatDb(db)),
    });
    expect(typedValue('-45', master)).toBe(-40);
    expect(typedValue('-40', master)).toBe(-40);
    expect(typedValue('-39.95', master)).toBe(-40);
    expect(typedValue('-39.9', master)).toBe(-39.9);
    expect(typedValue('-6', master)).toBe(-6);
    expect(typedValue('-∞', master)).toBe(-40);
    expect(typedValue('+20', master)).toBe(12);
    // the Gain of an EQ type: -∞dB at 0
    const eqGain = knob({ min: 0, max: 100, precision: 10, formatValue: formatEqGain });
    expect(typedValue('-120', eqGain)).toBe(0);
    expect(formatEqGain(typedValue('0', eqGain) ?? NaN)).toBe('0.0dB');
    // an infinity at the top (∞:1)
    const ratio = knob({
      min: 1,
      max: 20,
      precision: 10,
      formatValue: (value) => (value >= 20 ? '∞:1' : `${value.toFixed(1)}:1`),
    });
    expect(typedValue('25', ratio)).toBe(20);
    expect(typedValue('19.95', ratio)).toBe(20);
    expect(typedValue('4', ratio)).toBe(4);
  });

  it('a knob whose number goes down as it goes up', () => {
    const bands = knob({
      formatValue: (value) => `${(-value * 60).toFixed(1)} / ${(-value * 50).toFixed(1)}dB`,
    });
    expect(typedValue('-30', bands)).toBe(0.5);
  });

  it('a pan: L and R, C; a number right of the centre, left with a minus', () => {
    const pan = knob({ min: -1, max: 1, precision: 100, formatValue: formatPan });
    expect(typedValue('30 L', pan)).toBe(-0.6);
    expect(typedValue('30l', pan)).toBe(-0.6);
    expect(typedValue('30 R', pan)).toBe(0.6);
    expect(typedValue('-30', pan)).toBe(-0.6);
    expect(typedValue('30', pan)).toBe(0.6);
    expect(typedValue('+20', pan)).toBe(0.4);
    expect(typedValue('c', pan)).toBe(0);
  });

  it('a side before the number (the offset of the delay): L, R, a bare number in ms', () => {
    const offset = knob({ min: -0.05, max: 0.05, formatValue: formatOffset });
    expect(typedValue('20', offset)).toBe(0.02);
    expect(typedValue('20ms', offset)).toBe(0.02);
    expect(typedValue('r20', offset)).toBe(0.02);
    expect(typedValue('R 20ms', offset)).toBe(0.02);
    expect(typedValue('-20', offset)).toBe(-0.02);
    expect(typedValue('L 20', offset)).toBe(-0.02);
    expect(typedValue('0', offset)).toBe(0);
  });

  it('C in the middle of a knob of 0..100: its centre, the numbers either side of it as they are', () => {
    const fxPan = knob({ min: 0, max: 100, precision: 10, formatValue: formatFxPan });
    expect(typedValue('30', fxPan)).toBe(30);
    expect(typedValue('30%', fxPan)).toBe(30);
    expect(typedValue('75', fxPan)).toBe(75);
    expect(typedValue('30.5', fxPan)).toBe(30.5);
    expect(typedValue('c', fxPan)).toBe(50);
    expect(typedValue('50', fxPan)).toBe(50);
    // a knob that shows no C
    expect(typedValue('c', knob({ formatValue: percent }))).toBeNull();
  });

  it('the divisions of a tempo by their names; one that none shows: none', () => {
    const names = ['Off', '1 bar', '1/2', '1/4', '1 bar T', '1/2T', '1/4T'];
    const division = knob({ min: 0, max: 6, precision: 1, formatValue: (value) => names[value] });
    expect(typedValue('1/4', division)).toBe(3);
    expect(typedValue('1/4t', division)).toBe(6);
    expect(typedValue('1 bar', division)).toBe(1);
    expect(typedValue('1bar t', division)).toBe(4);
    expect(typedValue('off', division)).toBe(0);
    expect(typedValue('1/3', division)).toBeNull();
  });

  it('the first or the last number it shows next to a word or a division at an end: its value, not that end', () => {
    const times = ['Off', '1/4', '1/2', '1 bar', '2 bar', '4 bar'];
    const delay = knob({ min: 0, max: 5, precision: 1, formatValue: (value) => times[value] });
    expect(typedValue('1 bar', delay)).toBe(3);
    expect(typedValue('4 bar', delay)).toBe(5);
    expect(typedValue('8 bar', delay)).toBe(5);
    expect(typedValue('off', delay)).toBe(0);
    // of steps, the numbers falling along the travel (a rate)
    const steps = [0.25, 0.5, 1, 2, 4];
    const rates = ['4 bar', '2 bar', '1 bar', '1/2', '1/4'];
    const rate = knob({
      min: 0.25,
      max: 4,
      step: steps,
      formatValue: (value) => rates[steps.indexOf(value)],
    });
    expect(typedValue('1 bar', rate)).toBe(1);
    expect(typedValue('4 bar', rate)).toBe(0.25);
    expect(typedValue('1/4', rate)).toBe(4);
  });

  it('a division of steps with T or D: the one of the unit typed, else the straight one', () => {
    // the steps of Rate of the chorus (1/32 … 8 bar) by their lengths, with TRIP or with DOT
    const straight = ['1/32', '1/16', '1/8', '1/4', '1/2', '1 bar', '2 bar', '4 bar', '8 bar'];
    const variant = (id: string, suffix: string) =>
      id.includes('bar') ? `${id} ${suffix}` : `${id}${suffix}`;
    // the name of the step a text types into a knob of these names
    const divisions = (names: string[]) => {
      const steps = knob({
        min: 0,
        max: names.length - 1,
        step: names.map((_, i) => i),
        formatValue: (value) => names[value],
      });
      return (text: string) => names[typedValue(text, steps) ?? -1];
    };
    const trip = divisions(straight.flatMap((id) => [variant(id, 'T'), id]));
    expect(trip('1 bar T')).toBe('1 bar T');
    expect(trip('2 bar t')).toBe('2 bar T');
    expect(trip('4 bar')).toBe('4 bar');
    expect(trip('1/4t')).toBe('1/4T');
    // (no dotted ones, a bare number)
    expect(trip('1 bar d')).toBe('1 bar');
    expect(trip('1')).toBe('1 bar');
    const dot = divisions(straight.flatMap((id) => [id, variant(id, 'D')]));
    expect(dot('2 bar')).toBe('2 bar');
    expect(dot('2 bar d')).toBe('2 bar D');
    expect(dot('1 bar T')).toBe('1 bar');
    expect(dot('2')).toBe('2 bar');
    // right faster (Rate of an LFO)
    const faster = divisions(straight.flatMap((id) => [variant(id, 'T'), id]).reverse());
    expect(faster('1 bar T')).toBe('1 bar T');
    expect(faster('8 bar')).toBe('8 bar');
  });

  it('a knob read at places of its travel: the numbers it shows next to a word at its end (Open) up to that word', () => {
    const formatValue = (value: number) => (value >= 20000 ? 'Open' : formatHz(value));
    const tone = knob({ min: 500, max: 20000, mode: 'log', precision: 1, formatValue });
    expect(typedValue('19.8k', tone)).toBe(19800);
    expect(typedValue('19.9k', tone)).toBe(19900);
    expect(formatValue(typedValue('20k', tone) ?? NaN)).toBe('20.0kHz');
    expect(typedValue('21k', tone)).toBe(20000);
    expect(typedValue('open', tone)).toBe(20000);
    expect(typedValue('500', tone)).toBe(500);
  });

  it('a word it shows at an end (Open): that end; a number past the numbers it shows: the end there', () => {
    const tone = knob({
      min: 100,
      max: 20000,
      mode: 'log',
      precision: 1,
      formatValue: (value) => (value >= 18000 ? 'Open' : formatHz(value)),
    });
    expect(typedValue('open', tone)).toBe(20000);
    expect(typedValue('19k', tone)).toBe(20000);
    expect(typedValue('1k', tone)).toBe(1000);
  });

  it('the ends of a log knob as they are: max at its top, min off the grid under it', () => {
    // (Freq of the EQ: read at places of its travel)
    const freq = knob({ min: 21.53, max: 20000, mode: 'log', precision: 1, formatValue: formatHz });
    expect(typedValue('19.95k', freq)).toBe(19950);
    expect(typedValue('19999', freq)).toBe(19999);
    expect(typedValue('20k', freq)).toBe(20000);
    expect(typedValue('25k', freq)).toBe(20000);
    expect(typedValue('21', freq)).toBe(21.53);
    // (the number its end shows: the roundest value that shows it)
    expect(typedValue('22', freq)).toBe(22);
    // (read whole)
    const low = knob({ min: 21.53, max: 1000, mode: 'log', precision: 1, formatValue: formatHz });
    expect(typedValue('22', low)).toBe(22);
    expect(typedValue('21', low)).toBe(21.53);
    expect(typedValue('1k', low)).toBe(1000);
  });

  it('a knob of steps: one of its steps', () => {
    const steps = knob({
      min: 0.25,
      max: 4,
      step: [0.25, 0.5, 1, 2, 4],
      formatValue: (value) => `${value}s`,
    });
    expect(typedValue('1s', steps)).toBe(1);
    expect(typedValue('1000', steps)).toBe(1);
    expect(typedValue('1.9s', steps)).toBe(2);
    expect(typedValue('9s', steps)).toBe(4);
    // (1 ms: under the knob)
    expect(typedValue('1', steps)).toBe(0.25);
  });

  it('a value shown as a × (×1.25) or not as a text (the number itself)', () => {
    const ratio = knob({ min: 0.5, max: 2, precision: 100, formatValue: (value) => `×${value.toFixed(2)}` });
    expect(typedValue('1.5', ratio)).toBe(1.5);
    expect(typedValue('×1.25', ratio)).toBe(1.25);
    const node = knob({ formatValue: (value) => React.createElement('b', null, value) });
    expect(typedValue('0.3', node)).toBe(0.3);
    expect(typedValue('0.3', knob({}))).toBe(0.3);
  });

  it('a text of no number nor of anything the knob shows: none', () => {
    const percentKnob = knob({ formatValue: percent });
    expect(typedValue('', percentKnob)).toBeNull();
    expect(typedValue('  ', percentKnob)).toBeNull();
    expect(typedValue('abc', percentKnob)).toBeNull();
  });
});
