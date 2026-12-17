// a schema of an object (those of the presets, as their module loads) built after zod-jitless.ts, as main.tsx loads
// them: no string evaluated (the CSP of the site refuses one); without it zod probes with one as it builds it
const built = (jitless: boolean) => {
  const evaluated: unknown[][] = [];
  const Real = globalThis.Function;
  globalThis.Function = new Proxy(Real, {
    construct: (target, args) => {
      evaluated.push(args);
      return Reflect.construct(target, args);
    },
  });
  try {
    jest.isolateModules(() => {
      if (jitless) require('./zod-jitless');
      const { z } = require('zod');
      z.object({ name: z.string(), knobs: z.object({ cutoff: z.number() }) });
    });
  } finally {
    globalThis.Function = Real;
  }
  return evaluated;
};

describe('zod-jitless', () => {
  it('builds a schema of an object with no string evaluated', () => {
    expect(built(false).length).toBeGreaterThan(0);
    expect(built(true)).toEqual([]);
  });
});
