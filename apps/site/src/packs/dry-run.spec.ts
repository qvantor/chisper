/** @jest-environment node */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readDryRun, withDryRun, type DryRunRow } from './dry-run';
import { PRESET_ID, pack, sound } from './fixtures';

const CLIP_ID = sound().clip.id;

const row = (rest: Partial<DryRunRow> = {}): DryRunRow => ({
  slug: 'retro',
  position: 0,
  id: PRESET_ID,
  clip: CLIP_ID,
  key: `${PRESET_ID}-fedcba9876543210.mp3`,
  duration: 0.6,
  peaks: [1, 0.5],
  ...rest,
});

describe('the previews of the last dry run on the dev server', () => {
  const without = pack({ presets: [sound({ preview: null }), sound({ name: 'Jump', preview: null })] });

  it('give a sound the API has no preview of its own of the same row', () => {
    const [read] = withDryRun([without], [row()]);
    expect(read.presets[0].preview).toEqual({ key: row().key, duration: 0.6, peaks: [1, 0.5] });
    expect(read.presets[1].preview).toBeNull();
  });

  it('leave a preview of the API and a row of another pack, place, preset or clip', () => {
    expect(withDryRun([pack()], [row()])[0].presets[0].preview?.key).toBe(sound().preview?.key);
    for (const other of [{ slug: 'hums' }, { position: 1 }, { id: 'another' }, { clip: 'another' }])
      expect(withDryRun([without], [row(other)])[0].presets[0].preview).toBeNull();
  });

  it('are none without the file the dev server names', () => {
    expect(readDryRun(undefined)).toEqual([]);
    expect(readDryRun('/nowhere/listing.json')).toEqual([]);
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'dry-run-')), 'listing.json');
    writeFileSync(file, JSON.stringify([row()]));
    expect(readDryRun(file)).toEqual([row()]);
    expect(withDryRun([without], [])[0]).toBe(without);
  });
});
