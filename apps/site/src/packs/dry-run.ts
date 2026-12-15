import { existsSync, readFileSync } from 'node:fs';
import type { SitePack } from './api';

// The previews of the last dry run of scripts/packs/pack.mjs (tmp/packs/previews/listing.json) for `astro dev`: a sound
// the API has no preview of yet takes its own of the dry run (the same row: its pack, its place, its preset and its
// clip), so the dev server shows the pages of the packs as they will be once the run is applied. The dev server names
// the file (`LISTING_ENV`: dev-files.mjs); a build never reads it.

export const LISTING_ENV = 'PACK_PREVIEWS_LISTING';

// a row of listing.json (`listingOf` of scripts/packs/pack.mjs), as much of it as the pages read
export interface DryRunRow {
  slug: string;
  position: number;
  id: string;
  clip: string;
  key: string;
  duration: number;
  peaks: number[];
}

// the rows of the dry run the dev server names (none: none)
export const readDryRun = (file = process.env[LISTING_ENV]): DryRunRow[] =>
  file && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as DryRunRow[]) : [];

export const withDryRun = (packs: SitePack[], rows: DryRunRow[]): SitePack[] =>
  rows.length === 0
    ? packs
    : packs.map((pack) => ({
        ...pack,
        presets: pack.presets.map((preset, position) => {
          if (preset.preview) return preset;
          const row = rows.find(
            (row) =>
              row.slug === pack.slug &&
              row.position === position &&
              row.id.toLowerCase() === preset.id.toLowerCase() &&
              row.clip.toLowerCase() === preset.clip.id.toLowerCase()
          );
          return row
            ? { ...preset, preview: { key: row.key, duration: row.duration, peaks: row.peaks } }
            : preset;
        }),
      }));
