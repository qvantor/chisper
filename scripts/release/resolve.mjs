// The release of this build, printed on stdout (its log on stderr): `npm run build` exports it as NX_PUBLIC_RELEASE
// before `nx build`, so the bundles (Settings, the analytics) and the source maps of PostHog
// (scripts/analytics/sourcemaps.mjs) have one release (apps/chisper/release.cjs). In production (Netlify's CONTEXT)
// it is the version of the tag `v<semver>` on the commit built (COMMIT_REF), which the workflow release.yml puts on
// it as Netlify builds it: its clone keeps no new tag between builds (and `git fetch --tags` doesn't work there), so
// GitHub is asked (the repository is public: no token), again every RETRY_MS until WAIT_MS, then nothing and a
// warning (the build goes on: the release is the sha). Several tags on the commit: the highest; tags of no semver are
// ignored. NX_PUBLIC_RELEASE set: as it is. Anywhere else (a preview, a branch deploy, a local build) nothing:
// releaseOf takes the short sha of COMMIT_REF, or none
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { isMain } from '../site/main.mjs';

export const REPOSITORY = 'https://github.com/qvantor/chisper.git';
export const RETRY_MS = 10_000;
export const WAIT_MS = 180_000;

// a tag of a version: v, then a semver (major.minor.patch, a pre-release, a build)
const TAG =
  /^v((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?)$/;

const lsRemote = () =>
  execFileSync('git', ['ls-remote', '--tags', REPOSITORY], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });

// the order of two pre-releases (semver: identifier by identifier, numbers as numbers and before words)
const comparePre = (a, b) => {
  const [x, y] = [a.split('.'), b.split('.')];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const [p, q] = [/^\d+$/.test(x[i]), /^\d+$/.test(y[i])];
    if (p && q && Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
    if (p !== q) return p ? -1 : 1;
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
};

// the order of two versions as semver has them (a pre-release before its release)
export const compareVersions = (a, b) => {
  const [, , ...x] = `v${a}`.match(TAG);
  const [, , ...y] = `v${b}`.match(TAG);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]);
  if (x[3] === undefined || y[3] === undefined) return (x[3] === undefined) - (y[3] === undefined);
  return comparePre(x[3], y[3]);
};

// the versions (no v) of the tags on a commit in the listing of `git ls-remote --tags`: `<sha>\trefs/tags/<tag>`,
// the sha of the commit for a lightweight tag; an annotated one is the sha of the tag object, then its commit as
// `refs/tags/<tag>^{}` (that line is the one of the tag). A short sha of the commit is taken as its start
export const versionsOn = (listing, commit) => {
  const commits = new Map();
  for (const line of listing.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref?.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length);
    if (tag.endsWith('^{}')) commits.set(tag.slice(0, -3), sha);
    else if (!commits.has(tag)) commits.set(tag, sha);
  }
  return [...commits]
    .filter(([tag, sha]) => TAG.test(tag) && sha.startsWith(commit.toLowerCase()))
    .map(([tag]) => tag.match(TAG)[1]);
};

// the highest of versions, none of none
export const highest = (versions) => versions.toSorted(compareVersions).at(-1) ?? '';

// the release (see above); `list` (the listing of the tags of GitHub), `now` and `sleep` the specs replace
export const resolveRelease = async ({
  env = process.env,
  list = lsRemote,
  now = Date.now,
  sleep = delay,
  log = (line) => console.error(line),
} = {}) => {
  if (env.NX_PUBLIC_RELEASE) {
    log(`release: ${env.NX_PUBLIC_RELEASE} (NX_PUBLIC_RELEASE)`);
    return env.NX_PUBLIC_RELEASE;
  }
  if (env.CONTEXT !== 'production') {
    log(`release: none of a tag (${env.CONTEXT ?? 'a local build'}): the short sha of the commit, if any`);
    return '';
  }
  const commit = env.COMMIT_REF ?? '';
  const short = commit.slice(0, 7);
  if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
    log(`release: no commit (COMMIT_REF '${commit}'): no tag to look for`);
    return '';
  }
  const start = now();
  const seconds = () => Math.round((now() - start) / 1000);
  for (;;) {
    let listing = '';
    try {
      listing = list();
    } catch (error) {
      log(`release: the tags of ${REPOSITORY} not read (${error.message.split('\n')[0]})`);
    }
    const version = highest(versionsOn(listing, commit));
    if (version) {
      log(`release: ${version}, the tag v${version} of ${short} (after ${seconds()} s)`);
      return version;
    }
    if (now() - start >= WAIT_MS) {
      log(`release: WARNING no tag v* on ${short} after ${seconds()} s: the release is the sha`);
      return '';
    }
    log(`release: no tag v* on ${short} yet (${seconds()} s), again in ${RETRY_MS / 1000} s`);
    await sleep(RETRY_MS);
  }
};

if (isMain(import.meta)) process.stdout.write(`${await resolveRelease()}\n`);
