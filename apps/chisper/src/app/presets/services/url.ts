import toast from 'react-hot-toast';

const PRESET_PARAM = 'preset';
// the clip of the track (synth/track): its own param beside the preset's
const CLIP_PARAM = 'clip';
// the pack the browser shows (its slug): the window opens on it
const PACK_PARAM = 'pack';

const param = (name: string) => new URLSearchParams(window.location.search).get(name);

export const getUrlPresetId = () => param(PRESET_PARAM);
export const getUrlClipId = () => param(CLIP_PARAM);
// (an empty one, `?pack=`: none)
export const getUrlPackSlug = () => param(PACK_PARAM) || null;

interface PageParams {
  preset: string | null;
  clip: string | null;
  pack?: string | null;
}

// the url of a page (this one) with a preset, a clip and a pack (null: none), no other params (legacy snapshot ones,
// those a link brought); repeated slashes of the path as one (a path `//` is no url relative to the origin)
const pageUrl = ({ preset, clip, pack = null }: PageParams, page: URL | Location = window.location) => {
  const url = new URL(page.pathname.replace(/\/{2,}/g, '/'), page.origin);
  if (preset !== null) url.searchParams.set(PRESET_PARAM, preset);
  if (clip !== null) url.searchParams.set(CLIP_PARAM, clip);
  if (pack !== null) url.searchParams.set(PACK_PARAM, pack);
  return url.toString();
};

// the params of this page, those given changed
const thisPage = (params: Partial<PageParams>) =>
  pageUrl({ preset: getUrlPresetId(), clip: getUrlClipId(), pack: getUrlPackSlug(), ...params });

// `href` with its preset, its clip and its pack alone (throws where it is no url)
export const publicUrl = (href: string) => {
  const page = new URL(href);
  const { searchParams } = page;
  return pageUrl(
    {
      preset: searchParams.get(PRESET_PARAM),
      clip: searchParams.get(CLIP_PARAM),
      pack: searchParams.get(PACK_PARAM),
    },
    page
  );
};

export const presetUrl = (id: string) => pageUrl({ preset: id, clip: null });

// the url of the synth alone
export const synthUrl = () => pageUrl({ preset: null, clip: null });

// a link to a clip, with the preset it plays (null: none)
export const clipUrl = (id: string, preset: string | null) => pageUrl({ preset, clip: id });

// replaces legacy snapshot search params too, the preset, the clip and the pack are the only state in url now
export const setUrlPresetId = (id: string) => window.history.replaceState(null, '', thisPage({ preset: id }));

// Init: no preset and no legacy snapshot params (the clip and the pack stay)
export const clearUrlPresetId = () => window.history.replaceState(null, '', thisPage({ preset: null }));

// the clip of the track in the url (null: none), the preset stays
export const setUrlClipId = (id: string | null) =>
  window.history.replaceState(null, '', thisPage({ clip: id }));

// the pack shown by the browser (null: none), the preset and the clip stay
export const setUrlPackSlug = (slug: string | null) =>
  window.history.replaceState(null, '', thisPage({ pack: slug }));

const copyLink = (url: string, copied = 'Link copied to the clipboard') =>
  navigator.clipboard
    .writeText(url)
    .then(() => toast.success(copied))
    .catch(() => toast.error('Could not copy the link'));

// the toasts of a link copied of a private preset, of a private clip
export const PRIVATE_PRESET_SHARED = 'Link copied. It opens only for you while the preset is private';
export const PRIVATE_CLIP_SHARED = 'Link copied. It opens only for you while the clip is private';

// (`copied`: what the toast tells of the link, a private one opens for its owner alone)
export const sharePreset = (id: string, copied?: string) => copyLink(presetUrl(id), copied);

export const shareClip = (id: string, preset: string | null, copied?: string) =>
  copyLink(clipUrl(id, preset), copied);
