import type { Config } from '@netlify/functions';
import { presetTag, purgeTags } from '../utils/cdn-cache';
import { db } from '../utils/db';
import { scheduled } from '../utils/report';

// removes presets that never passed quarantine 90 days after they were saved, edited or opened by their author
// (GREATEST skips NULLs; never the featured ones, those of the synth, factory, nor those of an account), listeners who
// didn't play a preset during the 60 days of the scores, and reports of hidden presets (they did their job, a preset
// shown again counts from 0) or older than 180 days: REPORT_HIDE_THRESHOLD reports in half a year hide a preset, not
// those of years; and clips not saved, edited or opened by their link for 180 days, but those of an account and those
// a preset opens with or a row of a pack plays (they live as long as they are named). The CDN would answer a deleted
// preset until its day is over: their tags are purged in one request. Of the accounts: the sessions expired, the codes
// expired a day ago (Better Auth deletes one as it is taken or tried too often) and the attempts the limits no longer
// count (a day). A failure is in Error Tracking (`scheduled`)
export default scheduled('cleanup', async () => {
  const sql = db();
  const deleted = await sql<{ id: string }[]>`
    DELETE FROM presets
    WHERE GREATEST(created_at, updated_at, author_opened_at) < now() - interval '90 days'
      AND qualified_at IS NULL AND NOT featured AND NOT factory AND owner_id IS NULL
    RETURNING id`;
  await purgeTags(deleted.map(({ id }) => presetTag(id)));
  await sql`DELETE FROM listens WHERE heard < current_date - 60`;
  await sql`
    DELETE FROM reports
    WHERE created_at < now() - interval '180 days'
      OR preset_id IN (SELECT id FROM presets WHERE hidden)`;
  await sql`
    DELETE FROM clips
    WHERE GREATEST(created_at, updated_at, opened_at) < now() - interval '180 days' AND owner_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM presets WHERE clip_id = clips.id)
      AND NOT EXISTS (SELECT 1 FROM pack_items WHERE clip_id = clips.id)`;
  await sql`DELETE FROM sessions WHERE expires_at < now()`;
  await sql`DELETE FROM verifications WHERE expires_at < now() - interval '1 day'`;
  await sql`DELETE FROM auth_attempts WHERE created_at < now() - interval '1 day'`;
});

export const config: Config = {
  schedule: '@daily',
};
