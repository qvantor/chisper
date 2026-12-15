// The integrated loudness of ITU-R BS.1770-4 (LUFS) of the channels of a signal at any rate: each K-weighted (a high
// shelf and a highpass, biquads worked out at the rate: kWeighting), the
// mean square of blocks of 400 ms every 100 ms summed over the channels (weights of 1: stereo), the blocks over
// -70 LUFS, then those over 10 LU under their mean. A signal shorter than a block, or silent: null.

const BLOCK = 0.4;
const STEP = 0.1;
const ABSOLUTE_GATE = -70;
const RELATIVE_GATE = -10;

// the K-weighting at a rate: [b0, b1, b2, a1, a2] of each biquad, a0 = 1 (libebur128's bilinear transform of the analog
// stages: at 48 kHz the coefficients of the table of BS.1770)
export const kWeighting = (rate) => {
  const shelf = (() => {
    const k = Math.tan((Math.PI * 1681.974450955533) / rate);
    const q = 0.7071752369554196;
    const vh = 10 ** (3.999843853973347 / 20);
    const vb = vh ** 0.4996667741545416;
    const a0 = 1 + k / q + k * k;
    return [
      (vh + (vb * k) / q + k * k) / a0,
      (2 * (k * k - vh)) / a0,
      (vh - (vb * k) / q + k * k) / a0,
      (2 * (k * k - 1)) / a0,
      (1 - k / q + k * k) / a0,
    ];
  })();
  const highpass = (() => {
    const k = Math.tan((Math.PI * 38.13547087602444) / rate);
    const q = 0.5003270373238773;
    const a0 = 1 + k / q + k * k;
    return [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  })();
  return [shelf, highpass];
};

const biquad = (x, [b0, b1, b2, a1, a2]) => {
  const y = new Float64Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
};

const lufsOf = (power) => -0.691 + 10 * Math.log10(power);
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

export const loudness = (channels, rate) => {
  const length = channels[0].length;
  const block = Math.round(BLOCK * rate);
  const step = Math.round(STEP * rate);
  if (length < block) return null;
  const [shelf, pass] = kWeighting(rate);
  // (the running sum of the squares of each channel: a block is a difference)
  const sums = channels.map((x) => {
    const k = biquad(biquad(x, shelf), pass);
    const sum = new Float64Array(length + 1);
    for (let i = 0; i < length; i++) sum[i + 1] = sum[i] + k[i] * k[i];
    return sum;
  });
  const powers = [];
  for (let at = 0; at + block <= length; at += step)
    powers.push(sums.reduce((power, sum) => power + (sum[at + block] - sum[at]) / block, 0));
  const loud = powers.filter((power) => power > 0 && lufsOf(power) > ABSOLUTE_GATE);
  if (loud.length === 0) return null;
  const gate = lufsOf(mean(loud)) + RELATIVE_GATE;
  return lufsOf(mean(loud.filter((power) => lufsOf(power) > gate)));
};
