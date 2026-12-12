import { FX_PARAMS } from '@chisper/preset-schema';
import { DISTORTION_MODES, modeIndex, TUBE_KNEE, TUBE_TOP, tubeLaw } from './distortion-modes';

const [SOFT, HARD, TUBE] = DISTORTION_MODES;
const DRIVES = [0, 3, 8, 12];
const gain = (drive: number) => 10 ** (drive / 20);
const XS = Array.from({ length: 161 }, (_, i) => (i - 80) / 10);

describe('distortion modes', () => {
  it('soft clip, hard clip and tube, with unique ids: the list only grows', () => {
    expect(DISTORTION_MODES.map(({ id }) => id)).toEqual(['soft', 'hard', 'tube']);
    expect(DISTORTION_MODES.map(({ label }) => label)).toEqual(['Soft clip', 'Hard clip', 'Tube']);
  });

  it('the mode param covers every mode', () => {
    expect(FX_PARAMS.distortion.mode).toMatchObject({ min: 0, max: DISTORTION_MODES.length - 1, int: true });
  });

  it.each(DISTORTION_MODES)(
    '$label is odd, rises, and is within ±1 of an input within full scale',
    ({ shape }) => {
      DRIVES.forEach((drive) => {
        expect(shape(0, drive)).toBe(0);
        XS.forEach((x) => {
          expect(shape(-x, drive)).toBeCloseTo(-shape(x, drive), 15);
          // (a driven point: the input times the gain of the drive)
          if (Math.abs(x) <= gain(drive)) expect(Math.abs(shape(x, drive))).toBeLessThanOrEqual(1);
          if (x > -8) expect(shape(x, drive)).toBeGreaterThanOrEqual(shape(x - 0.1, drive));
        });
      });
    }
  );

  it.each([SOFT, HARD])(
    '$label passes quiet signals with the slope 1 whatever the drive, a makeup gain keeps its loudness',
    ({ shape, makeup }) => {
      DRIVES.forEach((drive) => expect(shape(1e-4, drive) / 1e-4).toBeCloseTo(1, 6));
      expect(makeup).toBe(true);
    }
  );

  it('soft clip is tanh: it bends before full scale and never reaches it', () => {
    XS.forEach((x) => expect(SOFT.shape(x, 8)).toBe(Math.tanh(x)));
    expect(SOFT.shape(0.5, 0)).toBeLessThan(0.5);
    expect(SOFT.shape(8, 0)).toBeLessThan(1);
  });

  it('hard clip passes everything within ±1 and cuts the rest', () => {
    expect(HARD.shape(0.5, 0)).toBe(0.5);
    expect(HARD.shape(-1, 0)).toBe(-1);
    expect(HARD.shape(1.5, 0)).toBe(1);
    expect(HARD.shape(-8, 0)).toBe(-1);
  });

  describe('tube', () => {
    // the curve of the input before the drive: what the driven point is of
    const curve = (x: number, drive: number) => TUBE.shape(gain(drive) * x, drive);

    it('its law: A falls from 2 to 0.022 and B rises from 0 to 1.2 along the travel of the drive', () => {
      expect(tubeLaw(0)).toEqual([2, 0]);
      expect(tubeLaw(12)[0]).toBeCloseTo(2 * (1 - TUBE_TOP), 12);
      expect(tubeLaw(12)[1]).toBeCloseTo(TUBE_KNEE * TUBE_TOP, 12);
      expect(tubeLaw(6)[0]).toBeCloseTo(2 - TUBE_TOP, 12);
      expect(tubeLaw(6)[1]).toBeCloseTo((TUBE_KNEE * TUBE_TOP) / 2, 12);
      // out of the range of the knob: its ends
      expect(tubeLaw(-3)).toEqual(tubeLaw(0));
      expect(tubeLaw(20)).toEqual(tubeLaw(12));
    });

    it('is x / (A + B·|x|) of the input', () => {
      DRIVES.forEach((drive) => {
        const [a, b] = tubeLaw(drive);
        [-1, -0.3, 0.01, 0.5, 1].forEach((x) =>
          expect(curve(x, drive)).toBeCloseTo(x / (a + b * Math.abs(x)), 12)
        );
      });
    });

    it('no drive is half of the input, clean', () => {
      XS.forEach((x) => expect(TUBE.shape(x, 0)).toBeCloseTo(x / 2, 15));
    });

    it('more drive steepens its start and lowers its ceiling: 33 dB of gain under 0.83 at the top', () => {
      const slope = (drive: number) => curve(1e-6, drive) / 1e-6;
      DRIVES.slice(1).forEach((drive, i) => expect(slope(drive)).toBeGreaterThan(slope(DRIVES[i])));
      expect(20 * Math.log10(slope(12))).toBeCloseTo(33.15, 1);
      expect(curve(1e6, 12)).toBeCloseTo(1 / (TUBE_KNEE * TUBE_TOP), 4);
      expect(curve(1, 12)).toBeCloseTo(0.819, 3);
      // it bends from the start and never goes flat: a point further is always higher
      expect(curve(1, 8)).toBeGreaterThan(curve(0.5, 8) + 0.1);
    });

    it('has no makeup gain: its level is the one of its curve', () => {
      expect(TUBE.makeup).toBe(false);
    });
  });

  it.each(DISTORTION_MODES)(
    '$label: shapeBlock is the curve × the gains, added when asked',
    ({ shape, shapeBlock }) => {
      const length = XS.length;
      const points = Float64Array.from(XS);
      const gains = Float64Array.from(XS, (_, i) => 0.25 + (i % 7) / 4);
      DRIVES.forEach((drive) => {
        const out = new Float64Array(length + 2).fill(9);
        shapeBlock(points, gains, length, out, false, drive);
        XS.forEach((x, i) => expect(out[i]).toBe(shape(x, drive) * gains[i]));
        // only `length` points are written
        expect(Array.from(out.subarray(length))).toEqual([9, 9]);
        const base = Float64Array.from(XS, (_, i) => i / 10);
        const sum = Float64Array.from(base);
        shapeBlock(points, gains, length, sum, true, drive);
        XS.forEach((x, i) => expect(sum[i]).toBe(base[i] + shape(x, drive) * gains[i]));
      });
    }
  );

  it('modeIndex rounds and clamps the param', () => {
    expect(modeIndex(0)).toBe(0);
    expect(modeIndex(0.4)).toBe(0);
    expect(modeIndex(0.6)).toBe(1);
    expect(modeIndex(1.6)).toBe(2);
    expect(modeIndex(-1)).toBe(0);
    expect(modeIndex(7)).toBe(DISTORTION_MODES.length - 1);
  });
});
