// The releases of Chisper (semantic-release, run by .github/workflows/release.yml on every push to main): the
// version worked out of the commits since the last tag `v*` (Conventional Commits, commitlint.config.mjs), the tag
// put on the commit pushed (the merge commit of a pull request) and a GitHub Release with its notes. Nothing is
// published nor committed (no @semantic-release/npm or /git): `version` of package.json stays 0.0.0. The build of
// Netlify finds the tag of its commit (scripts/release/resolve.mjs): the version the synth shows in Settings and
// the release of PostHog.

// every type has a section of the notes, none hidden: a release of a `chore` alone has notes too
const TYPES = [
  { type: 'feat', section: 'Features' },
  { type: 'fix', section: 'Bug Fixes' },
  { type: 'perf', section: 'Performance' },
  { type: 'revert', section: 'Reverts' },
  { type: 'refactor', section: 'Refactoring' },
  { type: 'docs', section: 'Documentation' },
  { type: 'test', section: 'Tests' },
  { type: 'build', section: 'Build' },
  { type: 'ci', section: 'CI' },
  { type: 'chore', section: 'Chores' },
  { type: 'style', section: 'Style' },
];

// a commit that matches a rule of these is not matched against the default rules, the highest level of those it
// matches is its own (the strings are micromatch); so every merge with a commit of the format is at least a patch,
// a `feat` a minor. In 0.x a breaking change (`feat!:`, BREAKING CHANGE) is a minor too: 1.0.0 only on purpose
// (`release: 'major'` in the rule of `breaking`)
const RELEASE_RULES = [
  { breaking: true, release: 'minor' },
  { revert: true, release: 'patch' },
  { type: 'feat', release: 'minor' },
  { type: '{fix,perf,refactor,docs,test,build,ci,chore,style,revert}', release: 'patch' },
];

export default {
  branches: ['main'],
  tagFormat: 'v${version}',
  plugins: [
    // (the preset conventionalcommits: `!` in a header is a breaking change)
    ['@semantic-release/commit-analyzer', { preset: 'conventionalcommits', releaseRules: RELEASE_RULES }],
    [
      '@semantic-release/release-notes-generator',
      { preset: 'conventionalcommits', presetConfig: { types: TYPES } },
    ],
    // a tag and a release alone: no comment and no label in pull requests and issues (`contents: write` is enough)
    [
      '@semantic-release/github',
      { successCommentCondition: false, failCommentCondition: false, releasedLabels: false },
    ],
  ],
};
