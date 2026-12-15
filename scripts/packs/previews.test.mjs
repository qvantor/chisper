import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CEILING_DBTP,
  cutPreview,
  levelGain,
  previewKey,
  previewProblems,
  RATE,
  seamRatio,
  TARGET_LUFS,
} from './previews.mjs';

const frames = (seconds) => Math.round(seconds * RATE);
const db = (gain) => 20 * Math.log10(gain);
// a sound in both channels: silence, then `f` Hz decaying from `level` over `decay` s, `seconds` long in all
const sound = ({ silence = 0, seconds, f = 440, level = 0.5, decay = Infinity, noise = 0 }) => {
  const x = new Float32Array(frames(seconds));
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = frames(silence); i < x.length; i++) {
    const t = (i - frames(silence)) / RATE;
    x[i] = level * Math.exp(-t / decay) * Math.sin(2 * Math.PI * f * t) + noise * random();
  }
  return [x, x.slice()];
};
const peakOf = ([x]) => x.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0);
const sfx = (row) => ({ kind: 'sfx', loop: false, ...row });

test('a loop of a pack of loops is its render as it is, cyclic', () => {
  const rendered = sound({ seconds: 1 });
  const { channels, cyclic, cut } = cutPreview(rendered, { kind: 'loops', duration: null });
  assert.equal(channels, rendered);
  assert.equal(cyclic, true);
  assert.equal(cut, null);
});

test('a sound effect starts a millisecond before it first sounds and lasts its duration, faded out', () => {
  const rendered = sound({ silence: 0.1, seconds: 1, decay: 0.05 });
  const { channels, cyclic, cut } = cutPreview(rendered, sfx({ duration: 0.6 }));
  assert.equal(cyclic, false);
  assert.equal(channels[0].length, frames(0.6));
  // (the first sample of the sine is 0, the next one sounds: it starts there)
  assert.equal(channels[0][frames(0.001) - 1], 0);
  assert.ok(Math.abs(channels[0][frames(0.001)]) > 0);
  assert.equal(Math.abs(channels[0].at(-1)), 0);
  // its tail under -40 dB at its end long before: nothing cut
  assert.ok(cut < -100);
});

test('tells a sound effect cut while it sounds, unless its fade is on purpose', () => {
  const rendered = sound({ seconds: 2, decay: 1 });
  assert.ok(cutPreview(rendered, sfx({ duration: 0.5 })).cut > -10);
  assert.equal(cutPreview(rendered, sfx({ duration: 0.5, fade: 0.2 })).cut, null);
});

test('cuts a sound effect out of its render from `from`, faded in and out over their seconds', () => {
  const rendered = sound({ seconds: 3 });
  const { channels } = cutPreview(rendered, sfx({ from: 1, duration: 1, fadeIn: 0.1, fade: 0.25 }));
  assert.equal(channels[0].length, frames(1));
  assert.equal(channels[0][0], 0);
  // halfway through the fade in: half of the sine there
  const at = frames(0.05);
  assert.ok(Math.abs(channels[0][at] - 0.5 * rendered[0][frames(1) + at]) < 1e-6);
  assert.ok(Math.abs(channels[0][frames(0.5)] - rendered[0][frames(1.5)]) < 1e-6);
  const fadeAt = frames(1) - frames(0.125) - 1;
  assert.ok(Math.abs(channels[0][fadeAt] - 0.5 * rendered[0][frames(1) + fadeAt]) < 1e-6);
});

test('pads a render shorter than its sound with silence', () => {
  const { channels } = cutPreview(sound({ seconds: 0.2 }), sfx({ duration: 0.5 }));
  assert.equal(channels[0].length, frames(0.5));
  assert.equal(channels[0][frames(0.3)], 0);
});

test('a loop of sound effects is its round crossfaded into what follows it: no jump at its seam', () => {
  // a hum whose round is no whole number of its cycles: cut alone, it jumps at its seam
  const rendered = sound({ seconds: 4, f: 100.3, level: 0.3, noise: 0.003 });
  const naive = rendered.map((x) => x.slice(frames(1), frames(2.5)));
  assert.ok(seamRatio(naive) > 3);
  const { channels, cyclic } = cutPreview(rendered, sfx({ loop: true, from: 1, duration: 1.5, fade: 0.3 }));
  assert.equal(cyclic, true);
  assert.equal(channels[0].length, frames(1.5));
  assert.ok(seamRatio(channels) < 1.5);
  // as loud as the hum: no dip nor bump where it is crossfaded
  assert.ok(Math.abs(db(peakOf(channels) / 0.31)) < 0.5);
});

test('a loop of sound effects needs its round and its crossfade in its render', () => {
  assert.throws(
    () => cutPreview(sound({ seconds: 2 }), sfx({ loop: true, from: 1, duration: 1, fade: 0.2 })),
    /its loop needs 2.20/
  );
});

test('refuses a silent render of a sound effect', () => {
  assert.throws(
    () => cutPreview([new Float32Array(100), new Float32Array(100)], sfx({ duration: 1 })),
    /silent/
  );
});

test('levels a sound to the target loudness, less where its true peak would pass the ceiling', () => {
  // -20 LUFS, its peak at -6 dB: 4 dB up
  assert.ok(Math.abs(db(levelGain(-20, 0.5)) - (TARGET_LUFS + 20)) < 1e-9);
  // too loud: down
  assert.ok(Math.abs(db(levelGain(-10, 0.5)) - (TARGET_LUFS + 10)) < 1e-9);
  // its peak at -0.9 dB: only down to the ceiling
  assert.ok(Math.abs(db(levelGain(-20, 10 ** (-0.9 / 20))) - (CEILING_DBTP + 0.9)) < 1e-9);
  // too short to be measured: to the ceiling
  assert.ok(Math.abs(db(levelGain(null, 0.25)) - (CEILING_DBTP - db(0.25))) < 1e-9);
});

test('tells what of a preview is wrong', () => {
  const good = {
    rate: RATE,
    frames: 1000,
    expected: 1000,
    truePeak: -1.02,
    lufs: -16.1,
    seam: 0.4,
    cut: -60,
  };
  assert.deepEqual(previewProblems(good), []);
  assert.deepEqual(previewProblems({ ...good, lufs: null, seam: null, cut: null }), []);
  assert.deepEqual(
    previewProblems({
      rate: 44100,
      frames: 2152,
      expected: 1000,
      truePeak: -0.5,
      lufs: -14,
      seam: 4,
      cut: -12,
    }),
    [
      '44100 Hz',
      '2152 frames, not 1000',
      'its true peak -0.50 dBTP',
      '-14.0 LUFS',
      'a jump at its seam 4.0× those around it',
      'still sounding at its end, -12 dB under its peak: a fade?',
    ]
  );
});

test('keys an mp3 by its preset and its bytes', () => {
  const key = previewKey('3C5A7B13-7010-4A59-865F-EC953635B454', Buffer.from('mp3 a'));
  assert.match(key, /^3c5a7b13-7010-4a59-865f-ec953635b454-[0-9a-f]{16}\.mp3$/);
  assert.equal(previewKey('3c5a7b13-7010-4a59-865f-ec953635b454', Buffer.from('mp3 a')), key);
  assert.notEqual(previewKey('3c5a7b13-7010-4a59-865f-ec953635b454', Buffer.from('mp3 b')), key);
});
