import { readFileSync } from 'fs';
import { join } from 'path';
import { dB, toneOf } from '../../../test-utils/measures';
import { oscScope, seeded, storeWith, VOICE_DEFAULTS } from '../../../test-utils/voice-dsp';
import { routeAmount } from '../common/modulation/modulation-targets';
import type { VoiceRoute } from '../common/wavetable/voice-options';
import { createVoiceSharedWasm, createVoiceWasm } from '../common/wavetable/wavetable-osc-wasm';
import type { VoiceParam } from '../common/wavetable/wavetable-osc-params';
import type { EnvelopeParams } from '../common/envelope/envelope-curve';

// The pan of an oscillator against the renders of the Audio Unit (scripts/renders/run.mjs --only=osc-pan): its law
// (the pan of the noise and the sub: a balance of the channels), what it does to the voices of a unison (each
// channel turned by its gain: the side voices a channel each, the middle one of 3 both) and a route of a macro on it
// (its amount a share of the travel, from the knob, clamped at the sides)

interface Route {
  pan: number;
  amount: number;
  bipolar: boolean;
  level: number;
  gains: [number, number];
}
const MEASURED: {
  pan: [number, number, number][];
  unison: [number, number, [number, number | null, number | null][]][];
  routes: Route[];
} = JSON.parse(readFileSync(join(__dirname, '../../../../../../dsp/measurements/osc-pan.json'), 'utf8'));

const RATE = 48000;
const BLOCK = 128;
const C4 = 440 * 2 ** ((60 - 69) / 12);
// (the cents of the voices of the renders apart: Detune 1)
const SPREAD = 400;
const FLAT: EnvelopeParams = { attack: 0, hold: 0, decay: 0, sustain: 1, release: 0 };
const SINE = Array.from({ length: 2048 }, (_, n) => Math.sin((2 * Math.PI * n) / 2048));
// the levels are read over 0.3..1.3 s, as the renders read them (the voices of a unison 28 Hz apart and more: a
// window as short as 0.2 s heard one voice at -55 dB under the next)
const [FROM, LENGTH] = [0.3 * RATE, RATE];
const FRAMES = FROM + LENGTH;
// the knob of the renders (0..1, the centre at 0.5) as ours (-1..1)
const knobOf = (pan: number) => 2 * pan - 1;

// a note of osc 1 at C4 on a sine (the phase 0 of every voice), its pan, a route on it from MACRO 1 at `macro`:
// its channels
const play = ({
  pan = 0,
  unison = 1,
  routes = [],
  macro = 0,
}: {
  pan?: number;
  unison?: number;
  routes?: VoiceRoute[];
  macro?: number;
}) => {
  const scope = oscScope();
  const { store } = storeWith({ sine: [SINE] }, scope);
  const shared = createVoiceSharedWasm(scope);
  shared.setMacros([macro, null, null, null], 0, true);
  const voice = createVoiceWasm(
    scope,
    RATE,
    {
      osc: [{ table: 'sine', unison, phase: 0, phaseRand: 0, ...(pan !== 0 && { pan }) }, null],
      start: 0,
      envelopes: [FLAT, FLAT, FLAT],
      envStart: 0,
      phrase: 0,
      routes,
      filter: null,
    },
    store,
    seeded(1),
    shared
  );
  const params = Object.fromEntries(
    (Object.keys(VOICE_DEFAULTS) as VoiceParam[]).map((name) => [name, Float32Array.of(VOICE_DEFAULTS[name])])
  ) as Record<VoiceParam, Float32Array>;
  params.frequency = Float32Array.of(C4);
  params.spread1 = Float32Array.of(SPREAD);
  const out = [new Float32Array(FRAMES), new Float32Array(FRAMES)];
  const [left, right] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  for (let frame = 0; frame < FRAMES; frame += BLOCK) {
    voice.process(frame, params, left, right);
    out[0].set(left.subarray(0, Math.min(BLOCK, FRAMES - frame)), frame);
    out[1].set(right.subarray(0, Math.min(BLOCK, FRAMES - frame)), frame);
  }
  voice.end();
  store.free();
  shared.free();
  return out;
};

const level = (x: Float32Array, hz = C4) => toneOf(x, hz, RATE, FROM, LENGTH).amplitude;
const CENTRE = play({}).map((x) => level(x));

describe('the pan of an oscillator against the renders', () => {
  it('turns each channel of one voice by the law of the renders (the pan of the noise and the sub)', () => {
    MEASURED.pan.forEach(([pan, l, r]) => {
      const [left, right] = play({ pan: knobOf(pan) }).map((x, side) => level(x) / CENTRE[side]);
      expect({ pan, left, right }).toEqual({ pan, left: expect.closeTo(l, 3), right: expect.closeTo(r, 3) });
    });
  });

  it('turns the channel of each voice of a unison by its gain: the side ones a channel each, the middle one of 3 both', () => {
    MEASURED.unison.forEach(([unison, pan, voices]) => {
      const panned = play({ unison, pan: knobOf(pan) });
      const centre = play({ unison });
      voices.forEach(([cents, ...measured]) => {
        const hz = C4 * 2 ** (cents / 1200);
        // (its louder channel at the centre: 0 dB)
        const loudest = Math.max(...centre.map((x) => level(x, hz)));
        const ours = panned.map((x) => dB(level(x, hz) / loudest));
        // (one under -60 dB, or none, is not heard)
        measured.forEach((db, side) => {
          const heard = db !== null && db > -60;
          expect({ unison, pan, cents, side, heard: ours[side] > -60 }).toEqual({
            unison,
            pan,
            cents,
            side,
            heard,
          });
          if (heard)
            expect({ unison, pan, cents, side, db: ours[side] }).toEqual({
              unison,
              pan,
              cents,
              side,
              db: expect.closeTo(db, 2),
            });
        });
      });
    });
  });

  it('takes a route of a macro by its share of the travel from the knob, at the sides clamped', () => {
    MEASURED.routes.forEach(({ pan, amount, bipolar, level: macro, gains }) => {
      const route: VoiceRoute = {
        source: 8,
        param: 'pan1',
        amount: routeAmount(amount, 'linear', [-1, 1]),
        min: -1,
        max: 1,
        ...(bipolar && { bipolar }),
      };
      const [left, right] = play({ pan: knobOf(pan), routes: [route], macro }).map(
        (x, side) => level(x) / CENTRE[side]
      );
      expect({ pan, amount, bipolar, macro, left, right }).toEqual({
        pan,
        amount,
        bipolar,
        macro,
        left: expect.closeTo(gains[0], 3),
        right: expect.closeTo(gains[1], 3),
      });
    });
  });
});
