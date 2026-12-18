// The texts of the manual, of Learn and of Sound design: a page per file, src/content/<section>/<lang>/<page id>.mdx
// (MDX: the components of the manual in the text, components/manual/), its head in the frontmatter; the Privacy Policy
// the same way, src/content/legal/<lang>/privacy.mdx (PrivacyPage.astro)
import { defineCollection, type SchemaContext } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { PRESET_KEYS, type PresetKey } from './manual/open-preset';

const presets = PRESET_KEYS as [PresetKey, ...PresetKey[]];

const schema = ({ image }: SchemaContext) =>
  z.object({
    // <title>: the search the page answers
    title: z.string().min(20).max(70),
    // the heading of the page
    h1: z.string().min(10),
    // the description of search results (and of Open Graph)
    description: z.string().min(80).max(160),
    // its name in the nav, the breadcrumbs, the footer, prev/next
    nav: z.string().min(3).max(32),
    // the date of the last change of its facts (dateModified of its structured data)
    updated: z.coerce.date(),
    // the preset the page opens (Open in Chisper under its title): of a clip of the landing or of the manual's list
    preset: z.enum(presets),
    // the picture of the page in its structured data (a file of src/assets/manual without .png)
    image: z.string().optional(),
    // the picture under the title of an article (its folder's covers/<id>.webp, relative to the text) and what it shows
    // in the language of the text: also the picture of its structured data and of the cards of its links
    cover: z.object({ src: image(), alt: z.string().min(40) }).optional(),
  });

const section = (name: string) =>
  defineCollection({ loader: glob({ pattern: '*/*.mdx', base: `./src/content/${name}` }), schema });

// a page of no section (the Privacy Policy): no nav, no preset
const legal = defineCollection({
  loader: glob({ pattern: '*/*.mdx', base: './src/content/legal' }),
  schema: (context: SchemaContext) =>
    schema(context).pick({ title: true, h1: true, description: true, updated: true }),
});

export const collections = {
  manual: section('manual'),
  learn: section('learn'),
  sounds: section('sounds'),
  legal,
};
