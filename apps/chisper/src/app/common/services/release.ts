// The release of this build (NX_PUBLIC_RELEASE, inlined by webpack: apps/chisper/release.cjs): in production the
// version of the tag of its commit (0.2.0, scripts/release/resolve.mjs), elsewhere on Netlify the short sha of its
// commit, none in a local build. Settings shows it, the analytics send it with every event
export const RELEASE = process.env['NX_PUBLIC_RELEASE'] || null;

const REPOSITORY = 'https://github.com/qvantor/chisper';
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA = /^[0-9a-f]{7,40}$/;

// where a release is told: a version, its GitHub Release (what changed in it); a sha, its commit; else nowhere
export const releaseLink = (release: string | null): string | null => {
  if (release && VERSION.test(release)) return `${REPOSITORY}/releases/tag/v${release}`;
  if (release && SHA.test(release)) return `${REPOSITORY}/commit/${release}`;
  return null;
};
