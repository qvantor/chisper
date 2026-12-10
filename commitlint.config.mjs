// The format of a commit (Conventional Commits): `type(scope): Subject`, one line of 100 characters at most. A
// commit-msg hook checks it (scripts/git-hooks/install.mjs), and so does the job `commits` of CI on the commits of a
// pull request.
// The types are those of config-conventional (feat, fix, perf, refactor, docs, test, build, ci, chore, style,
// revert); the scope is optional, in lower case (warp, fx, presets, track…); the subject may start with a capital
// (`feat(warp): Sync, the frame …`). The version of a release is worked out of them (release.config.mjs). The merge
// commits of GitHub and its `Revert "…"` are skipped by commitlint itself.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'subject-case': [0],
    // (config-conventional leaves the case of a scope free)
    'scope-case': [2, 'always', 'lower-case'],
    'header-max-length': [2, 'always', 100],
  },
};
