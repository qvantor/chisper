import { z } from 'zod';
import { SITE } from '../i18n/locales';
import type { Lang } from '../i18n/locales';
import { readDryRun, withDryRun } from './dry-run';

// The packs as the API of production gives them (netlify/functions/packs.mts), read as the site builds: the pages of
// the packs are built of them (scripts/packs/pack.mjs builds the site by its hook once it has written them: a pack
// changed needs no commit). `PACKS_API` of the environment reads another site (a deploy preview). An answer that
// can't be read fails the build: no site without its packs.

const ATTEMPTS = 3;
const TIMEOUT_MS = 20_000;
// the wait before the next attempt, ms a try
const RETRY_MS = 1000;

interface Options {
  fetcher?: typeof fetch;
  // the site whose API is read
  api?: string;
  retryMs?: number;
}

const coverSchema = z.union([
  z.object({ image: z.string().min(1) }),
  z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i), lines: z.tuple([z.string(), z.string()]) }),
]);

const previewSchema = z.object({
  key: z.string().regex(/^[0-9a-f-]+-[0-9a-f]{16}\.mp3$/),
  duration: z.number().positive(),
  peaks: z.array(z.number().min(0).max(1)),
});

const presetSchema = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/),
  name: z.string().min(1),
  title: z.string().nullable(),
  role: z.string().nullable(),
  section: z.string().nullable(),
  loop: z.boolean(),
  clip: z.object({
    id: z.string().regex(/^[0-9a-f-]{36}$/),
    clip: z.object({ bpm: z.number().positive(), length: z.number() }),
  }),
  duration: z.number().nullable(),
  // the macros its routes move, a name each where it has one (none: the function of before)
  macros: z.array(z.object({ id: z.string(), name: z.string().nullable() })).default([]),
  preview: previewSchema.nullable(),
});

const packSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1),
  kind: z.enum(['loops', 'sfx']),
  genre: z.string(),
  subgenre: z.string(),
  description: z.string().min(1),
  // (none: the function of before; its pages in English until the site builds again)
  descriptions: z.object({ es: z.string().min(1), de: z.string().min(1) }).optional(),
  // the title of its page in each language (none: a pack written before them, its pages have its name)
  titles: z.object({ en: z.string().min(1), es: z.string().min(1), de: z.string().min(1) }).optional(),
  cover: coverSchema,
  createdAt: z.string(),
  bpm: z.tuple([z.number(), z.number()]).nullable(),
  presets: z.array(presetSchema).min(1),
});

const listSchema = z.array(z.object({ slug: z.string() }));

export type SitePack = z.infer<typeof packSchema>;
export type SitePackPreset = SitePack['presets'][number];

// the description of a pack in a language (the English one where the API has none)
export const descriptionOf = (pack: SitePack, lang: Lang) =>
  lang === 'en' ? pack.description : (pack.descriptions?.[lang] ?? pack.description);

// the title of the page of a pack in a language: its h1 and its <title> (its name where the API has none)
export const titleOf = (pack: SitePack, lang: Lang) => pack.titles?.[lang] ?? pack.name;

const getJson = async (url: string, fetcher: typeof fetch, retryMs: number) => {
  let error: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryMs * attempt));
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return (await response.json()) as unknown;
    } catch (caught) {
      error = caught;
    }
  }
  throw new Error(`The packs of the site: ${url}`, { cause: error });
};

const parsed = <T>(schema: z.ZodType<T>, value: unknown, url: string) => {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new Error(
      `The packs of the site: ${url}: ${result.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join(', ')}`
    );
  return result.data;
};

// every pack of the list in its order (the order of popular), each whole
export const fetchPacks = async ({
  fetcher = fetch,
  api = process.env['PACKS_API'] ?? SITE,
  retryMs = RETRY_MS,
}: Options = {}): Promise<SitePack[]> => {
  const listUrl = `${api}/api/packs`;
  const list = parsed(listSchema, await getJson(listUrl, fetcher, retryMs), listUrl);
  return Promise.all(
    list.map(async ({ slug }) => {
      const url = `${api}/api/packs/${slug}`;
      return parsed(packSchema, await getJson(url, fetcher, retryMs), url);
    })
  );
};

let packs: Promise<SitePack[]> | undefined;

// the packs of the build, read once (by the dev server with the previews of the last dry run: ./dry-run.ts)
export const loadPacks = () => {
  packs ??= fetchPacks().then((read) => {
    const all = withDryRun(read, readDryRun());
    const without = all.flatMap(({ slug, presets }) => {
      const count = presets.filter(({ preview }) => preview === null).length;
      return count ? [`${slug} ${count}`] : [];
    });
    if (without.length) console.warn(`Sounds of packs without a preview (no player): ${without.join(', ')}`);
    return all;
  });
  return packs;
};
