import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  compareVersions,
  highest,
  REPOSITORY,
  resolveRelease,
  RETRY_MS,
  versionsOn,
  WAIT_MS,
} from './resolve.mjs';

const COMMIT = 'c0ffee0123456789abcdef0123456789abcdef01';
const OTHER = '0123456789abcdef0123456789abcdef01234567';
const TAG_OBJECT = 'aaaabbbbccccddddeeeeffff0000111122223333';
const PRODUCTION = { CONTEXT: 'production', COMMIT_REF: COMMIT };

// `git ls-remote --tags` of these lines (sha, ref)
const listing = (...lines) => lines.map(([sha, ref]) => `${sha}\trefs/tags/${ref}`).join('\n') + '\n';

// a run on a clock of its own: `listings` the answers of GitHub one after another (an Error: it fails), the last
// one again; what it slept, its log
const run = async (env, ...listings) => {
  let time = 1_000_000;
  const slept = [];
  const logs = [];
  let asked = 0;
  const release = await resolveRelease({
    env,
    list: () => {
      const answer = listings[Math.min(asked++, listings.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    now: () => time,
    sleep: async (ms) => {
      slept.push(ms);
      time += ms;
    },
    log: (line) => logs.push(line),
  });
  return { release, slept, logs, asked };
};

describe('resolve', () => {
  it('NX_PUBLIC_RELEASE set: as it is, GitHub not asked', async () => {
    const { release, asked } = await run({ ...PRODUCTION, NX_PUBLIC_RELEASE: '9.9.9' }, listing());
    assert.equal(release, '9.9.9');
    assert.equal(asked, 0);
  });

  for (const CONTEXT of ['deploy-preview', 'branch-deploy', undefined])
    it(`${CONTEXT ?? 'a local build'}: nothing (releaseOf takes the sha), GitHub not asked`, async () => {
      const { release, asked } = await run({ CONTEXT, COMMIT_REF: COMMIT }, listing([COMMIT, 'v0.2.0']));
      assert.equal(release, '');
      assert.equal(asked, 0);
    });

  it('production without COMMIT_REF: nothing, no wait', async () => {
    const { release, asked, slept } = await run({ CONTEXT: 'production' }, listing([COMMIT, 'v0.2.0']));
    assert.equal(release, '');
    assert.equal(asked, 0);
    assert.deepEqual(slept, []);
  });

  it('a lightweight tag on the commit: its version, no v', async () => {
    const { release, slept, logs } = await run(PRODUCTION, listing([OTHER, 'v0.1.0'], [COMMIT, 'v0.2.0']));
    assert.equal(release, '0.2.0');
    assert.deepEqual(slept, []);
    assert.match(logs.at(-1), /0\.2\.0.*c0ffee0.*after 0 s/);
  });

  it('an annotated tag: by its commit (^{}), not by the sha of the tag object', async () => {
    const annotated = listing([TAG_OBJECT, 'v0.3.0'], [COMMIT, 'v0.3.0^{}']);
    assert.equal((await run(PRODUCTION, annotated)).release, '0.3.0');
    // (the sha of a tag object is no commit of its tag)
    assert.equal((await run({ CONTEXT: 'production', COMMIT_REF: TAG_OBJECT }, annotated)).release, '');
  });

  it('several tags on the commit: the highest; tags of no semver ignored', async () => {
    const { release } = await run(
      PRODUCTION,
      listing(
        [COMMIT, 'v0.9.0'],
        [COMMIT, 'v0.10.0'],
        [COMMIT, 'v0.10.0-beta.1'],
        [COMMIT, 'latest'],
        [COMMIT, 'v1'],
        [COMMIT, 'v1.2'],
        [COMMIT, '2.0.0'],
        [COMMIT, 'v01.2.3'],
        [OTHER, 'v5.0.0']
      )
    );
    assert.equal(release, '0.10.0');
  });

  it('a short COMMIT_REF: the tags of the commit it starts', async () => {
    const { release } = await run(
      { CONTEXT: 'production', COMMIT_REF: COMMIT.slice(0, 7) },
      listing([COMMIT, 'v0.2.0'])
    );
    assert.equal(release, '0.2.0');
  });

  it('a tag on another commit only: waits, asks again every RETRY_MS', async () => {
    const { release, slept, asked } = await run(
      PRODUCTION,
      listing([OTHER, 'v0.1.0']),
      listing([OTHER, 'v0.1.0']),
      listing([OTHER, 'v0.1.0'], [COMMIT, 'v0.2.0'])
    );
    assert.equal(release, '0.2.0');
    assert.deepEqual(slept, [RETRY_MS, RETRY_MS]);
    assert.equal(asked, 3);
  });

  it('no tag until WAIT_MS: nothing and a warning, the build goes on', async () => {
    const { release, slept, asked, logs } = await run(PRODUCTION, listing([OTHER, 'v0.1.0']));
    assert.equal(release, '');
    assert.equal(
      slept.reduce((sum, ms) => sum + ms, 0),
      WAIT_MS
    );
    assert.ok(slept.every((ms) => ms === RETRY_MS));
    // (once at the start, then after every wait: the last at WAIT_MS)
    assert.equal(asked, WAIT_MS / RETRY_MS + 1);
    assert.match(logs.at(-1), /WARNING no tag v\* on c0ffee0 after 180 s/);
  });

  it('GitHub not answering: told, asked again', async () => {
    const { release, slept, logs } = await run(
      PRODUCTION,
      new Error('Command failed: git ls-remote\nfatal: unable to access'),
      listing([COMMIT, 'v0.2.0'])
    );
    assert.equal(release, '0.2.0');
    assert.deepEqual(slept, [RETRY_MS]);
    assert.match(logs[0], /not read \(Command failed: git ls-remote\)/);
  });

  it('prints the release alone on stdout, its log on stderr', () => {
    const stdout = execFileSync(process.execPath, [join(import.meta.dirname, 'resolve.mjs')], {
      encoding: 'utf8',
      env: { ...process.env, CONTEXT: 'production', NX_PUBLIC_RELEASE: '0.4.2' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    assert.equal(stdout, '0.4.2\n');
  });

  it('asks the public repository of the synth', () => {
    assert.equal(REPOSITORY, 'https://github.com/qvantor/chisper.git');
  });

  describe('versionsOn', () => {
    it('the versions of the tags on a commit, once each', () => {
      const lines = listing(
        [TAG_OBJECT, 'v1.0.0'],
        [COMMIT, 'v1.0.0^{}'],
        [COMMIT, 'v1.0.0'],
        [COMMIT, 'v0.9.0']
      );
      assert.deepEqual(versionsOn(lines, COMMIT).sort(), ['0.9.0', '1.0.0']);
      assert.deepEqual(versionsOn('', COMMIT), []);
      assert.deepEqual(versionsOn(`${COMMIT}\trefs/heads/v1.0.0\n`, COMMIT), []);
    });
  });

  describe('compareVersions', () => {
    it('as semver orders them', () => {
      const ordered = [
        '0.1.0',
        '0.2.0',
        '0.10.0',
        '1.0.0-alpha',
        '1.0.0-alpha.1',
        '1.0.0-alpha.beta',
        '1.0.0-beta',
        '1.0.0-beta.2',
        '1.0.0-beta.11',
        '1.0.0-rc.1',
        '1.0.0',
        '1.0.1',
        '1.2.0',
        '10.0.0',
      ];
      assert.deepEqual(ordered.toReversed().toSorted(compareVersions), ordered);
      assert.equal(highest(ordered.toReversed()), '10.0.0');
      assert.equal(highest([]), '');
    });
  });
});
