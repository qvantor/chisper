// The rules of a release (release.config.mjs: the version semantic-release works out of the commits, the notes of
// its GitHub Release) and the format of a commit (commitlint.config.mjs: the commit-msg hook, the job `commits` of
// CI), on commits as they come
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { analyzeCommits } from '@semantic-release/commit-analyzer';
import { generateNotes } from '@semantic-release/release-notes-generator';
import config from '../../release.config.mjs';

const ROOT = join(import.meta.dirname, '../..');
const logger = { log: () => undefined, warn: () => undefined, error: () => undefined };

const pluginConfig = (name) => config.plugins.find(([plugin]) => plugin === name)[1];

// commits as semantic-release gives them to its plugins
const commitsOf = (messages) =>
  messages.map((message, i) => {
    const hash = `${i + 1}`.padStart(40, 'a');
    return { message, hash, commit: { long: hash, short: hash.slice(0, 7) } };
  });

// the release of these commits: major, minor, patch, null (none)
const releaseOf = (...messages) =>
  analyzeCommits(pluginConfig('@semantic-release/commit-analyzer'), {
    commits: commitsOf(messages),
    logger,
    cwd: ROOT,
  });

const notesOf = (version, ...messages) =>
  generateNotes(pluginConfig('@semantic-release/release-notes-generator'), {
    commits: commitsOf(messages),
    lastRelease: { gitTag: 'v0.1.0', version: '0.1.0' },
    nextRelease: { gitTag: `v${version}`, version },
    options: { repositoryUrl: 'https://github.com/qvantor/chisper.git' },
    logger,
    cwd: ROOT,
  });

// commitlint of the repository on a message: its exit code and what it said
const lint = (message) =>
  new Promise((resolve) => {
    const child = execFile(
      join(ROOT, 'node_modules/.bin/commitlint'),
      [],
      { cwd: ROOT, encoding: 'utf8' },
      (error, stdout) => resolve({ code: error ? error.code : 0, stdout })
    );
    child.stdin.end(message);
  });

const MERGE =
  'Merge pull request #86 from qvantor/presets-browser-window\n\nPresets browser as a window over the synth';
const REVERT =
  'Revert "feat(fx): Chorus, a fifth tap"\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.';

describe('release rules', () => {
  it('the config: tags v<version> of main, the three plugins alone (nothing published nor committed)', () => {
    assert.deepEqual(config.branches, ['main']);
    assert.equal(config.tagFormat, 'v${version}');
    assert.deepEqual(
      config.plugins.map(([plugin]) => plugin),
      [
        '@semantic-release/commit-analyzer',
        '@semantic-release/release-notes-generator',
        '@semantic-release/github',
      ]
    );
    // (no comment, no label in a pull request or an issue)
    assert.deepEqual(pluginConfig('@semantic-release/github'), {
      successCommentCondition: false,
      failCommentCondition: false,
      releasedLabels: false,
    });
  });

  it('feat: a minor', async () => {
    assert.equal(
      await releaseOf('feat(warp): Sync, the frame of the slave reset at the wrap of the voice'),
      'minor'
    );
  });

  for (const type of ['fix', 'perf', 'refactor', 'docs', 'test', 'build', 'ci', 'chore', 'style'])
    it(`${type}: a patch`, async () => {
      assert.equal(await releaseOf(`${type}(fx): Something of the delay`), 'patch');
      assert.equal(await releaseOf(`${type}: Something`), 'patch');
    });

  it('a breaking change (feat!, fix!, BREAKING CHANGE) in 0.x: a minor, never a major', async () => {
    assert.equal(await releaseOf('feat(presets)!: A new schema'), 'minor');
    assert.equal(await releaseOf('fix!: Another hash'), 'minor');
    assert.equal(
      await releaseOf('fix(presets): Another hash\n\nBREAKING CHANGE: the presets of before'),
      'minor'
    );
    assert.equal(await releaseOf('chore: X\n\nBREAKING-CHANGE: y'), 'minor');
  });

  it('a revert of GitHub (Revert "…"): a patch', async () => {
    assert.equal(await releaseOf(REVERT), 'patch');
  });

  it('the highest of the commits of a merge', async () => {
    assert.equal(await releaseOf('chore: a', 'fix: b', MERGE), 'patch');
    assert.equal(await releaseOf('chore: a', 'feat: b', 'fix: c', MERGE), 'minor');
  });

  it('a merge commit alone, or commits of no format: no release', async () => {
    assert.equal(await releaseOf(MERGE), null);
    assert.equal(await releaseOf('Something', 'Presets browser as a window over the synth'), null);
    assert.equal(await releaseOf('feature: X', 'Fix: Y'), null);
  });

  it('the notes: a section of each type, a release of a chore alone too', async () => {
    const chores = await notesOf('0.1.1', 'chore(deps): Husky 9');
    assert.match(chores, /### Chores/);
    assert.match(chores, /\*\*deps:\*\* Husky 9/);
    const notes = await notesOf(
      '0.2.0',
      'feat(warp): Sync',
      'fix(fx): The delay at a Time of 0',
      'docs: The manual of the macros',
      'ci: A job of the commits'
    );
    for (const section of ['Features', 'Bug Fixes', 'Documentation', 'CI'])
      assert.match(notes, new RegExp(`### ${section}`));
    assert.match(
      notes,
      /\[0\.2\.0\]\(https:\/\/github\.com\/qvantor\/chisper\/compare\/v0\.1\.0\.\.\.v0\.2\.0\)/
    );
    // (the subject as it was written, its capital)
    assert.match(notes, /\*\*warp:\*\* Sync/);
  });

  it('every type has a section, none hidden', async () => {
    const types = [
      'feat',
      'fix',
      'perf',
      'revert',
      'refactor',
      'docs',
      'test',
      'build',
      'ci',
      'chore',
      'style',
    ];
    const notes = await notesOf('0.3.0', ...types.map((type) => `${type}: A ${type}`));
    for (const type of types) assert.match(notes, new RegExp(`\\* A ${type} \\(`));
  });
});

describe('commit format', { concurrency: true }, () => {
  for (const message of [
    'feat(warp): Sync, the frame of the slave reset at the wrap of the voice',
    'fix(fx): Delay, the bandpass a sample late',
    'chore: Husky',
    'feat(presets)!: A new schema',
    `fix: ${'x'.repeat(100 - 'fix: '.length)}`,
    MERGE,
    REVERT,
  ])
    it(`passes: ${message.split('\n')[0].slice(0, 60)}`, async () => {
      const { code, stdout } = await lint(message);
      assert.equal(code, 0, stdout);
    });

  for (const [message, rule] of [
    ['Something', 'type-empty'],
    ['feature(fx): Something', 'type-enum'],
    ['Fix(fx): Something', 'type-case'],
    ['fix(FX): Something', 'scope-case'],
    ['fix:', 'subject-empty'],
    [`fix: ${'x'.repeat(101 - 'fix: '.length)}`, 'header-max-length'],
  ])
    it(`refuses: ${message.slice(0, 40)} (${rule})`, async () => {
      const { code, stdout } = await lint(message);
      assert.equal(code, 1, stdout);
      assert.match(stdout, new RegExp(`\\[${rule}\\]`));
    });
});
