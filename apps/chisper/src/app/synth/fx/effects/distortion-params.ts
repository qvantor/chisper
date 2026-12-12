// the params, the options and the messages of the distortion (its Rust core, dsp/distortion: distortion-wasm.ts),
// no signal processing here

// the distortion params (FX_PARAMS.distortion): mode index, drive (dB), tone (Hz), level (dB, on top of the
// makeup gain)
export interface DistortionDspParams {
  mode: number;
  drive: number;
  tone: number;
  level: number;
}

export interface DistortionOptions {
  params: DistortionDspParams;
}

// samples the output lags the input: the oversampling filters (4× in two stages: 15 samples each way in the sincs
// of the first, 2 in the halfbands of the second; the hard clip reads its points as much later as its
// antialiasing delays) are linear phase, the fx slot delays the dry signal as much, so the mix doesn't comb filter
export const DISTORTION_LATENCY = 32;

// the top of the tone range (FX_PARAMS.distortion.tone.max, not imported: it would bundle zod) is open: the
// lowpass is faded out, so the wet signal keeps the phase of the dry one (a 20 kHz lowpass still delays the
// highs by half a sample, the mix would dull them)
export const TONE_OPEN = 20000;

// the top of the drive, dB (FX_PARAMS.distortion.drive.max, not imported either)
export const MAX_DRIVE = 12;

// Hz of the dc blocker, the last stage
export const DC_CUTOFF = 5;

// the peak of the reference sine of the makeup gains (a note at the fx input): its RMS is kept at every drive while
// it is not clipped, then the gain levels off (-9 dB, -7.1 dB soft and -8 dB hard at the top of the drive; the tube
// has none: its level is the one of its curve)
export const REFERENCE_PEAK = 0.5;
