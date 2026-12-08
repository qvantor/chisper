import { stereoCore, UNIT, UnitExports } from '../wasm/stereo-core';

// the soft clip of the master alone (dsp/chain/src/clipper.rs, a unit of the chain in engine.wasm: the specs and the
// benches; in the chain it is the last stage in place of the limiter)
export const createClipperWasm = (exports: UnitExports) => {
  const handle = exports.unit_new(UNIT.clipper, 48000);
  return { ...stereoCore(exports, handle), latency: exports.unit_latency(handle) };
};
