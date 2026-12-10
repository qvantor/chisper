// The hook of the format of a commit (install.mjs) in a repository of its own and its worktree: where it goes, which
// commits it checks
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { HOOK, install } from './install.mjs';

// its real path: git gives it so (/var of macOS is a link)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-hooks-')));
const main = join(root, 'main');
const worktree = join(root, 'worktree');
const hooks = join(main, '.git', 'hooks');
const hook = join(hooks, 'commit-msg');

// git of no config of the machine (its hooksPath, its templates)
const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
const commit = (cwd, message) =>
  spawnSync('git', ['commit', '--allow-empty', '-m', message], { cwd, env, encoding: 'utf8' });

// a commitlint that takes `type(scope): Subject` alone
const fakeCommitlint = (cwd) => {
  mkdirSync(join(cwd, 'node_modules', '.bin'), { recursive: true });
  const bin = join(cwd, 'node_modules', '.bin', 'commitlint');
  writeFileSync(bin, '#!/bin/sh\n[ "$1" = --edit ] && grep -qE \'^[a-z]+(\\([a-z-]+\\))?: \' "$2"\n');
  chmodSync(bin, 0o755);
};

before(() => {
  writeFileSync(join(root, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'commit', '-q', '--allow-empty', '-m', 'Init');
  git(main, 'worktree', 'add', '-q', '-b', 'branch', worktree);
  // what git lfs install writes there
  writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\ngit lfs pre-push "$@"\n');
});

after(() => rmSync(root, { recursive: true, force: true }));

describe('the commit-msg hook', () => {
  it('goes into the hooks of the repository from a worktree, beside those of Git LFS, with no core.hooksPath', () => {
    assert.equal(install(worktree), hook);
    assert.equal(readFileSync(hook, 'utf8'), HOOK);
    assert.equal(readFileSync(join(hooks, 'pre-push'), 'utf8'), '#!/bin/sh\ngit lfs pre-push "$@"\n');
    assert.equal(spawnSync('git', ['config', 'core.hooksPath'], { cwd: worktree, env }).status, 1);
    assert.equal(install(main), hook);
    assert.equal(readFileSync(hook, 'utf8'), HOOK);
  });

  it('leaves a commit-msg of another as it is', () => {
    writeFileSync(hook, '#!/bin/sh\nexit 0\n');
    assert.match(install(worktree), /is not ours/);
    assert.equal(readFileSync(hook, 'utf8'), '#!/bin/sh\nexit 0\n');
    rmSync(hook);
    assert.equal(install(worktree), hook);
  });

  it('lets a branch without the format commit as it did', () => {
    assert.equal(commit(worktree, 'Something').status, 0);
  });

  it('checks a commit of a worktree with the format by its commitlint', () => {
    writeFileSync(join(worktree, 'commitlint.config.mjs'), 'export default {};\n');
    const unchecked = commit(worktree, 'Something');
    assert.equal(unchecked.status, 0);
    assert.match(unchecked.stderr, /no commitlint in this worktree/);
    fakeCommitlint(worktree);
    assert.notEqual(commit(worktree, 'Something').status, 0);
    assert.equal(commit(worktree, 'fix(fx): Something').status, 0);
    assert.equal(git(worktree, 'log', '-1', '--format=%s'), 'fix(fx): Something');
  });

  it('checks the commits of every worktree of the repository, the main one too', () => {
    writeFileSync(join(main, 'commitlint.config.mjs'), 'export default {};\n');
    fakeCommitlint(main);
    assert.notEqual(commit(main, 'Something').status, 0);
    assert.equal(commit(main, 'feat: Something').status, 0);
  });

  it('installs nothing out of a repository', () => {
    const outside = mkdtempSync(join(tmpdir(), 'no-git-'));
    try {
      assert.match(install(outside), /not in a git repository/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
