import type { Config } from '@netlify/functions';
import { presetTag, purgeTags } from '../utils/cdn-cache';
import { db } from '../utils/db';

// removes presets that never passed quarantine 90 days after they were saved, edited or opened by their author
// (GREATEST skips NULLs; never the featured ones nor those of the synth, factory), listeners who didn't play a preset during the 60 days of the scores, and reports of hidden
// presets (they did their job, a preset shown again counts from 0) or older than 180 days: REPORT_HIDE_THRESHOLD
// reports in half a year hide a preset, not those of years; and clips not saved, edited or opened by their link for
// 180 days, but those a preset opens with or a row of a pack plays (they live as long as they are named). The CDN
// would answer a deleted preset until its day is over: their tags are purged in one request
export default async () => {
  const sql = db();
  const deleted = await sql<{ id: string }[]>`
    DELETE FROM presets
    WHERE GREATEST(created_at, updated_at, author_opened_at) < now() - interval '90 days'
      AND qualified_at IS NULL AND NOT featured AND NOT factory
    RETURNING id`;
  await purgeTags(deleted.map(({ id }) => presetTag(id)));
  await sql`DELETE FROM listens WHERE heard < current_date - 60`;
  await sql`
    DELETE FROM reports
    WHERE created_at < now() - interval '180 days'
      OR preset_id IN (SELECT id FROM presets WHERE hidden)`;
  await sql`
    DELETE FROM clips
    WHERE GREATEST(created_at, updated_at, opened_at) < now() - interval '180 days'
      AND NOT EXISTS (SELECT 1 FROM presets WHERE clip_id = clips.id)
      AND NOT EXISTS (SELECT 1 FROM pack_items WHERE clip_id = clips.id)`;
};

export const config: Config = {
  schedule: '@daily',
};
