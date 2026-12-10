// The hook of the format of a commit (commitlint.config.mjs), installed by `prepare` at an `npm ci`: a commit-msg in
// the hooks of the repository, the ones every worktree runs, beside those Git LFS wrote there. Not core.hooksPath: it
// is in the config the worktrees share, and a worktree of a branch without the folder it names ran no hook at all,
// those of Git LFS neither. The hook checks a commit only where the branch has the format (commitlint.config.mjs)
// and its `npm ci` (commitlint): a branch before it commits as it did.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = '# chisper: scripts/git-hooks/install.mjs';

// git runs a hook at the top of the worktree of the commit
export const HOOK = `#!/bin/sh
${MARK}
[ -f commitlint.config.mjs ] || exit 0
if [ ! -x node_modules/.bin/commitlint ]; then
  echo >&2 "commit-msg: no commitlint in this worktree (npm ci): the format of the commit is not checked"
  exit 0
fi
exec node_modules/.bin/commitlint --edit "$1"
`;

// where the hook went, or why it did not
export const install = (cwd = process.cwd()) => {
  let common;
  try {
    common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'not in a git repository: no hook';
  }
  const hooks = join(common, 'hooks');
  const file = join(hooks, 'commit-msg');
  if (existsSync(file) && !readFileSync(file, 'utf8').includes(MARK))
    return `${file} is not ours: left as it is`;
  mkdirSync(hooks, { recursive: true });
  writeFileSync(file, HOOK);
  chmodSync(file, 0o755);
  return file;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`commit-msg: ${install()}`);
