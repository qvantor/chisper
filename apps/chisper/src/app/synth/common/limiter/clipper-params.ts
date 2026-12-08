// the soft clip of the master (dsp/chain/src/clipper.rs: the last stage of the chain in place of the limiter where
// it is chosen): a sample under the knee as it is, over it bent by a tanh up to the ceiling of the limiter, no
// latency. KNEE is the core's (chain-layout.spec holds it to it)
export const KNEE_DB = -3;
export const KNEE = Math.fround(10 ** (KNEE_DB / 20));
