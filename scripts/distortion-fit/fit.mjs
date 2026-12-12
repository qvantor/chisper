// The laws of the modes of the distortion of the Audio Unit out of its renders
// (dsp/measurements/distortion-modes.json, scripts/renders/run.mjs --only=distortion-modes): the curve of a mode and
// what its Drive does to it (dsp/distortion/src/lib.rs and distortion-modes.ts hold them, distortion-measured.spec.ts
// the core to the renders). Prints each law and how far the renders are from it; writes nothing
//   node scripts/distortion-fit/fit.mjs
import { readFileSync } from 'node:fs';

const measured = JSON.parse(
  readFileSync(new URL('../../dsp/measurements/distortion-modes.json', import.meta.url), 'utf8')
);
const round = (value, digits = 3) => +value.toFixed(digits);
const dB = (value) => 20 * Math.log10(Math.abs(value) + 1e-300);

// the least of f over its arguments from `start`, each step a share of its argument (a pattern search)
const least = (f, start) => {
  const x = [...start];
  let best = f(x);
  for (let step = 0.1; step > 1e-7; step /= 2) {
    for (let moved = true; moved;) {
      moved = false;
      for (let k = 0; k < x.length; k++) {
        for (const sign of [1, -1]) {
          const tried = [...x];
          tried[k] *= 1 + sign * step;
          const value = f(tried);
          if (value < best) [best, moved] = [value, true];
          if (value === best) x[k] = tried[k];
        }
      }
    }
  }
  return { x, value: best };
};
// harmonics 1..count of a curve on a sine of the amplitude a: over a period of 4096 points
const POINTS = 4096;
const harmonicsOf = (curve, a, count) =>
  Array.from({ length: count }, (_, h) => {
    let sum = 0;
    for (let i = 0; i < POINTS; i++)
      sum += curve(a * Math.sin((2 * Math.PI * i) / POINTS)) * Math.sin((2 * Math.PI * (h + 1) * i) / POINTS);
    return (2 * sum) / POINTS;
  });
// the RMS of a curve on that sine
const rmsOf = (curve, a) => {
  let sum = 0;
  for (let i = 0; i < POINTS; i++) sum += curve(a * Math.sin((2 * Math.PI * i) / POINTS)) ** 2;
  return Math.sqrt(sum / POINTS);
};
// a constant of the core
const coreConst = (name) => {
  const source = readFileSync(new URL('../../dsp/distortion/src/lib.rs', import.meta.url), 'utf8');
  const found = source.match(new RegExp(`const ${name}: f64 = ([\\d.]+);`));
  if (!found) throw new Error(`no ${name} in dsp/distortion/src/lib.rs`);
  return +found[1];
};

// --- Tube ---
// its curve: x / (A + B·|x|), A and B lines of the Drive d (0..1): A = a0 - a1·d, B = b1·d
{
  const { tube } = measured.modes;
  const { xs } = measured;
  console.log(
    `tube: a fresh one is it (the largest difference ${tube.fresh.same}; from the soft clip ${tube.fresh.softClip}), ` +
      `it delays ${tube.lag} samples`
  );
  // the two halves of the curve: the largest of |up + down| over the output (an odd curve: 0)
  const odd = Math.max(
    ...tube.curves.flatMap(([, up, down]) =>
      up.slice(1).map((y, k) => Math.abs(y + down[k + 1]) / Math.abs(y))
    )
  );
  console.log(
    `  odd: its halves differ by ${round(100 * odd, 2)} % of the output at most (the lag between two samples)`
  );
  // (the lag moves the halves apart, each by as much: their mean is the curve)
  const mean = (up, down, k) => (up[k] - down[k]) / 2;
  // each Drive apart: A and B by least squares of y·(A + B·|x|) - x over both halves
  const each = tube.curves.map(([drive, up, down]) => {
    let [s11, s12, s22, t1, t2] = [0, 0, 0, 0, 0];
    xs.forEach((x, k) => {
      if (k === 0) return;
      const y = mean(up, down, k);
      const [u, v] = [y, y * x];
      s11 += u * u;
      s12 += u * v;
      s22 += v * v;
      t1 += u * x;
      t2 += v * x;
    });
    const det = s11 * s22 - s12 * s12;
    return [drive, (t1 * s22 - t2 * s12) / det, (t2 * s11 - t1 * s12) / det];
  });
  console.log(
    '  [drive, A, B] each drive apart:',
    JSON.stringify(each.map((row) => row.map((v) => round(v, 4))))
  );
  // the lines: over the curves (dB of each point but those under 0.1, where a lag of a part of a sample tells) and
  // the gain of the quiet sine (A alone)
  const law = ([a0, a1, b1], d) => [a0 - a1 * d, b1 * d];
  // (of a Drive of the renders, 0..100)
  const curveOf = (constants, drive) => {
    const [a, b] = law(constants, drive / 100);
    return (x) => x / (a + b * Math.abs(x));
  };
  const quietGain = (curve) => dB(harmonicsOf(curve, measured.steps[0], 1)[0] / measured.steps[0]);
  const cost = (constants) => {
    if (law(constants, 1)[0] <= 0) return Infinity;
    let sum = 0;
    tube.curves.forEach(([drive, up, down]) => {
      const curve = curveOf(constants, drive);
      xs.forEach((x, k) => {
        if (x >= 0.1) sum += (dB(curve(x)) - dB(mean(up, down, k))) ** 2;
      });
    });
    tube.level.forEach(([drive, quiet]) => {
      sum += 8 * (quietGain(curveOf(constants, drive)) - quiet) ** 2;
    });
    return sum;
  };
  const { x: constants } = least(cost, [2, 1.978, 1.2]);
  console.log(
    `  A = ${round(constants[0], 4)} - ${round(constants[1], 4)}·d, B = ${round(constants[2], 4)}·d` +
      ` (A at the top ${round(law(constants, 1)[0], 5)}: a gain of ${round(-dB(law(constants, 1)[0]), 2)} dB)`
  );
  // as the core has them: A = 2·(1 - q), B = KNEE·q, q = TOP·d
  const [TOP, KNEE] = [coreConst('TUBE_TOP'), coreConst('TUBE_KNEE')];
  const held = [2, 2 * TOP, KNEE * TOP];
  for (const [name, values] of [
    ['fitted', constants],
    [`A = 2·(1 - q), B = ${KNEE}·q, q = ${TOP}·d`, held],
  ]) {
    const worstCurve = Math.max(
      ...tube.curves.flatMap(([drive, up, down]) =>
        xs.map((x, k) => (x >= 0.1 ? Math.abs(dB(curveOf(values, drive)(x)) - dB(mean(up, down, k))) : 0))
      )
    );
    const worstQuiet = Math.max(
      ...tube.level.map(([drive, quiet]) => Math.abs(quietGain(curveOf(values, drive)) - quiet))
    );
    // harmonics 1..10 over -80 dB of the first, and the even ones
    let worstHarmonic = 0;
    let loudestEven = -Infinity;
    let dc = 0;
    tube.harmonics.forEach(([, drive, level, offset, levels]) => {
      const a = 10 ** (level / 20);
      const count = Math.min(10, levels.length);
      const predicted = harmonicsOf(curveOf(values, drive), a, count);
      dc = Math.max(dc, Math.abs(offset));
      for (let h = 0; h < count; h++) {
        if (h % 2) loudestEven = Math.max(loudestEven, levels[h] - levels[0]);
        else if (dB(predicted[h]) > dB(predicted[0]) - 80)
          worstHarmonic = Math.max(worstHarmonic, Math.abs(levels[h] - dB(predicted[h])));
      }
    });
    // the RMS of the sines of the steps
    const worstLevel = Math.max(
      ...tube.level.flatMap(([drive, , ...gains]) =>
        gains.map((gain, k) => {
          const a = measured.steps[k + 1];
          return Math.abs(dB(rmsOf(curveOf(values, drive), a) / (a / Math.SQRT2)) - gain);
        })
      )
    );
    console.log(
      `  ${name}: the curves within ${round(worstCurve)} dB, the gain of a quiet sine ${round(worstQuiet)} dB, ` +
        `harmonics 1..10 ${round(worstHarmonic)} dB, the level of the steps ${round(worstLevel)} dB; ` +
        `the loudest even harmonic ${round(loudestEven, 1)} dB under the first, DC ${dc}`
    );
  }
  // no memory: the harmonics of the three tones alike, the quiet tone after the loud one at its gain at once
  const byTone = new Map();
  tube.harmonics.forEach(([hz, drive, level, , levels]) => {
    const key = `${drive} ${level}`;
    byTone.set(key, [...(byTone.get(key) ?? []), [hz, levels]]);
  });
  let apart = 0;
  byTone.forEach((rows) => {
    const [, low] = rows[0];
    rows.slice(1).forEach(([, levels]) =>
      levels.forEach((value, h) => {
        if (h % 2 === 0 && value > levels[0] - 80) apart = Math.max(apart, Math.abs(value - low[h]));
      })
    );
  });
  const recovery = Math.max(...tube.recovery.map(([, gains]) => Math.max(...gains) - Math.min(...gains)));
  const response = Math.max(
    ...tube.response.map(([, gains]) =>
      Math.max(
        ...gains.map((gain, k) =>
          measured.responseHarmonics[k] * 21 <= 16000 ? Math.abs(gain - gains[4]) : 0
        )
      )
    )
  );
  console.log(
    `  no memory: the harmonics at 1 and 5 kHz within ${round(apart)} dB of those at 100 Hz, a quiet tone after a ` +
      `loud one within ${round(recovery)} dB of itself from 1 ms on; the response to 16 kHz within ${round(response)} dB`
  );
  console.log('  aliases [bin, drive, quality, dB]:', JSON.stringify(tube.aliasing));
}
