import { TEMPO_DIVISIONS } from '@chisper/preset-schema';
import { DELAY_PRESETS } from './delay-presets';
import { delayDivisionOf } from './delay';

describe('delay presets', () => {
  // a division in a name is the time of the delay in BPM (a dotted one says so), the others play their time in
  // ms; no preset moves its time, so none promises it
  it('names a division only of a preset in BPM, and no time modulation', () => {
    DELAY_PRESETS.forEach(({ name, params }) => {
      expect(name).not.toMatch(/flutter|doubler/i);
      const division = /\d\/\d+/.exec(name)?.[0];
      expect(params.sync).toBe(division ? 1 : 0);
      if (!division) return;
      const { id, kind } = TEMPO_DIVISIONS[delayDivisionOf(params)];
      expect(id).toBe(kind === 'dotted' ? `${division}D` : division);
      expect(name.startsWith('Dotted')).toBe(kind === 'dotted');
    });
    expect(DELAY_PRESETS.filter(({ params }) => params.sync === 1).map(({ id }) => id)).toEqual([
      'dotted-eighth',
      'ping-pong-quarter',
    ]);
  });
});
