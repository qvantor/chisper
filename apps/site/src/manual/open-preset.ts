import { LEARN_ARTICLES } from '../content/learn/articles';
import { SOUND_ARTICLES } from '../content/sounds/articles';
import { DEMOS, type Slug } from '../data/demos';
import { MANUAL_PRESETS, type ManualPresetSlug } from './presets';

// the presets the articles of Learn and of Sound design open, each of its article (src/content/<section>/articles.ts);
// typed by hand: flatMap infers nothing of a union of the tuples of two articles with presets
const ARTICLES = [...LEARN_ARTICLES, ...SOUND_ARTICLES];
type ArticlePreset = (typeof ARTICLES)[number]['presets'][number];
export const ARTICLE_PRESETS = ARTICLES.flatMap<ArticlePreset>((article) => article.presets);
type ArticlePresetSlug = ArticlePreset['slug'];

// a preset the manual opens: of a clip of the landing, of its own list or of an article
export type PresetKey = Slug | ManualPresetSlug | ArticlePresetSlug;

const PRESETS = [...DEMOS, ...MANUAL_PRESETS, ...ARTICLE_PRESETS];

export const PRESET_KEYS = PRESETS.map((preset) => preset.slug);

export const presetOf = (key: PresetKey) => {
  const preset = PRESETS.find((entry) => entry.slug === key);
  if (!preset)
    throw new Error(`No preset ${key} (data/demos.ts, manual/presets.ts, content/<section>/articles.ts)`);
  return preset;
};
