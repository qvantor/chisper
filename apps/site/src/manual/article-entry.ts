// An article of Learn or of Sound design as its list has it, beside its texts (src/content/<section>/articles.ts): the
// id of the page, its slug in each language (written for the searches of that language), the presets its texts open
// besides those of the clips of the landing and of the manual (src/manual/presets.ts), the names of the synth its texts
// keep in English in every language (knobs, sections, presets, tables: tests/manual.test.mjs)
export interface ArticleEntry {
  id: string;
  slugs: { en: string; es: string; de: string };
  presets: readonly { slug: string; presetId: string; name: string }[];
  names: readonly string[];
}
