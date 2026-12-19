# CLAUDE.md

Guidance for Claude Code in this repository. Details of behavior live in the code and its specs; this file keeps
what is needed to find your way and what is easy to break.

## Project

Chisper is an experimental browser wavetable synth (TypeScript + Web Audio API, React 19). Nx 24 monorepo:

- `apps/chisper` — the synth; `apps/site` — promo pages (Astro, static, en/es/de).
- `libs/math`, `libs/rxjs-react`, `libs/ui-kit`, `libs/preset-schema` — imported as `@chisper/*` (aliases in
  `tsconfig.base.json`).
- `netlify/` — Functions v2 (presets, usage, clips, bucket lists) and their specs; Postgres for presets and clips
  (`db/migrations/`, applied manually, in order; a change of the preset schema has no file there: the presets are
  rewritten by `scripts/presets/rehash.mjs`, a dry run unless `--apply`).
- `dsp/` — the DSP of the audio worklet in Rust → wasm32 (one core, `engine`: the oscillator into the chain).

Deployed to Netlify at chisper.qvantor.org (`waveform.qvantor.org` is an old alias that `netlify.toml` redirects).

## Tooling

- Nx inferred tasks only (`plugins` of `nx.json`: `@nx/webpack`, `@nx/jest`, `@nx/eslint`); `project.json` only
  overrides. Plain webpack config in `apps/chisper/webpack.config.js`.
- TypeScript 6 (`moduleResolution: bundler`, no `baseUrl`), ESLint 9 flat config (`import/order` is an error),
  Prettier 3 (single quotes, JSX single quotes, width 110, `trailingComma: es5`).
- Jest 30 on jsdom 26: computed colors are `rgb(…)` (`cssColor` of `@chisper/ui-kit/test-utils`);
  `window.location` can't be replaced.
- styled-components 6 (`import { styled }`): style props must be transient (`$size`), others reach the DOM.
- antd 6, react-query 5, zod 4: an object default is `.prefault`, not `.default` (that would change preset hashes;
  `preset-hash-goldens.spec.ts` holds them).
- Commits: Conventional Commits, `type(scope): Subject` (`commitlint.config.mjs`: the types of config-conventional,
  `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `ci`, `chore`, `style`, `revert`; a scope optional, in
  lower case: `warp`, `fx`, `presets`, `track`…; a capital allowed; the header ≤ 100). A hook checks it (a commit-msg in
  `.git/hooks`, the hooks of every worktree, beside those of Git LFS: `scripts/git-hooks/install.mjs`, run by `prepare`
  at an `npm ci`; no `core.hooksPath`: the worktrees share the config, a branch without its folder ran no hook, Git LFS
  neither; a worktree without `commitlint.config.mjs` or its `npm ci` commits unchecked), the job `commits` of CI on a
  pull request (the required check of main). The version of a release is worked out of them (below, Releases).
- Not upgraded on purpose: TypeScript 7 (no JS API for typescript-eslint/ts-jest/Nx), ESLint 10, Babel 8,
  `@types/node` 26 (Node 24 of `.nvmrc`), webpack-dev-server 6.

## Commands

Dev and build:

- `npm start` — `netlify dev --filter chisper` (functions, :8888) + Nx dev server (https://localhost:4200 by the
  certificates of `.certs/`, else HTTP; proxies `/.netlify/*`, `/api/*`, `/auth/*` and `/files/*`). Needs
  `npm run certs` once (mkcert into `.certs/`; `mkcert -install` trusts the CA).
- `npm run client:start` — frontend only (lists of tables/noises and presets fail).
- `npm run build` — production build into `dist/apps/chisper` (wasm, minified worklets, the release of the build:
  in Netlify's production the version of the tag of its commit, `scripts/release/resolve.mjs`; the source maps of the
  bundles to PostHog in Netlify's production and removed everywhere: `scripts/analytics/sourcemaps.mjs`, then the
  site merged in and the lastmods of the sitemap dated against the live site: needs the network).
- `npm run build:perf` — build with the test hook `window.__chisperPerf` into `dist/apps/chisper-perf`.
- `npm run wasm` — the Rust core → `tmp/wasm/` (prod) and `tmp/wasm-perf/` (cargo feature `perf`, used by specs and
  `build:perf`); a `.wasm` there that is no core any more is removed. Flags: `--only=prod|perf`, `--watch`,
  `--sizes`, `--check-sizes`.
- `npm run worklets` — esbuild bundles of the worklet module (`engine`, wasm inlined) and the classic workers into
  `tmp/worklets/` (served as `assets/worklets/`).
- `npx nx dev site` (:4321: `/files/*` as on Netlify, the pages of the packs with the previews of the last dry run of
  `scripts/packs/pack.mjs` where the API has none yet: `dev-files.mjs`), `npx nx run site:verify` (build + HTML
  checks).

Checks:

- `npx nx test <project>` — `chisper`, `math`, `rxjs-react`, `ui-kit`, `preset-schema`, `netlify`. One file:
  `npx nx test rxjs-react rx-model.spec.tsx` (a Jest pattern; `--testFile` is ignored). Run from the root.
- The `chisper` specs load `tmp/wasm-perf/engine.wasm`: run `npm run wasm` after any change in `dsp/` (the bytes are an
  Nx input, so the cache follows).
- `UPDATE_GOLDENS=1 npx nx test chisper <module>-goldens.spec.ts` — re-record golden hashes
  (`dsp/goldens/<module>.json`). A change of sound is always an explicit golden update.
- `npx nx lint <project>`, `npm run typecheck`, `npm run prettier:check` / `prettier:fix`, `npm run knip`,
  `npm run test:scripts` (`node --test` over `scripts/**/*.test.mjs`), `npm run commitlint` (the commits of the
  branch from `origin/main`).
- `npm run dsp:check` — `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, `cargo test`, size budgets.
- `npm run precheck` — everything CI (`.github/workflows/ci.yml`) runs. `nightly.yml` runs fuzzers × 250
  (`FUZZ_SCALE`) in 8 jobs, each the seeds of its shard (`FUZZ_SHARD=k/n`, `fuzzSeeds` of `test-utils/parity.ts`:
  a new fuzzer loops over them), and jsmath against Node.

Manual benches and stands (Playwright isn't a dependency: `npx -y -p playwright@1.50.1 node <script>`):

- `scripts/bench-perf/run.mjs [--against=<ref>] [--only=…]` — perf suite (`scripts/bench-perf/README.md`).
  Regressions are judged only in an A/B run with `--against` (sessions differ by ~10%).
- `scripts/bench-osc/run.mjs` — the oscillator vs a native `OscillatorNode` (README in its folder).
- `node scripts/distortion-fit/fit.mjs` — the laws of the modes of the distortion out of `distortion-modes.json`.
- `scripts/wasm-browsers/run.mjs` — bit parity of the wasm core in browsers vs Node (the chain alone on an input, the
  voices apart, the whole node); `app.mjs` — the app in each browser (sound, no glitches, no paints over the LFOs).
- `node scripts/null-test/run.mjs --against=<ref> [--only=…] [--limit=<dB>]` — the scenes of the browser parity
  rendered by the cores of the tree and of `<ref>`, their difference in dB under the signal (a half of the engine
  against the core `<ref>` has it in, `chain.wasm` or `wavetable-osc.wasm` before the engine; a scene of a core
  `<ref>` has not, the chain: against the scene of that name as `<ref>` renders it, ours without the limiter; so are
  those of its chain of other kinds, of its voices of other options, the warp: `hasOscWarp`, of a mode of the warp
  it has not, `warps` of a scene, of a mode of the distortion it has not, `distortionModes`, with LFOs of another state, `LFO_STATE`, and through the soft clip of the master,
  `masterStage`).
- `node scripts/renders/run.mjs` — renders of the reference Audio Unit (macOS, `.env` `RENDERS_*`) into
  `dsp/measurements/*.json`, which the specs compare the engine with. An effect of its rack goes into its state
  (`state.mjs`), a signal of ours through it as a one-shot sample of its noise oscillator; renders of different
  samples never run at once (a block renders one sample after another, never back to one: a host has played the
  sample before it, twice alike) and each is rendered until two in a row agree (now and then one is of another
  state). An effect sleeps in a silence: a signal that reads its LFO keeps a quiet tone under it. Two runs at once
  (two checkouts, two sessions) play each other's samples or the init patch: a lock between them
  (a port of localhost, `LOCK_PORT` of `run.mjs`, freed with its run: a run waits for the other). A job may tell
  the host its tempo (`bpm`: what the Audio Unit syncs to; none is 120). `scripts/delay-fit/fit.mjs` reads the laws
  of the delay out of `delay.json`.
- `node scripts/noises/process.mjs` / `add.mjs` — noise samples from `assets/noises/manifest.json` into
  `tmp/noises/`. `upload.mjs` writes to the production bucket: dry run unless `--apply`, only when the user asks.
- `node scripts/wavetables/add.mjs <file> --category=<slug> --name=<Name>` — a new table of the library: checked,
  normalized (its peak at 0 dBFS, one gain a table; `normalize.mjs [--apply]`: the tables of `tmp/wavetables/` in
  place, never Basic Shapes, `AS_IS`), tagged into `tmp/wavetables/`, named in `assets/wavetables/manifest.json`
  (README in its folder: the rules of the names). `upload.mjs` puts the tables there and the `order.json` of the manifest into the bucket of the site: dry
  run unless `--apply`, only when the user asks.
- `node scripts/presets/retable.mjs --map=<file> [--apply]` — the presets of the database moved onto renamed tables
  (a map of old keys to new ones, never a file of the repository), then rehashed; a dry run unless `--apply`.
- `node scripts/packs/pack.mjs <slug>… | --all [--apply]` — the packs of `tmp/packs/<slug>.json` (not in git, beside
  their covers; `packFileSchema`: a row of sound effects may cut its sound out of its clip, `from`, `fade`, `fadeIn`)
  into the database of `DATABASE_URL`; a dry run unless `--apply`. Every row gets its preview (`previews.mjs`): the
  core of the tree built first, the clip rendered offline as Export WAV renders it (seed 1, the limiter), one gain up
  to −16 LUFS but never over −1 dBTP (`loudness.mjs`, BS.1770), mp3 48 kHz by ffmpeg (`FFMPEG`; to a file: the delay
  of the encoder in its header), decoded and checked (the rate, the loudness, the peak, the seam of a loop, a tail
  not cut); a row that fails stops the run. Kept in `tmp/packs/previews` by a hash of what made them (`listing.json`
  names them); the key `<preset id>-<16 hex of the sha of the mp3>.mp3` is never written twice. `--apply` in this
  order (`applyPacks`): the mp3 the bucket hasn't (`R2_PREVIEWS_BUCKET`), the database (the `preview_*` columns),
  the tags of the CDN (`packs`, `pack-<id>`, `preset-<id>`: `NETLIFY_SITE_ID`), the build of the site
  (`NETLIFY_BUILD_HOOK`); a database of this machine neither of the last two. `cover.mjs <picture> <slug>` makes a cover there; `upload.mjs` puts the covers into the bucket of
  `R2_PACKS_BUCKET`: dry run unless `--apply`, only when the user asks.

Env vars: `.env.example` (R2 buckets of tables and noises, `DATABASE_URL`, Turnstile, score thresholds, the
analytics: `NX_PUBLIC_ANALYTICS_KEY`, `NX_PUBLIC_RELEASE`: in production the version of the tag of the commit, else
from `COMMIT_REF` by `webpack.config.js`, the secrets of the source maps `POSTHOG_CLI_API_KEY`/`POSTHOG_CLI_PROJECT_ID`;
the accounts: `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `MAILTRAP_API_TOKEN`,
in the Production context of Netlify alone, none: no accounts). The client gets only `NX_PUBLIC_*` vars (inlined at
build time). A dev server never gets the `BETTER_AUTH_*` of a `.env` with a real `MAILTRAP_API_TOKEN`: a code would go
out as a real email.

## Rules that are easy to break

- **Deterministic DSP.** A core gives the same bits in every browser and in Node (`scripts/wasm-browsers/run.mjs`),
  so: no `mul_add`, no fast-math, no relaxed-simd, wasm-opt never with fast-math. The hot loops run in f32 lanes
  with their sums in an order of their own (`F32x4`/`U32x4` of `dsp-core/src/simd.rs`: FIRs of `fir.rs`, the
  rational `tanh4`, the lines of the reverb, the fixed-point phases of the oscillators, the filters of two voices,
  the bands and the detectors of the compressor, its `log2`/`exp2` of bits and polynomials: `compressor/src/math.rs`,
  the taps of the chorus); the native variant of a
  lane type does the same operations in the same order (cargo tests compute the bits of the wasm). Math per block
  goes through `dsp/jsmath` (`dsp/clippy.toml` disallows `f64::sin`, `exp`, `powf`, `max`, `min`, `mul_add`…).
  What stays in doubles and why: recursive filters at low frequencies (DC blocker, lowcut; the filter of a voice
  is a state variable filter, which holds a low cutoff in f32), the gain path of the limiter, the delays of the
  reverb lines, the filter of the chorus and the delays of its taps, the bandpass and the times of the delay, the
  bands of the EQ (state variable filters, both channels in lanes of doubles), the phase a voice keeps between spans
  (a whole number of 2^-52 of a cycle). A pass that reorders
  a loop (the chunks of the reverb, the voices filtered in pairs, the segments of the delay, the blocks a silent
  chain skips, the tone and the DC blocker of the distortion in one loop with the last FIR of its chain, the lines of
  its gains a block at rest writes not again) gives the bits of the plain order: its cargo test holds it to them (not the scan of the drifts of Sync,
  `sync_pass`: a segment cut elsewhere sums them in other groups of 4, within the f32 of the lanes).
  A state in f32 that decays is flushed to 0 when written (`F32x4::flush`: wasm has no
  flush-to-zero); a state in doubles that a channel silent alone leaves to decay while the other plays (the bands of
  the EQ, the bandpass of the delay) under `TINY_F64` at the end of a segment or every 32 samples (`F64x2::flush`); a sample in doubles
  that goes out as f32 under `TINY` (`F64x2::flush_under`: the out of the EQ). Nothing is worked out of a denormal: the audio thread of Chromium and Firefox takes them as 0, Node
  and WebKit don't (the mean square of a band of the compressor and its peak held are flushed at every sample; its cargo
  tests run the tail with the CPU flushing them). Any change of the bits is an explicit golden update, checked by the quality specs with their
  tolerances as they are and by `node scripts/null-test/run.mjs --against=<ref>` (the difference from a commit, dB
  under the signal). Goldens specs import `test-utils/js-math.ts` first.
- **`__PERF__`** (`src/globals.d.ts`) gates instrumentation: true only in the `perf` build and in specs. Any script
  that bundles app code with esbuild must `--define` it (an unset `NX_*` env var isn't a dead branch).
- **Worklet modules** must not import `@chisper/ui-kit`, `@chisper/preset-schema` (zod) or anything touching
  `window`/`document`. In hot JS loops don't chain per-sample calls returning doubles through closures or
  polymorphic sites (V8 boxes them): run each stage over the block in typed arrays.
- **Cores never allocate in a block**, only in constructors or when a buffer grows. Every core call restores the
  exported `__stack_pointer` (a trap leaves it moved; `instantiateCore` wraps the exports).
- **A static table read in lanes is aligned to a line** (`Phases` of `fir.rs`): an array of f32 is aligned to 4,
  and where the data before it grew a load of four of its lanes came across a page (16 KiB on Apple silicon): the
  same code of the limiter 45 % slower in one build than in the other.
- **Anything that moves every frame draws on a canvas**, never in the DOM (a changing svg `d` or a moved element
  repaints/relayouts the page in Chrome; `scripts/wasm-browsers/app.mjs` checks it).
- **Persisted state**: extend the model's `modelToSnap`/`applySnap` **and** `presetDataSchema` in
  `libs/preset-schema` (unknown keys are stripped silently). `applySnap` must handle falsy values (`!== undefined`)
  and missing keys mean defaults. A new field changes every preset hash: DB presets get it by
  `scripts/presets/rehash.mjs --apply` on production before the deploy, not legacy code, then `netlify api purgeCache`
  after it (the CDN holds the presets of before). An optional section that leaves out its defaults keeps the hashes
  (`mac`, the levels and the names of the macros: a level of 0 and an empty name are not written, an empty section is
  none).
- **Append-only indexes**: `TEMPO_DIVISIONS`, `DISTORTION_MODES` (raise `FX_PARAMS.distortion.mode.max`; `MODES`,
  `chain_of` and a row of `MAKEUP_TABLES` in the core), `EQ_TYPES`
  (raise `FX_PARAMS.eq.t1/t2.max`; `type_of` of `eq.rs`), `FX_FILTER_TYPES` (raise `FX_PARAMS.fxfilter.type.max`;
  `TYPES` of `fxfilter.rs`), the kinds of the chain (`FX_TYPES`, `FX_KINDS`, `units.rs`: a new effect goes last; its
  place in a chain by default is `FX_ORDER`), the knob ids of `targets.rs` / `VOICE_MODULES` (a new module goes last;
  `voice-modules.spec` holds them), `WARP_MODES` (the modes of `warp.rs` by their index; `warp-model.spec` holds the
  order), `MOD_SOURCES` (the index of a source in both cores: 0–2 ENV, 3 VELO, 4–7 LFO, 8–11 MACRO, 12 NOTE;
  `dsp-core/src/sources.rs` for both, `isLfoSource`/`isMacroSource` of `chain-params.ts`), `CHAIN_EVENT`
  (`SET_STAGE` 9 last; `CLIPPER` of `units.rs` is the kind after `LIMITER`, `UNIT.clipper`),
  the modes of an LFO (`LFO_MODES` of the schema: RETRIG 0, FREE 1, ENV 2 of `lfo.rs` and `lfo-curve.ts`), its
  shapes (`LFO_SHAPES`: `random`, S&H, last; the values of its state, `lfoStateValues`, a new one after the turns of
  the anchor).
- **Analytics** (`common/services/analytics.ts`: PostHog Cloud EU, its slim SDK bundled, through `ANALYTICS_PATH`
  rewritten by `netlify.toml`): `feature_used` only from what a user does (a handler of the UI or an action it calls,
  never a state set by `applySnap`, a preset, an undo or a restore: `analytics-features.spec`); a failure the user
  sees goes through `captureError` (a fingerprint of its own where its cause is of a closed list; a query names its
  load in `meta.load`: `app/query-client.ts` reports it once, after its retries, and so an answer of the API of a
  query: `queryGet` of `presets/services/api.ts`); `session_end` at every hide of the page, what came since the one
  before (a session's numbers are sums); nothing a user writes is sent (names of presets and files, searches, the
  messages of the API), nor where a link came from (`before_send` keeps of the URL its path, `preset` and `clip`, of
  the referrer its domain). Main thread only: a worklet module or a worker never imports it (a node tells what
  failed in its report: `EngineFaultReport`). Off without its key, in the perf build and the specs, out of
  production, on `*.netlify.app` and localhost. The errors of the server: `reportError` of `netlify/utils/report.ts`
  (an `$exception` by a fetch to the capture API of the EU, the same key read at run time, off out of the production
  context of a deploy and so in the specs, which mock it to see its calls; nothing of a user in it, `scrub`; a
  fingerprint `server:<fn>:…`, 5 in 10 minutes at most an instance): every 500 (`errorResponse`/`serverError` name
  their function), an email not sent (by its status) and the codes of the day (a warning at 80 %, an error at their
  end), Turnstile refusing our request, the sign-in with Google, a purge, a scheduled function (`scheduled`). The
  client tells what the server can't see: an answer with the code of the server, a sign-in that left no session.
- **Releases** (`release.config.mjs`, `.github/workflows/release.yml`): every push to main runs semantic-release:
  the version out of the commits since the last tag `v*` (a `feat` a minor, any other type a patch; in 0.x a breaking
  change, `!` or `BREAKING CHANGE`, a minor too: 1.0.0 only on purpose; a merge with no commit of the format none),
  the tag `v<version>` on the commit pushed (the merge commit) and its GitHub Release with the notes (a section of
  every type). No commit of a bot: `version` of `package.json` stays 0.0.0. CI is not waited for: the production
  build of Netlify finds the tag of its commit (`scripts/release/resolve.mjs`: `git ls-remote` of GitHub, its clone
  has no new tag, every 10 s up to 3 min, then the sha and a warning) and exports it as `NX_PUBLIC_RELEASE`: the
  version in Settings (`common/services/release.ts`, its link to the release; a sha to its commit, `dev` locally) and
  the release of PostHog (its events, its source maps). A tag is never moved nor deleted by hand: a release counts
  from the last one, a build finds its own by its commit. A pull request merges with a merge commit only: rebase
  merges are off (one tag for the N commits), squash merges too (the commit takes the title of the pull request,
  which commitlint does not check).
- **Netlify**: function specs live in `netlify/tests/`, never in `netlify/functions/` (every file there is
  deployed). Functions import `libs/preset-schema` by relative path (esbuild doesn't know the tsconfig aliases).
  Netlify doesn't typecheck functions: `npm run typecheck` does. `GET /api/presets/:id` is kept a day (and a minute
  stale) by the CDN under the tags `preset-<id>`/`clip-<id>` (`utils/cdn-cache.ts`): a new write that changes or
  deletes that answer purges its tag (`context.waitUntil(purgeTags(…))`, a scheduled function awaits it); presets
  changed by hand in the DB need `netlify api purgeCache`. The `config` of a function is read without running it:
  literals only, no name nor template (a deploy fails; `function-config.spec.ts`). The specs mock
  `utils/auth-instance.ts` (postgres.js reads `import.meta`); the Jest of `netlify` transforms `.cjs` too.
- **CSP** (`[[headers]]` of `netlify.toml`, every page of the synth and the site): no script in the markup and no
  handler of an attribute (a script of the site is a file: `scripts/covers.ts` in place of an `onerror`;
  `dist.test.mjs` checks every page as built), no eval (`zod-jitless.ts`, the first import of `main.tsx`: zod probes
  `new Function` as it builds a schema of an object), wasm by `'wasm-unsafe-eval'`. A new origin the browser loads
  from (a bucket, a font, a script, a frame) goes into it, else it is refused; so does a page that shows the synth in
  a frame (`frame-ancestors`: the catalog of Playtronica, synth.playtronica.com/waveform/, frames
  waveform.playtronica.com; `'none'` there left it blank). Google Analytics and the feedback
  button of Sleekplan are added by files of ours, `tags.ts` of the synth (`common/services`, on the live synth alone:
  `liveSite` of the analytics) and of the site (`scripts/tags.ts`, in `Head.astro`), the same ids (`dist.test.mjs`),
  never by a snippet of Netlify (inline: refused); the Privacy Policy tells them. The answers of the functions have
  headers of their own (`/auth/done`: a CSP of its own, its script a file).

## Specs

- App specs run on `standardized-audio-context-mock`. `test-setup.ts` adds an `AudioWorkletNode` stub (no
  AudioParams), a `Worker` stub (`test-utils/worker-stub.ts`) and a recording 2D canvas context
  (`installCanvasStub`: `drawn(canvas)`, `svgPath`). There's no global MessageChannel: `createSynthCore`
  (test-utils) gives the engine a stub channel; providers rendered without it see the engine `unsupported`.
- Voices are read from the events posted to the engine node: `voiceEvents(audioCtx, wavetables)`
  (`test-utils/voice-events.ts`), `wavetables.flush()` sends a task's events, `end(voice)`/`started(voice, …)`;
  what its chain is told: `chainPosts(chainNode(audioCtx))` (`test-utils/chain-node.ts`, the same node).
  `offline-engine.ts` renders the whole node on the real core (the voices through the chain; `limited: false`:
  without the limiter and its latency).
- antd under test gives every component the id `test-id`: the setup mocks its `useId` (`test-utils/rc-use-id.ts`).
  `ResizeObserver` is stubbed.
- Count `addModule` calls with `workletLoads` (the synth core adds `engine` itself, once).
- Presets specs without the synth pass `immediateSoundSwitch` of test-utils.
- MIDI Learn: `createMidiLearn()` (test-utils/models: the synth, the fx, a MIDI input and the model); a CC is
  `midi[0].$cc.next({ cc, value })` on fake timers (the interval), one of an input `midiMessage(input, 176, cc, v)`.
- What the app reports: `recordAnalytics()` (`test-utils/analytics.ts`: its events, its errors, `features()`); the
  SDK is mapped to `test-utils/posthog-mock.ts` (`analytics-sdk.spec` loads the real one by its file).
- Server specs: the DB is the fake `sql` tag of `netlify/tests/fake-sql.ts` (records queries, answers by regex).
- DSP specs: `<module>-dsp.spec.ts` (the core through its facade), `<module>-goldens.spec.ts` (golden scenarios and
  fuzzing, `test-utils/fuzz-signals.ts`; `engine-goldens`: the whole node); the crates have `cargo test` (lanes run
  as arrays off wasm).
- New features need good coverage (actions, audio wiring, snapshot round-trip incl. falsy values and defaults,
  schema, non-trivial UI): follow `filter.spec.ts`, `fx.spec.ts`.

## Architecture

### State: `rxModel` (libs/rxjs-react)

All app state and audio logic live in RxJS models, not React state:

```ts
const model = (deps) =>
  rxModel((initial) => ({ $foo: new PrimitiveBS(0), audioNode, ... }))  // BehaviorSubjects + Web Audio nodes
    .actions((model) => ({ setFoo: (v) => model.$foo.next(v) }))
    .subscriptions((model, actions) => [ ...rx subscriptions wiring state to audio... ])
    .plugins(urlSnapshotPlugin({ modelToSnap, applySnap }))
    .destroy((model) => { ... });

export const { ModelProvider: FooProvider, useModel: useFoo } = rxModelReact('fooModel', model);
```

- Builder calls return new immutable factories; `init` runs actions, subscriptions and plugin `onInit`; unmount runs
  `destroy`, unsubscribes and plugin `onStop`.
- `<FooProvider initial={...} {...deps}>` takes deps as other models' `[model, actions]` tuples; `useFoo()` returns
  `[model, actions]`. Components read observables with `useBehaviorSubject($x)` / `useObservable`. Helpers:
  `PrimitiveBS`, `ArrayBS`, `ObjectBS`; observables are `$`-prefixed.
- Provider order is dependency order (`apps/chisper/src/app/synth/index.tsx`): InputController → SynthCore →
  Transport → Envelopes → Lfo → Modulation → Oscillator1/2 → Noise → Sub → MidiController → Filter → Synth → Fx →
  SoundSwitch → Track → KeyboardController → Presets → MidiLearn.

### Audio graph (`synth/common/modules`)

- `synth-core.ts` owns the single `AudioContext` and the one worklet node of the sound (`synth/common/engine/`,
  core `dsp/engine`): `[the engine node: voices → fx slots → mute · master gain → limiter or soft clip] → output →
destination`.
  Every note plays in it (the filter is inside each voice) and everything after the notes too: the voices sum
  straight into the input of the chain inside the core, a block is one call of the core and only the output crosses
  to JS. Header analysers tap the output after the limiter and sleep when nothing sounds.
- The engine node (`engine-node.ts` on the main thread, `engine.worklet.ts` a thin wrapper of `engine-wasm.ts`, the
  facade a render on the main thread drives the same way): it loads the module `engine`, makes the node of what its
  clients are (the chain: its state; the wavetable engine: the worker of the store, the bend), tells them its status,
  what the node posts and when it is gone, and sends the LFOs once for the voices and the chain (the LFO model alone
  tells them, `lfos.take`; a half only says that it reads one, `lfos.use`: sent only while one of them does, a state
  only to the halves that do: `readers`) and the levels of the macros (`macros.set`, by the synth and the track: a
  message `macros`, a list of `levels`, `at`, `until` and `instantly`, a level `null` leaves its macro). Both halves
  have the same queue of them (`dsp-core/src/macros.rs`, not the events of the chain: they hold back no event, none
  holds them back; `Shared::set_macros`/`set_macros_until`, `osc_shared_macros_until`; `SET_MACROS` of the chain, its
  `b` the frame of `until`): levels from the first block at their frame (`dueFrame`), gliding 10 ms, none of now before
  one with a frame sent before it; with `until` a piece of an automation: from its frame, inside a block too (the
  block cut there), linearly from where its macro is to its level, there at `until`, its values from its start and
  the samples since (the same however the blocks are cut: the halves alike to the bit). A level of now takes its
  macro over (the pieces of it that wait are no more), a piece forgets those of its macros from its frame on (what is
  sent again is new from there). `QUEUE` entries (`MACRO_QUEUE`, in `chain_layout`); a node made again starts with
  the levels sent, never with a piece (`options.macros`; a scene's pieces: `options.automation`). `engine-messages.ts` is a node whoever runs it (the worklet, a render on the
  main thread, the parity in Node): the engine of its options (`createNodeEngine`), what a message tells it
  (`takeEngineMessage`; `stop` and `probe` are the node's), its meters (`createEngineMeters`). `engine_process` tells what there is to read after a block (voices that started or ended,
  stages that failed, bytes the store freed): a block with nothing to tell is one call. A trap is of the half it
  was in (`engine_fail`/`engine_resume`): a voice ends alone, an effect is dropped, a trap of the voices in no voice
  is a block without them (`MAX_SILENCED` such blocks in a row end the node as `broken` does), one of the chain in no stage ends the node (`broken`: both are 'failed', a retry makes a
  node of the state, `MAX_REMAKES` times at most). Options of the processor for the parity and the benches: `tap`
  (each voice apart, before the chain), `fed` (the chain alone on the input of the node), `unlimited`, `events`, `seed` (what a note draws at random:
  two renders alike); in
  the perf build a second output has the voices as the chain takes them while a probe listens (`tapVoices`).
- The chain (`synth/common/chain/`, core `dsp/chain`, a half of the engine): the effects, the master gain and the
  limiter. `chain.ts` (main thread) keeps its whole state and tells the node in messages only, no AudioParam
  (`ChainMessage` of `chain-params.ts`; an event may carry its time `at`, the node is made with the state in
  `processorOptions`); `chain-wasm.ts` is its facade (`takeChainMessage` of `engine-messages.ts`: a message as the
  worklet and a render take it). In the core (`chain.rs`): events queued by frame (one without a time is never
  taken before one with a time sent before it), a slot per effect in the order
  (`Law`: equal power, linear for the distortion and the EQ, the one of the echoes for the delay (measured: the wet
  gain sin²(mix · π / 2), the dry one 1 - wet²), inside for the chorus, the compressor and the filter; the dry signal late by
  the latency of the effect; gains glide 10 ms; a slot that is off is a wire and its effect forgotten once faded;
  a slot whose effect is late crosses between its input as it is and the late one as it starts and stops; one that
  sounds and leaves the order fades out where it is, the new order waits for it), the mute (with a time: its fade
  ends that long after it, however late the message comes) and the master gain, the limiter (`chain_new` without it for a render at another rate). A silent chain
  skips its slots (`Unit::rest`: the bits of rendering them; its routes are worked out at rest too, the knobs
  they move set before). A trap inside an effect (its block, a knob, a rest, its sound forgotten: every call of a unit)
  drops that effect alone (`work` in memory before the call, `chain_fail`/`chain_resume` from the `step` the block
  was at, an event that trapped taken again without the unit; the limiter: the master silent) and is told back
  (`status(stage)` 'failed'; `retryStage`: 'loading' until the node tells the unit is made, `remade`, or failed
  again); a trap that is in no stage ends the node (`broken`). What trapped is never freed: a stage, and a node
  after `broken`, is made again `MAX_REMAKES` times at most. The numbers of the ABI the wrapper has of its own (`chain-params.ts`)
  are held to the core by `chain-layout.spec.ts` (`chain_layout`/`chain_key` of the perf build: a new param is
  named in `key_names` of `units.rs` too). Until the module is ready the master is silent (no fallback); a failure
  shows a toast with Retry (`retryAudio`). `unit_*` of the same core is one effect alone (the specs, the benches).
- Latency (`synth/common/latency/`): `latencyHint` is chosen at context creation (a change reloads the page); only
  desktop Chromium honours it. Modes auto/low/normal (localStorage `latencyMode`); auto falls back to normal after
  dropouts (`playbackStats.underrunEvents`).
- Master limiter (core `dsp/limiter`, the last stage of the chain): stereo true-peak brickwall at −0.5 dBTP. The soft
  clip in its place (`dsp/chain/src/clipper.rs`, a choice of Settings: `$masterStage` of the synth core, localStorage
  `masterStage` of `master/master-stage.ts`, no preset; the latency of the limiter gone, 2.3 ms at 48 kHz): a sample
  under its knee (−3 dBFS) as it is, to the bit, over it the knee plus the room to the ceiling times a tanh (`tanh4`),
  no state, no oversampling (its aliases: `clipper-dsp.spec`); a group of four under the knee is copied. The mode is
  in the state of the chain (`masterStage`, `chain_new` of its `STAGE_CODE`) and an event (`SET_STAGE`): the output
  fades out 10 ms, the mode changes (the limiter back: forgotten, its lookahead of silence), fades in 10 ms
  (`fade_stage`, cold); a clear ends a switch on its way. The limiter stays allocated in both modes; its trap and its
  Retry are those of the last stage either way (`LIMITER_STAGE`). The export renders through the mode of the page
  (`RenderSound.masterStage`), headroom without either.
- FX (`synth/fx/`): effects are defined in `FX_REGISTRY` (`fx/effects/`) with params/ranges from `FX_PARAMS` of
  `libs/preset-schema`; a definition gives its params as the core takes them (`core()`: a knob in BPM at the tempo,
  the era of the reverb as the values of its stage; `CHAIN_KEYS` of `chain-params.ts` is their order in the crate).
  `createFxSlot` is what the fx model tells the chain of an effect (params, mix, whether it plays). The slots
  `FX_TYPES` (distortion, chorus, delay, compressor, reverb, eq, fxfilter), `FX_KINDS` of `chain-params.ts` mirrors it
  (it can't import the schema); the default order `FX_ORDER` (the filter after the distortion; a preset without an
  effect gets it before the first one that comes after it there: `normalizeFxOrder`). A new effect type = a registry entry + its preset schema + a `Unit` of `dsp/chain/src/units.rs`
  (no crate, bundle, facade or processor of its own), its kind last (`LIMITER` = `SLOTS` after it; a chain of
  another count of kinds is another ABI: the null test renders the scenes of the chain of a reference with its own
  facades). Reverb (16-line FDN), distortion (4× oversampled in two stages, the hard clip antialiased on top:
  `scripts/distortion-adaa/` holds the measurements and the tables), chorus, compressor, delay, EQ and filter are units of
  the chain core.
- Distortion (`dsp/distortion`, `distortion-modes.ts`): a chain of 4× a curve (`Chain` of `dsp-core/src/stereo.rs`:
  the soft clip, the hard clip, the tube; a fade between two modes runs both over one driven input, a third mode set
  during it waits for its end: `mode_next`). The clips keep
  the loudness of a note by a makeup gain (`MAKEUP_TABLES`). Tube is measured (`dsp/measurements/distortion-modes.json`,
  `--only=distortion-modes`, `distortion-measured.spec.ts`, the law found by `scripts/distortion-fit/fit.mjs`): the mode
  of a fresh distortion of the Audio Unit, a curve with no memory and no even part, x / (A + B·|x|) of the input before
  the drive, A = 2·(1 - q), B = 1.212·q, q = 0.989 of the travel of Drive (`tube_law`, `tubeLaw`: the knob 0..12 dB is a
  place on that travel; no drive half of the input, the top a gain of 33 dB under 0.83), in its own loop
  (`Chain::shape_tube`, `tube4`: a division a point; on the driven points A times the gain of the drive), its level the
  curve's own (a makeup of 0 dB: the reference's). Deliberate: no antialiasing on top of the 4× (its antiderivative
  has a logarithm; at the top of the drive a high note aliases as the reference's, which oversamples 4× too), the
  phases of its harmonics those of linear phase filters (the reference turns them: -32 degrees at 15 kHz). A mode
  whose curve reads the drive takes it in `shape(x, drive)` of `DistortionMode`; one of an even part needs nothing
  more (the DC blocker is after the curve). A block at rest works out no gain and writes no line of them again (`Kept`,
  `lines` of its buffers: the pows and the loop of the gains were a fifth of the effect); the tone, the level and the DC
  blocker go in one loop with the last FIR of a chain alone (`finish`, `Streams` of `stereo.rs`: each a recurrence, in
  passes of their own they waited for one another; the effect 40 % cheaper with both). The bits of the plain order:
  `a_block_renders_the_bits_of_the_plain_order`, `the_samples_of_the_streams_are_those_of_down`.
- Delay (`dsp/chain/src/delay.rs`, measured: `dsp/measurements/delay.json`, `delay-measured.spec.ts`; the knobs of
  the Audio Unit as ours: `delayOfAudioUnit` of `test-utils/delay-render.ts`): a line a channel, a bandpass (the
  cookbook's, its coefficients once a block) after each inside the feedback, what a line is fed back a sample late
  (an echo comes Time after the sound, then every Time + 1 sample). Normal: each line into itself. Ping-pong: the
  mono sum into the left line, its echoes into the right one, which gives them back as they are a Time later (no
  filter, no gain) and feeds the left line: the feedback once a round. Pan a channel of the echoes late. A Time
  that holds is whole samples (the nearest: no repeat loses highs to a read between two), an offset too; on its
  way or under a route a read is linear between two, a tape: its knob through the one-pole of the Audio Unit
  (`TIME_SMOOTHING`, 22.7 ms: measured, `lfo` of delay.json, LFO 1 on its times at 2 to 16 Hz) a sample, the routes
  of Time and Pan through the same one at the points of their lines (`SMOOTHED` of `modulation.rs`: exact over the
  line of the target between two, `smooth` of dsp-core; one gone is no more within `NEAR_SAMPLES` of 0), the two
  the one pole of their sum; `delay-measured.spec` holds the echoes under an LFO to its renders. A line is never
  read under 129 samples (`SHORTEST`: a segment of up to 128 reads before it writes). The bandpass runs two samples a
  step (`Kept`: the second of a pair by the outputs before the pair, counted from the first sample that sounds), a
  segment while nothing moves is one loop of four samples at once from the rings into them (`fused`), else the
  passes of the plain order: the same bits (cargo tests hold them to a sample after the other, however the blocks
  are cut). Its mix is the law of the echoes (`Law::Echoes`). Deliberate differences, measured and not ours: its
  channels have a time and an offset each (and the feedback of the longer one turned down to decay alike), its
  third mode (both channels through one line after the other), its level (4v² over the whole output), a read
  between two samples with its HQ off, a free time under 3 ms or over 0.4 s, a route on Time a share of the travel
  of its knob (ours seconds: its `law`, a curve, 25 samples off a line at the middle of 4 %); ours alone: Pan.
- Compressor (`dsp/compressor`, measured: `dsp/measurements/compressor.json`, `compressor-measured.spec.ts`): one
  band (the louder channel at every sample against the threshold, the reduction smoothed in dB) or three (LR4
  crossovers on state variable filters, the mean square of each band held and released, compressed down and up,
  the gains every `SPAN` samples). It mixes inside (`Law::Inside`: the slot passes the effect alone and gives it
  the mix as a param, its routes with the others; the level is of the compressed signal alone) and its meter is
  posted only while watched (`Unit::meter`, `chain.watch`); its knobs keep the laws of the Audio
  Unit (`thresh`, `gain`, `level` are knob positions, `compressor-params.ts` has their laws). Not done: its limiter
  at the top of the ratio.
- Chorus (`dsp/chorus`, measured: `dsp/measurements/chorus.json`, `chorus-measured.spec.ts`): four taps, two a
  channel, each a line of its own fed back into itself, moved by one triangle LFO (the taps of a channel half a cycle
  apart, the channels a quarter) through a pole of 20 ms; a state variable filter of two passes a sample after them,
  outside the feedback; the level of the wet signal alone, the mix inside by its own law (`Law::Inside`). In BPM a
  cycle of the LFO is a division (`chorusDivisions`): the main thread gives the core its Hz. A read of a group of four samples is `Rows::read4_line` (the shares of its samples in f32 from the
  first: not the bits of `read4`), a sample alone its lane of that four: how a block is cut changes no sample.
  Deliberate differences: its level is not of the dry signal, its LFO never stops in a silence, a tap keeps the
  highs the one of the Audio Unit loses over 12 kHz, its phase is not kept in a preset. Its screen
  (`chorus-screen.tsx`) draws the taps and drags their delays and the depth: the core tells its LFO and the knobs of
  the taps as it has them (its meter, posted as the one of the compressor is, only while watched:
  `meter-report.ts` in the worklet, `createFxMeter` on the main thread), between two posts the main thread moves
  the LFO on at its rate (`chorusTaps` of `chorus-params.ts` mirrors `targets` of the core).
- Reverb (`dsp/reverb`, measured: `dsp/measurements/reverb.json`, `reverb-measured.spec.ts`): the 16 lines of an
  FDN (each through an allpass, a low shelf at 300 Hz and a damping shelf of the first order), early reflections,
  input diffusion, the input stage of the eras. Not the algorithm of the Audio Unit: its laws where the knobs had
  no room for them. Size scales the reflections 0.3..1.5 and the lines as them up to the middle of the knob, to 6.1
  at its top (`size_factor`: the long lines of its Hall, a tail that starts late); the tail of longer lines is
  raised to be as loud (`tail_level`, 12 dB at most, given to the sound as it goes into the lines: a tail that
  rings keeps its level when a knob changes it); the low shelf of a pass is ±60 dB at most (`MAX_LOW_SHELF`: the
  lines of the top of Size at the shortest Decay lose hundreds of dB a pass, a shelf of as many in f32 had its
  poles on the unit circle or past it, a tail that grew or never drained); Damp over 8 kHz damps less, nothing at
  20 kHz (`hf_ratio`). A
  Hall of the Audio Unit maps to knobs of ours by `hallReverb` of `test-utils/hall-reverb.ts` (Size 25, 50, 75
  fitted on a chord of saws, its decay and dampings by the measured laws; its Wet by the equal power of the slot):
  the spectrum of the chord within 3 dB and its tail within 1.5 dB at Wet 30, 3.5 dB at Wet 60 (two renders of
  the Hall itself are 2 dB apart there: its echoes are sparse and modulated, ours dense). In a silence the reverb
  of the Audio Unit sleeps and woken by the signal it answers otherwise: the stand keeps a tone of 25 Hz under
  every sample. The passes of a block (`process`): the input stage a sample at a time in doubles, then four samples
  in the lanes (a tap of the reflections, a line: `Rows::read4_at`, the delay of the first of a group in doubles,
  the shares of the next three in f32) or four lines (the shelves of a quad, `transpose`); a sample alone is its
  lane of its group (the cargo test of the chunks). The TS tables of the chart: `reverb-decay.ts`. The built-in
  presets (`reverb-presets.ts`) are fitted to factory presets of the Audio Unit (`dsp/measurements/reverb-presets.json`,
  its 29 measured: `--only=reverb-presets`; `reverb-presets-measured.spec.ts` holds each to its counterpart, the
  nearest of its kind by the measures, not by the name): every knob but the depth on the energy of each octave over
  time, the width, the density and the first sound; their mix is ours (a factory preset is a touch under a track).
  Small room, Bright room and Vintage plate have none. The scenes and the measures of a response:
  `test-utils/reverb-scenes.ts`.
- EQ (`dsp/chain/src/eq.rs`, measured: `dsp/measurements/eq.json`, `eq-measured.spec.ts`; the laws found by
  `scripts/eq-fit/fit.mjs`): the one of the Audio Unit, two bands of the Audio EQ Cookbook (band 1 a low shelf, a peak
  or a highpass, band 2 a high shelf, a peak or a lowpass) as state variable filters in lanes of doubles. Its design
  is `eqDesign` of `libs/math/src/filter/eq.ts` too, the same operations (`eq-design.spec` holds them bit for bit
  through `chain_eq_design` of the perf build; the screen draws it). The frequency, resonance and gain are lines of the
  routes (the frequency in octaves: in Hz a jump of the knob took the band under 0 Hz): a band moving is designed every
  32 samples, its coefficients lines between; a band that renders nothing (a shelf or a peak at 0 dB, the gain of a
  pass) is not rendered. Its screen (`eq-screen.tsx`) draws on a canvas (`useLiveDraw`). Deliberate differences: its
  Mix (the reference has none), its knobs glide.
- FX Filter (`fxfilter` of the schema and the app, not `filter`: those are the routes of the filter of a voice;
  `dsp/chain/src/fxfilter.rs`, measured: `dsp/measurements/fxfilter.json`, `--only=fxfilter,fxfilter-routes`,
  `fxfilter-measured.spec.ts`): the FX Filter of the Audio Unit, its types of Normal (MG Low, Low, High 6..24, Band,
  Peak, Notch 12, 24: `FX_FILTER_TYPES`, the first 18 of `MODEL_FILTER_TYPES`), the filter of a voice on the sum (its
  responses, Drive and FAT are those of `filter-types.json`) with more droop of the highs (`fx_droop`: 18 dB at
  (f/fs)² = 1 a section, 32 a ladder; one 2-tap droop a filter, so over 12 kHz a type of two sections droops 1–2 dB
  less than the reference: deliberate). Its sections and spans are those of the voice (`model_spans`, below): at Pan
  50 the lanes of a voice alone, past it two filters mixed in the lanes (`LaneCoefs::mixed`: the left channel's in 0
  and 2, the right one's in 1 and 3; `spans::<true>`). Its laws: the cutoff in Hz (the knob of the reference the note
  136.8 v, 8.176 Hz..22.05 kHz; a route in octaves of that travel, as the reference's of 136.8 semitones), Pan the
  cutoff of the left channel up and of the right one down by 32 x³ semitones (x = (50 - Pan) / 50), the level 4 v² of
  the filtered signal alone (the reference's of the dry signal too: deliberate, as the chorus), the mix inside (`Law::Inside`: wet sin²(π mix / 2), dry 1 - wet², no latency), a fresh
  one MG Low 6 at 425 Hz all wet. The knobs glide 3.3 ms (the voice's), the cutoff in octaves; the cutoff, Res, Drive,
  Var and Pan are lines of the routes read at the end of each span (32 samples, the points of the lines), the level and
  the mix once a block; a change of type crossfades 10 ms (one during a fade waits). Its screen (`fxfilter-screen.tsx`:
  the response of each channel, `fxFilterDesign` of math, on a canvas; a grip dragged across for the cutoff and up
  and down for the resonance) and its type browser by category. In the URL snapshot a type no one has is the default
  one (`index` of `ParamRange`).
- Without AudioWorklet or wasm SIMD, or when the module of the engine fails, no effect and no sound; until `ready`
  nothing plays. One effect failing in the core leaves the others playing.
- Knob modulation of the effects is in the core (`dsp/chain/src/modulation.rs`; the envelopes and the LFOs of the
  last note, `dsp-core/src/{envelope,lfo}.rs` as the voices run them, its VELO and NOTE levels as they are, worked out once for the chain and only while
  a route moves a knob of an effect that plays): a knob of a unit one value a block, the knobs of the delay, the
  frequencies, resonances and gains of the EQ and the mix of a slot as lines, an offset a sample added to the knob as
  it glides (of a frequency of the EQ in octaves). The macros move knobs without a note too (and the knobs of its
  LFOs: without a note only the routes of a macro move them; a free runner adds nothing of a Rate moved before its
  first point, `lfo.rs` and `createLfoRunner` alike). The fx model sends the routes of the
  effects that play as targets of the core (`chainRoutes`), the note and the LFO states only while a route reads
  them; `fx-modulation.ts` keeps the same sums on the main thread for the marks of the knobs and the charts.

### Oscillators and voices (`synth/common/wavetable`, `dsp/wavetable-osc`)

- No native fallback: without AudioWorklet, Worker, MessageChannel or wasm SIMD the synth doesn't play and says why
  (`OscillatorStatus`).
- `wavetable-engine.ts` (one per context, in the engine node): `$status`, `retry`; a worker (`wavetable.worker.ts` →
  `wavetable-builder.ts`, builds mip levels, `wavetable-mipmap.ts`) and a MessageChannel between the worker and the
  store of the node (the store is the worklet module's: it outlives a node). An error of the worker fails the node. Tables arrive in chunks; each version is
  `sending`/`stored`/`refused`/`failed` in `$tables`; versions only grow.
- `createVoice(options, values)` gives a `VoiceHandle` whose params mimic AudioParam calls; each call is an event
  of the engine node, a task's events go in one message (by a microtask). The node reports `started`/`ended`.
  A trap in a voice (as it renders or as its filter finishes its block; those filtered together all end)
  ends only that voice.
- The core (`dsp/wavetable-osc/src`): `scope.rs` (the voices of a node, filtered in pairs; up to four wide ones,
  `interleaves` of `filter.rs`, two pairs in one loop), `voice.rs`, `source.rs` (oscillators, noise and sub as
  slots of the trait `Source`, summed in that order), `timeline.rs` (AudioParam semantics),
  `envelope.rs`, `lfo.rs`, `modulation.rs` (routes), `filter.rs`, `velocity.rs`, `noise.rs`, `sub.rs`, `store.rs`,
  `shared.rs` (phrases, LFOs, the phase of the last sub for Contiguous, the macros: rendered once a block, the levels
  that wait for their frames, `macro_epochs`, one a macro, wake the routes of the voices that read it), `targets.rs`
  (knob ids), `warp.rs`. Options/messages: `voice-options.ts`, params: `wavetable-osc-params.ts`.
- A voice at a gain of exactly 0 (the side a Pan of its oscillator at its end leaves silent, a Gain of 0, a sub at a
  level of 0) is not rendered: each loop of `voice.rs` (`render11`, `render21*`, `render22*`, `render11_mapped`,
  `render_local_warped`) returns at once the phase it would step to (`fixed_end` of the loops in fixed point,
  `stepped_end` of those in doubles), the same bits; a loop that steps its phase otherwise changes its early return
  too (`a_loop_at_a_gain_of_0_adds_nothing_and_steps_its_phase_as_it_renders`). In the mixes of an oscillator (no
  width) that side is `Channels::A(Some(side))`.
- The sub (`sub.rs`): one voice, its own loop (the levels read as an oscillator reads them, `render11`/
  `render21_same` of `voice.rs`, kept out of `Voice::process`: `NO_INLINE` of `scripts/wasm.mjs`). Its shapes are
  tables of one frame `sub:<shape>` (`sub-shapes.ts`: measured spectra), the Sine is the sine of the store.
- The Warp of an oscillator (`warp.rs`, measured: `dsp/measurements/warp.json`, `warp-measured.spec.ts`): a map of
  the phase each sample reads its frame at, by the mode (`WARP_MODES`: Off, Bend +, Bend -, Bend +/-, PWM, Quantize,
  Sync) and the knob. The bends a Möbius map of each half (a = 0.8k, -0.8k, 0.8(1 - 2k)), PWM φ / (1 - k) then phase 0 (its
  first sample held, an offset at 1 as the reference keeps: the mean of a cosine, `dc` of the spectra), Quantize
  round(φN)/N, N = 2 + 1022 (1 - k)⁵ steps a cycle (`quantizeSteps`, `steps` of warp.json; off at 0, its param 1/N),
  each step read at its middle, the last one past N wraps, on the levels of its pitch. A jump of its steps between
  two samples is smoothed (`quantize_phases`: the phases of a segment and of `EXT` = 2 samples either side, and
  whether a step jumps among them: none, the reads straight into the output, the bits of the map; else
  `smooth_steps`: a jump at the centroid of the edges between two samples, a step 1, the wrap N - K, a blep of two
  samples there, the taps of `SHARPEN` on what it changed, faded out from 3 to 6 edges a sample either way (by
  |d|: an N that falls from a knob at 0 fades it out as one that rises): a saw at C6/C7 aliases no worse than the
  reference, its naive steps 6 to 17 dB worse; a still knob whose steps go over 6 a
  sample by `FADED` all the span none, under `SPARSE` edges a sample its groups with none skipped, under `WINDOWS`
  smoothed in windows around its edges, the values between them added as they are (`smooth_windows`), the same bits:
  `voice u8 warp quantize …` of the perf suite; `render_table_quantized`, a still voice on
  its mix too, no warped mix of it, `render_levels_quantized` directly, the reads before, in and after the segment
  each from the lines at its start, those either side of it as the segments there play them (the share of the next
  level held within 0..1, the frame of a fade before it begins alone; the first segment of a note, `onset`: the
  samples before it hold its first one,
  stepped back from phase 0 they were in the last step, a wrap smoothed into its first sample: a click): a sample with
  no jump within two of it the bits of the plain read; the chart draws the steps unsmoothed). Sync frac(kφ), k = 1 +
  15x³ (`syncRatio` of warp.json, its param k), restarted at the wrap of the voice (the reference at 1×: its reset a
  jump, as ours; its default quality oversamples and rings there), a running slave as the reference's: its knob and
  routes as they are, no one-pole (`warp::smoothed`, `syncMoving`: a slave running at the ratio of each sample fits
  its renders, a map of the knob through a one-pole of any time 4 orders worse; the fit doesn't tell the k of a sample
  from the k of the one before), a slave whose k moves steps by the k of the sample before (w = kφ - D, D of each
  voice, `Osc.drifts`, summing φ·Δk until the voice wraps, then 0; whether the first sample of a segment wraps by the
  phase of the last one before it as its lanes played it, `Osc.sync_lasts`, `lane_at`, not by the step of its segment
  (a pitch that steps at the edge of a block) nor from the phase of the doubles the segment starts at (a moving pitch
  a few hundred 2^-32 off its lanes: a wrap between two segments missed); the ratio of the last sample, `sync_k`, for
  the next
  block: `sync_block`; the drifts of a span in f32 lanes, a segmented scan, `sync_pass`, its own wrapper,
  `sync_phases`, and its own instance of the loop of warped voices, `render_voices_warped::<true, false>`: the other modes
  pay nothing of it; a cargo test holds it to the
  recurrence in doubles sample by sample, another to the same bits in blocks of 128, 64 and 32 under a knob stepped
  by events; a segment cut elsewhere sums its drifts in other groups of 4: within the f32 of the lanes). A silent
  table restarts its slaves as a note does (no drift, no step of the ratio: a version that sounds after it plays the
  map of its knob), a version that fades out into a silent one keeps them running (`sync_keeps`). A still k and no drift
  is the lanes of PWM at k with no edge (`pwm_pass` with top ∞, `render11_mapped` too); its levels those of k·f
  (3·log2 k up, `wrap_levels`), no top: past the top level that sounds into the silent one (a note past the nyquist at
  its ratio is silent); it plays the mixes of those levels through its map (no warped mix: a mix of the cycle would
  smooth its reset over a sample of the table; the mixes within -137 dB of the read directly), while a slave drifts
  too (a mix is of the levels of k·f alone, read through the phases of its drift; not in one loop with its map,
  `render11_mapped`: `SyncLine::drifts`, a map at k = 1 too). A mode into Sync starts with no drift; a crossfade from
  Sync reads the knob as the mode it leaves. The phase a
  voice keeps is never warped: `warp_phases` steps the phases of a segment as `Phases` does and writes them through
  the map into `scratch.phases` (u32, 0.32; a division a sample in f32 lanes, its param a line over the segment, a
  kernel of a still param and one of a moving one; the line of PWM is of its edge 1 - k, each phase over it:
  `line_param`, its slope is not linear in the knob), the read loops `render*_warped` take them from there, one loop a
  shape (not a mode). A table (a mix, a level alone) under a still map is read in one loop, the map and the read
  (`render11_mapped`: the bits of the two passes, the lanes of `warp.rs` both run). A neutral knob (Off, the bends at a = 0, PWM, Quantize and Sync at 0, Sync with no drift) takes the loops of no warp: the same bits,
  and no work while the mode is Off. The pitch of PWM reads the levels of its slope at the wrap of the frame
  (`wrap_levels`), never past the top level that sounds; levels that jump over more than one in a segment (a knob
  moving fast near the top of PWM) are cut at its samples where they leave a crossfade (`level_cut`), a frame that
  fades in there with them, a voice that glides from its mix there at the x of its glide. Bend + reads
  the levels of its pitch (it stretches the wrap: up for its steepest slope a saw at C0 lost its harmonics over 18).
  A bend of a < 0 (Bend -, Bend +/- over 0.5) reads its levels sample by sample (`local_phases`, measured: `notes` of
  warp.json, a ramp at D2 and D4): its pitch up by 3·log2 of the slope of the map there, down by 3.5 at most where it
  stretches the frame (the reference keeps a stretched jump as bright), over a floor that rises to the levels of the
  wrap as the pitch has 64 to 24 harmonics (a level a sample of so few aliased 12 dB over the reference at C7); two
  levels a segment, each sample at its share between them (`scratch.shares` next to the phases,
  `render_local_warped`; the log2 a cubic of the bits, `log2_coarse`), no mixes while anything moves. A still voice
  of it (a steady block: its pitch, position, version and knob still: `Mixing::Warped`) plays a warped mix of its own:
  its cycle rendered once that way at the phases of a table, unwarped (`build_warped_mix`, as long as the level of its
  pitch: read linearly it is the voice read directly within 59 to 61 dB of its peak at the jump of a saw, 52 at the
  steepest wrap, at low notes on levels of 4096 samples 44 to 59 dB, a droop over 15 kHz; a table twice as long cost
  twice the builds: a chord struck again every 107 ms paid 14 % for them, not 6 %; its passes over half the cycle,
  the rest their mirrors, the bend symmetric to the bit: `render_warped_cycle`; `WARPED_COST` a sample in the
  budget of the builds; what of a cycle is of no pitch, its phases, its frame read on the two levels and the levels of
  its slopes, is kept for the voices of a unison and a note struck again: `WarpedCycle` of `shared.rs`, two, their room
  allocated with the buffers of the block, by the
  serial of the version of the table, a, the length and the levels; a mix of it is the bits of one rendered alone, its
  cost in the budget `KEPT_COST`, not that of a fill: the voices of a unison are on their mixes blocks sooner, a chord
  of unisons struck again took 36 % less), read as a mix by `render11`, from and to the levels read directly at once (the same levels:
  no step). Its key is the mode, a and the x of its pitch (`MixKey` of w `WARPED`, the rest in `Osc.warps`: the keys
  the blocks copy stay small): no reach, a mix of no warp never plays for it nor it for one; another key reads directly
  until it is built again. Mix tables play under a warp whose levels stay. A new mode on a note crossfades as a new version does (`next` of the same entry,
  `next_mode`; one waits for the other), its mixes kept. The knob a `knobs` event of `warp` (both oscillators, at
  once), its routes `warp1`/`warp2` read at the points (`sparse`), sent only while its mode is on (`voiceRoutes`);
  the maps of every mode but Sync read the knob with its routes through a one-pole of 11.3 ms (`warp::SMOOTHING`, as
  the reference follows an LFO on it: `smooth`, exact over the line of the knob between two points; a note, or a mode
  after Off, starts at its knob), still again once within 1e-7 of a still knob (one segment, the mixes).
  `libs/math/src/oscillator/warp.ts` is the same map in f32 for the chart (`warp-model.spec`: bit for bit through
  `osc_warp` of the perf build, its `warpSmoothing` too: the chart draws the routes through that one-pole, `smoothing`
  of `useLiveDraw`, none of Sync).
  Deliberate: Bend + at C6/C7 aliases up to 30 dB over the reference (it renders the warp oversampled; at C7 none
  reaches −70 dB: the kinks of the maps alias whatever level is read), and of a frame that jumps at its wrap Bend +
  (Bend +/- under 0.5) is duller than it over 4.6 kHz at D2 (up to 24 dB a third of an octave: the stretched wrap
  reads the levels of its pitch); a bend of a < 0 on a ramp at 0.9 and 1 is within 8 dB a third of an octave of it
  (its harmonics a comb from 5 kHz on); Quantize: its knob through the one-pole of every mode (the steps of the
  reference under an automation fit one of 13.8 ms, `quantizeMoving`), a third of an octave within 5 dB of it to
  16 kHz, at D2 at 0.3 the one at 6 kHz up to 7 dB under it (its steps fold the top harmonics of the levels of the
  pitch into the middle, and those roll off the top third of an octave), its smoothing up to 1.2 dB more off 15 kHz
  than the naive steps; Sync: the reference at 1× silences a note whose k·f is over 8 to 15 kHz, ours plays it up to
  the nyquist; it resets half a sample before the wrap of the note (at a whole ratio a floor of the harmonics of the
  note at -53 dB and under, ours none); a third of an octave within 1 dB of it to 10 kHz, at 0.5 the top third 5 to
  7 dB over it; it aliases no worse than it at 1×.
- PD of the other oscillator (`pd-osc`, the mode 7 of `WARP_MODES`; PD (OSC 2) of OSC 1, PD (OSC 1) of OSC 2:
  `labelOf` of `warp-mode.tsx`, the menu and MIDI Learn; measured: `pd*` of warp.json, the end of
  `warp-measured.spec.ts`): w = φ + D·(1 + PD_GAIN·m), D = 8k⁴ cycles (`pd_depth`), m the sample of the voice v mod
  its count of the other oscillator as it plays before its level, its pan and its blend (its own warp, its pitch); a
  carrier at no detune keeps its unison while the other plays more than one voice, at a knob of 0 too (the reference
  keeps it at every depth; `cut_unisons`). The other renders
  first into taps of its own at a gain of 1 (`render_osc` of `Pd::Taps`, `scratch.taps`; its versions crossfaded
  there; a warp of it through an instance of the loop of warped voices of its own, `render_voices_warped::<false, true>`:
  the arms of the taps cost the others 1 to 2 %), its sound into the voice in the order of the bus (`mix_taps`: OSC 1 before OSC 2); this one
  through `render_voices_pd` (`pd_phases`: the levels of each sample by the step of its phase, under it by `pd_lead` of
  the depth, a sixth of an octave from a quarter of the knob: at C7 the reference at 1× aliased less without it; read
  as a bend of a < 0 reads them, `render_pd_warped`), no mixes while it sounds, its depth through a one-pole of its own
  on D (`PD_SMOOTHING`, 10.5 ms: the reference smooths the depth, not the knob), its segments on the grid of the node
  (its knob read between the points of its routes as a line: they are worked out at a, a + 32… alone, `sparse`;
  that read and the depth calls of their own, `pd_start`, `pd_levels`: in `render_osc` they cost Sync 0.4 %).
  A block at a depth of 0 with no crossfade is the bits of no warp (`pd_rests`); without the other oscillator it plays
  as Off; PD of each other: the second reads the first, the first plays as Off (`render_pd`); a first that carried
  keeps it until its depth faded out through its one-pole (`Pd::Fading`), the one that waits at rest from 0
  (`pd_rest`): no jump of a phase where it changes hands (at the edge of a block). The chart draws the
  frame through the other's as it plays (`pdFrame` of math, `usePdSource` of `wave/chart.tsx`, its knob through the
  one-pole of the knob, not of D). Deliberate: m as it is (the reference normalizes a table to its peak as it loads it,
  its sound too: a table at half scale moves this one and sounds as a whole one; its frames as they are to each other:
  `pdSignal`). What the stand sets at the start of a render glides in (the Coarse Pitch of B over 80 ms: B a quarter
  of a cycle late at 2:1, `pdStart`); at 1:1 and 2:1 the sidebands of either side fall on one line and add by those
  phases (`warp-measured.spec` plays ours at them).
- Behaviour checked against the reference AU measurements (`dsp/measurements/`: unison, blend, spread, phases,
  frames, frame fades, envelopes, aliasing, noise, sub, filter types, warp, the Env of an LFO (`lfo-env`,
  `lfo-env-measured.spec.ts`), NOTE (`note`, `note-measured.spec.ts`: its curve, what moves it, its glide); `compressor`, `chorus`, `delay`, `eq`, `reverb` and `distortion-modes` for the effects). Aliasing −70 dB,
  spurs −80 dB.
- The filter of a voice (`filter.rs`): the types of a BiquadFilterNode (a TPT SVF, bit for bit as before) and the
  model types of the AU (`dsp-core/src/filter_model.rs`, measured: `filter-types.json`, `filter-types-measured.spec.ts`;
  the resonance by the cutoff: `filter-resonance.json`, `filter-resonance-measured.spec.ts`):
  analog prototypes whose feedback comes late, realized in matched sections (TPT SVF, one-pole, a droop FIR), Drive
  (the curve before them, ADAA1, only while Drive is over 0) and Var (FAT, the knob Comp: a gain of 1 + 4·Res·FAT
  into the sections, none of a one-pole or a notch: the reference's Var changes no bit of its Notch; DB +/- of the
  reference, the knob Gain of an EQ type; labels and units: `filterKnobLooks`). Of the lowpasses of state variable
  filters, the ladders and the bands (`ModelType::gain_in`) the gain of the pass band of each section (`gains` of the
  design: of a lowpass and a ladder its gain at DC, m0 + m2: the band passed, turned down by Res, 0.68 at 12 % to 0.20
  at 100 %, the same at every cutoff, m2 alone crosses 0 at 14 kHz; of a band the gain of its numerator) goes on the
  input with FAT (`Coefs::gain`, `input_gains`; their FAT at every Var), the taps shares of it, the level of the
  saturation of a state variable filter times the gain its state sees (a ladder clips at the output of its sections,
  which stays): the same response and saturation (`the_gain_of_the_pass_band_on_the_input_saturates_as_it_did`). In
  the taps of the output it multiplied the state of the section, every roughness of its way straight to the output
  (an LFO of 100 Hz on Res of a Ladder 24 at 300 Hz over a sine of D3: over 8 kHz -78 dB of the sound, now -119 with
  the chords, -140 on a curve). Not the highs, the peaks and the notches: their output is the input less what the
  section took, a gain on the input moves the input against the state that took it (a High 12 at 1 kHz 16 dB worse
  there); of those the shape of the taps moves with Res (-k on the band of a high and a notch, 1 - k of a peak, the
  zero of the resonant section of Ladder 6 and 12), which a curve of the taps takes away (below). The
  resonance of the types of Normal saturates in the core only (the damping of the first section, and of the second of
  a 24 dB one, by the level of the sample before, worked out again every 4 samples of
  a block, left out under Res 40 % without Drive and FAT: under 0.3 dB there; a ladder clips at its output: measured
  by the `fat` rows, held by the cargo test `saturation`); the chart draws the small signal of the sections, filled to
  0 dB, Drive at a sine of full scale (`driveLevel` of math, its `UT` that of the core). Their design
  is the same code in `libs/math/src/filter/model.ts` (the chart; jsmath: the same bits, so no `Math.hypot`): change
  both (`filter-model.spec` holds them bit for bit, the core's through `osc_model_design` of the perf build). Nearly
  without resonance (Res under 1 %: a damping over `K_CUSP`) the poles of the prototype are real: its two roots on
  the real axis, then the first and the place the second met the root of the delay (`window_poles`, `met_poles` of
  `svf_poles`); with resonance they are its pair at every cutoff, also where its one real root has come nearer at
  the top (`pair_poles`: Halley from a start of its own, Newton from the start of the Taylor goes to the real root
  there; the second sections too). Never a root Newton happened to settle on: the design is continuous along the
  cutoff at every Res, the cargo test `the_design_is_continuous_along_the_cutoff` holds it, a jump there was a click
  a span. Deliberate: a step along Res at 1 %, at the top of the cutoff (the two rules meet at the cusp). A design of a span costs some sines (the poles of the delayed prototype by Halley's steps): the voices of a
  node share the last 4 (`Designs` of `filter.rs`, a pure function of the type and knobs: one LFO on the cutoff of
  all designs once a span). A cutoff that moves alone, a cell a span at most, takes the coefficients between the
  designs at the edges of its cell (`cutoff_cell` of `filter_model.rs`: 16 an octave, kept by the node); a cell the
  design isn't smooth across (`Coefs::near`, Res 100 % mostly) takes designs. The coefficients of a
  span whose knobs moved go to those of its knobs as a line from where the span before left them, never at once (held
  a span each they were a stair of `SEGMENT` samples: a noise over the note under a moving cutoff), a step every
  sample (`LaneCoefs::steer`, `take_spans` of `model_spans.rs`): of a model type what its sections read at every
  sample (FAT, the taps, the steps of the integrators of a plain section, the one-pole: `advance_line`, `inv_line`
  of a slot) and of a saturating section its steps on their way from those of the coefficients a refresh before to
  those of this one at the level of the refresh, a quarter a sample (`line_refresh`, `line_steps`, `LaneState::glide`:
  on over the edge of a span between two refreshes, a note that starts there, 0 where the voice steps onto no line,
  `take_spans`; `a_span_that_ends_between_two_refreshes_leaves_its_steps_on_their_way`); Drive and g, k0, a, l a step
  a refresh (`advance_ends`); a span with no refresh in it holds all of them (`inv_line` 0 too). A fresh note on a line
  saturates by the design of its start up to its first refresh, as its taps are (the steps of its small signal kept
  before `steer` takes those of the end of its span: `fresh_on`, `keep_fresh`). Held a refresh
  each they were a stair of 4 samples, images of the note around fs/4 and fs/2 (an envelope on the cutoff, a preset
  whose chain lifts the highs 80 dB: a line at 11 kHz over its whole tail; the steps alone or the taps alone left
  them, `a_line_goes_its_way_at_every_sample`; the FX Filter at Pan 50 and past it, the envelope and an LFO on Res:
  `its_lines_go_their_way_at_every_sample` of `fxfilter/tests.rs`). The knobs of a span are read at its end, a point of the routes (`b - 1`
  of the last span of a pass), as the FX Filter reads them (read at its start the filter was a span behind its knobs:
  the top of a pluck 0.7 ms late, WAVEFORM-59; `the_knobs_of_a_span_are_read_at_its_end`). A fast line (its cutoff
  over `FINE`, an eighth of an octave a span: a pluck, an envelope of a few ms over octaves) works the steps of its
  saturating sections out at every sample too (`fine_sample`, `Line::Fine`: the lanes that do, the others their bits;
  loops of their own: `fine_line`, `fine_pair_samples`, `fine_group_samples`): its saturation a step every 4 samples
  left images around fs/4 and fs/2. A cutoff that goes over `JUMP` times in a span is a line in pieces (`pieces`, `piece_end`, `piece_knobs`:
  an octave at most each, from a refresh to a refresh, each to the design of a cutoff on the way, by its octaves; the
  voice's `Pieces` of `Pass`, the FX Filter reads its lines at their ends): its coefficients at once were a crackle at
  the top of a fast sweep (WAVEFORM-58; `a_fast_sweep_goes_as_designs_at_every_sample`). The first span of a note whose
  knobs move is a line too, from the design of its knobs at its start (`Pass::start`, the point a of the routes; at
  once to the knobs of its end a fall of the cutoff from the top of an envelope lost its top, its first 3 ms 3 to 23 dB
  further from a design at every sample; `the_first_span_of_a_note_goes_from_the_design_of_its_start`); so is the first
  after a change of type (reset). A note that takes the voice over (a retrigger: mono, a stolen voice that plays the
  new note) cuts its pass at its sample (`Pass::cut`, `VoiceFilter::restart`): its spans up to there, the last read at
  the sample before, then from the design of its knobs there as a note starts (the routes of the knobs of the filter
  worked out at those points, `filter::point`, an LFO at them too: its points run again from the state of the block,
  `cut` of `LfoBlock`, its knobs worked out there and at the points of the block both, the others keep their bits; on
  the spans of the block the span of the retrigger went from the knobs of the span before, the top of a fall lost:
  the cargo test `a_retrigger_starts_the_line_of_the_filter_from_the_design_of_its_knobs_there`); such a voice runs
  alone, out of the lanes of another. A saturating
  section goes along its g, k0, a, l, the products of its saturation the same function of them at every refresh as in a
  design (`sat_products`: a line of the products went under 0 of damping where the cutoff and Res jump together, a
  burst; the cargo test
  `a_jump_of_the_cutoff_and_the_resonance_together_is_no_burst`). A short span at the end of a pass is the end of the
  one before (`span_end`: in its few refreshes, or none, it went the way of a whole span at once). A voice on a line
  next to another, or alone: the same bits (the cargo test
  `the_lines_of_voices_in_the_lanes_are_those_of_each_alone`); `moves the cutoff of … without a noise` of
  `wavetable-osc-dsp.spec.ts` holds the noise. A line goes as a chord between the designs at the ends of its spans;
  under a fast LFO on Res (100 Hz) its corners every 32 samples weigh the states straight to the output, images at
  the harmonics of fs/32 (WAVEFORM-61). On a line of a Res or a Var that moves, where the chord bends at a knot by over
  `CURVE_EPS` of the largest of what it curves (a slow LFO or an envelope stays a chord, its loops), what a curve of the
  type moves goes on a cubic through the designs (`ModelType::bends`, `bends_taps` and `bends_steps` of its layout, no
  more than takes its images away: the gain on the input, FAT times the gain of the pass band, where the layout has it,
  all a lowpass and a band need; the taps of the first section of a high, a peak, a notch, the high shelf and Ladder 6,
  12, 18, of the second of a ladder and Notch 24; the steps of the second section of a ladder; `ModelSlot::bend`,
  `cubic`: the tangent at its start the one the span before ended with, at its end that of the parabola through the last
  three knots, the next block's not known; at a corner of the knob bounded, `CORNER`, Fritsch-Carlson), stepped by its
  forward differences (`Bend`: c += d1; d1 += d2; d2 += d3; of a lane on no curve d1 the step of its line, d2 and d3 -0:
  every lane the same operations, the bits of each voice alone, `advance_bent` leaves those coefficients to it;
  `Line::Curve`, loops of their own: `curve_line`, `curve_line_plain`, `curve_pair_samples`, `curve_group_samples`; next
  to one FINE the fine loops carry it). Tried: a quadratic B-spline of the knots (a step a sample cheaper, quieter, but
  half a span late: its modulation 18 to 21 dB off a design at every sample, the chord and the cubic 30 to 48), the
  zeros of a ladder on its damped section (6 to 26 dB worse), knots 32 apart at the edges of the blocks too (nothing).
  Against the reference (Serum 2, an LFO of 100 Hz on Res 12..100 % over a sine of D3, its top held at 100 % or not;
  `a_fast_lfo_on_the_resonance_leaves_the_highs_of_every_type_clean`): Low, High, Peak, Notch, the EQ types, Band 12
  and Ladder 6 within 3 dB of it or cleaner (the peaks and notches 13 to 20 dB), a Ladder 18 and 24 at 1 kHz and under
  4 to 13 dB louder (its Res is in the feedback, ours in the poles of the sections), Ladder 12 at 300 Hz 20 dB (-112 dB:
  a cubic through the designs of its resonant section, the zero in it, leaves that), Band 24 at 300 Hz 7 dB; all of
  them 30 to 60 dB under the chords. Over a saw of D3 every type is within 1 dB of the reference over 8 kHz but a
  Ladder 24 at 300 Hz with its Res held at 100 % (-128 dB, the reference -136: the corners of the hold). The slot of a model type, the designs a node keeps, the spans
  of two filters in the lanes (`take_spans`) and the loops of a stereo signal are `dsp-core/src/model_spans.rs`, the
  filter of the chain runs on them too (the pairs and groups of voices stay in `filter.rs`). The loops of a voice alone
  stay functions of their own (`NO_INLINE` of `scripts/wasm.mjs`: inlined next to the design of a span they are a
  third slower); so do those of voices at rest
  (`still_pair`, `still_group`: in the loops of the lines their coefficients went through memory, a chord 3 % slower;
  `scope chord filter …` of the perf suite). The type lists
  (`FILTER_TYPES` of the schema, `VOICE_FILTER_TYPES` of `voice-options.ts`, `MODEL_FILTER_TYPES` of math) only grow,
  a spec holds them alike; Drive and Var are the knobs of `FILTER_EXTRA` (appended to `targets.rs`). Two voices of
  one layout of sections share the lanes, others each alone; a change of type on a note into or out of a model type
  crossfades 10 ms (a filter that never played: no fade).
- The worklet module prewarms its core on load (lazy wasm compilation would hit the first note): the chain alone,
  then the voices in an engine of their own (`voices-prewarm.ts`: the block the node calls is the one compiled).

### Synth, input, transport (`synth/common/modules`, `synth/common/*`)

- `oscillator.ts` — the table (`$waveTable`, morph tables expand to 256 frames), position, pitch (oct/semi/fine),
  unison, phases, gain; sends its table to the engine.
- `noise.ts` (+ `synth/noise/`) — a sample player in every voice; samples from the noise bucket.
- `sub.ts` (+ `synth/sub/`, left of OSC 1) — the sub oscillator in every voice; sends the table of a shape the first
  time it is on.
- `synth.ts` + `synth/voicing/` — voices per note: poly with stealing (a released voice at 0, a held one down at a
  sustain of 0, the quietest released, the oldest held; out of legato the stolen voice takes the new note, its
  phases go on, else it fades out; so does one whose ENV 1 rises in under `MIN_TAKE_ATTACK` at its steepest
  (`attackRise`: the curve counts), in mono too: its amplitude would jump under its filter, a click,
  `steal-clicks.spec.ts`; that note is a new voice, in mono gliding on from where the one before is, its phases,
  filter, LFOs and ENV 2/3 from their starts; under a note that starts its envelopes so the stolen voice fades over
  a share of `KILL_FADE` by the level it has or rises to, `stealFade`: the gate says it, a voice more for 20 ms at
  every note was the cost), legato, portamento (`glide.ts`), mono
  (Poly 1: one voice, a stack of held keys; a note takes it over while it sounds, its core keeps it `RELEASE_LEAD`
  after its release so the takeover never comes late), velocity, pitch bend (one `bend` event for the whole node).
  Playing notes follow most knobs; unison, phases and envelopes apply to new notes.
- `sound-switch.ts` — a preset switch fades the output, waits for voices to end, applies the preset, clears FX tails
  and the limiter, then unmutes; held keys restart on the new preset.
- `envelopes.ts` (ENV 1–3, velocity curve; curves shared via `envelope/envelope-curve.ts`; NOTE, `$note`: the key of
  a note, x = its MIDI note / 128, 127 at 1, no bend nor octave, through a curve of points (`envelope/note-curve.ts`,
  the same sums as `NoteCurve` of `wavetable-osc/src/note.rs`; its k within ±`NOTE_CURVE_MAX` = 12, the first point at
  x 0, the last at 1; the chart `note-chart.tsx`, its edits `note-edit.ts`, the dots of the voices that sound on a
  canvas), worked out on the main thread at the note on (`options.note`) and when a note takes a voice over (a
  `note` event, sent only while its routes read NOTE: `readsNote`, else the voice keeps it, `staleNotes`, those of
  notes sent ahead each from its time, and tells them once one does); with Legato (Portamento Time), on by default,
  it glides as the pitch does (`glideLinear`: the segments of the pitch, at the shares of its interval; an
  interrupted glide from where it is, a new voice from the last key held; in the core a glide that takes a voice
  over starts at the level the voice is at, what it is off the glide gone in ROUTE_GLIDE, and ends on the curve at
  its x, not on the level sent: a curve changed on its way leaves no step), else in 10 ms; the curve goes to the
  node once it is not the diagonal (`noteCurve`). Snapshot `note` of `env` without its defaults (`points`,
  `legato: false`); the tab beside VELO, `$velocityTab`, its menu (a right click, a long press on a touch screen:
  `onLongPress` of `useSourceTab`) Legato and Init Graph), `lfos.ts` (LFO 1–4,
  shapes as 2048-point tables, `lfo/lfo-curve.ts` shared by main thread, worklets and specs, mirrored in `lfo.rs`;
  Env: one pass of the shape from Phase to the end of the cycle after its Delay, its wraps counted at the points (the
  cycles between two at the period of each anchor between them, `cycles`, less what its phase moved, a whole number:
  points a period apart or more too, a hidden tab, a first point late), then the end held as it was, the smoothing and
  a Rise longer than the pass frozen (the Rise at the time the pass ended, between the shares of the pass at two
  points, however late a point tells it) and nothing of it worked out, its blocks flat: the Audio Unit freezes them too; the end level is the last level of the table of Env, of the points at x 1 or
  the first one, a mode into or out of Env sends a table. A loopback point, `loop` of the snapshot an index of the
  points (a double click in Env, a ring, the part shaded), loops the part from its x to the end; it goes as `loopback`
  in the state (its 10th value, 1 none). One set in the hold loops as if from the end of the pass (its cycles from the
  last point that counted them, `at` of `EnvPass`; a route of Rate goes on in the hold), one taken away on the loop
  holds the end at once (`looping`): whenever a runner began, the same level. Its Phase is a place on the pass: a new one glides there in a line (by the
  shortest arc across 0 it ended the pass), a route moves it within 0..1, past the end the pass over (`moved_phase`;
  the voices know the law of its Phase at a point by `BaseOf::phase_law`); a note switched into Env from another
  mode reads its pass from its Delay as if it had played it all along (over: its end at once, `counted`); a first point after the
  pass (the chain from a route set late) starts its smoothing at the end. Without a note the end, or the loop by the
  phase of the clock alone, a whole number of loops a cycle, the nearest to a note's: no jump where the clock wraps.
  S&H, `random` (measured on the host of `scripts/renders` by a stand, not a job of it: no file of
  `dsp/measurements`, its laws held by `lfo-sh.spec.ts`), a uniform level a cycle, its table 0 (Delay at 0, Rise from 0), the flag after `loopback` in the
  state, then the whole cycles of the clock before its anchor (`turns` of `LfoAnchor`, `nextAnchor` keeps them, a
  host's anchor the cycles of the transport, a locate onto the same phase too; `LFO_STATE` 12; a shape of points of
  its own is no S&H, `isSampleAndHold`): no draws, a hash of the stream and the step (`stepValue`: lowbias32, `mixBits`), a stream an LFO
  of a seed (`lfoStream`); its steps in Retrig counted at the points as the wraps of Env (`cycles`, from the note on),
  in Free and without a note the turns of the clock (`turns` of the global: a voice, the chain and the marks the same
  step however late each began, a voice stolen after its start, a preset switch too), its Phase as its routes move
  it, not wrapped (`UNWRAPPED` of `phase_law`, while S&H has a share: across 0 neither a step back nor one more, every
  runner the same step whatever points it saw; its knob glides in a line, its step the knob's), a hash a step, Smooth a raised cosine over its share of the cycle (`stepShare`: the travel of the
  knob, `SMOOTH_MAX` the whole cycle) and no one-pole (in a crossfade with another shape the one-pole of that one
  lets go as the share of S&H comes in: no jump). Env plays as Retrig (its steps from the end of the Delay, its Phase
  around the cycle: `Knobs::on_pass`/`onPass`), its mode kept: a shape of Env it crossfades with on a note reads its
  pass, held as it was (its Rise frozen too), never a hold while S&H has a share, and the first point without it
  takes the end of the pass again (`left`: no level of the crossfade frozen; the blocks of a hold flat only until a
  crossfade with S&H starts, `still_until`; none of it worked out once a crossfade out of S&H is over,
  `random_until`). The seed of a voice is its phrase's (`noteSeed` of the count of the phrases of the synth and of
  the seed of a render, `seed` of `SoundCore`: in legato its notes alike, a WAV of another seed other steps), the next one (`nextSeed`) at every flip of its
  gate, in the core as it retriggers (`Voice::retrigger`); the chain and the marks of the knobs follow the seeds of
  the last note (`NOTE_SEED` and `NOTE_ORIGIN` of the note values of the chain, the seed its voice started with,
  `origin` of `FxNote`; sent while a route reads an LFO): the streams its voice plays from its start, Free those of
  the seed it started with, another mode those of its seed (`stream_of`/`streamOf`); a note of the same start (a voice
  of a chord, its voice retriggered at its start: two notes in a block into mono, a seed a route reads only now) its
  streams from its block, a retrigger of the voice followed its next from its frame in Retrig, Free its own (the seed
  of a retrigger sent again, `seed` of a runner, is no other stream), a retrigger of another voice (one stolen in
  poly: `origin` of another phrase) a retrigger too, its runners from where they are (smoothed on, the offset of a
  route on Rate kept, as before S&H), Free on the seed that voice started with, any other note a voice of its own from
  its start (its Delay and Rise from there; Free the steps of the turns, those its voice plays), without a note
  `NOTELESS_SEED`. No shape of the list: the keys LFO and S&H beside it (`setSampleAndHold`, MIDI `lfo<n>.sh`; S&H
  keeps the shape, points and loopback point it takes the place of, `kept` of the model, no preset's: LFO gives them
  back, none kept the default shape; a preset forgets them). Its chart its last steps (`StepHistory`: those of 8 s at
  its Rate, 4..32, `historySteps`, a canvas; `step-history.ts`: an axis of the cycles played, a step one, the one that
  plays ending at the right edge; told the step of the runner, its `k` and `stream`, every frame while the LFO is
  heard: a step after the one before goes on, those a frame skipped whole of the stream, another stream, a new note,
  starts where it is; between notes they stay, at the glide of the knob; none yet an example), the dot at their end,
  no points),
  `modulation.ts` (routes `<source>:<knob>`, targets in `modulation-targets.ts`, at most 64 routes and 4 per knob;
  the levels of MACRO 1–4 of the preset, `$macros` (snapshot, dirty, Save, WAV, what MIDI Learn reads),
  `setMacro(id, level, at?, source?)`: every move with its time in `$macroMoves`, the moves of a task in one list
  (one message to the node), which the synth tells the node, the routes stay (a hand, or a CC of MIDI Learn as `midi`:
  a fresh map has the macros on their `MACRO_CC`, its MSB; the LSB waits for part 2; the pieces of the track's lines
  move the node alone, `automate`, never `$macros`); the track tells it its lines (`setAutomation`: which macros a line holds, their levels
  where the output plays; while REC records it takes the moves of a hand or a CC into them, `record`, and the knob
  pressed and let go, `touchMacro`: the level written in `$written`, which the knob and the MIDI target show, the
  preset's stays), the level as it sounds is `liveMacro` (the marks of the knobs, `noteLfosOf` and the sums
  of `fx-modulation.ts`), a preset applied leaves a held macro to its line (its level sent once the track lets it go:
  `releaseMacros`);
  their names as typed, `$macroNames`, `setMacroName`: the field
  under a macro with routes, the label of its routes on the knobs, `sourceLabel`; snapshot `mac`, a plugin of its own,
  `n1`–`n4` only of a macro with routes, trimmed; the server refuses a profane one, `profaneMacroName`).
  `synth/macros/` (not
  `macro`: babel-plugin-macros takes an import that ends with /macro for a macro).
- `transport.ts` — tempo and beats on the context clock; MIDI Clock can lead it (`transport/midi-clock.ts`).
  Tempo divisions are in `libs/preset-schema/src/tempo.ts`; seconds of divisions are worked out on the main thread.
- `input-controller.ts` — the shared note bus (`$onPress`, `$onRelease`, `$bend`); sources: on-screen piano,
  QWERTY (`keyboard-controller.ts`), MIDI (`midi-controller.ts`), the track, the roll keys. Each source holds its
  own notes.
- MIDI Learn (`synth/common/midi-learn/`, `synth/midi-learn/`): `midi-controller.ts` tells the Control Changes of
  the input on the channel listened to (`$cc`, none of 120–127); the model `midiLearn` binds a CC to a control by
  its id (`midi-targets.ts`: every knob, switch and choice of the models, the id of its modulation target where it
  has one, `env1.attack`, `delay.on`… else; a knob of a time in BPM is its division) and sets it through the action
  a hand calls, where a mouse would put it (`cc-value.ts`: a share of the travel in the scale of the knob, its
  precision; a switch at 64, a choice in equal zones, both only as the CC enters another zone; a switch bound by a
  press whose release (a 0) came within `TOGGLE_WINDOW`, or toggled in its menu, flips at each press: `toggles` of the
  map; a control the screen disables, `enabled` of its target, is not moved): the last value of a
  control at most every `CC_INTERVAL` (16 ms, a drag's rate: a change of a knob renders its section, its snapshot
  and posts to the node; a timer, not a frame: the tab may be hidden), nothing for a CC of no control nor for the
  same value or step. Jump, or Pickup (a knob another moved waits until the CC passes it; only Pickup listens to
  the knobs). The map (`midiMap` of localStorage, a fresh one the macros on CC 20–23, another tab's taken by its
  `storage` event) is no part of a preset. The
  kit: `midiTarget` of a control (`MidiLearnContext`: a control listens to its own mark, its CC, its wait, the mark
  of Pickup, and has the items of MIDI Learn in its control menu), `data-midi-target` on its box; `MidiLearnLayer`
  opens the menu of a switch or a choice (a right click no menu took), ends a wait (Escape, a press out of it), and
  the Learn mode of the Midi panel (outlines by a class of the body; a press on a control is stopped in the capture
  phase and chooses it). A new control: its target in `midi-targets.ts`, `midiTarget` on it
  (`midi-learn-layer.spec` holds the ids of the sections to the registry and back).
- Track (`synth/track/`, `modules/track.ts`): one looped clip (`libs/preset-schema/src/clip.ts`, 960 PPQ) played
  into the synth by a worker clock (`track-clock.worker.ts`) 50 ms ahead; piano roll, REC, undo
  (`track-history.ts`: the notes, the lines and the length), pure edits in `track-edit.ts`, .mid import/export in
  `midi-file.ts` (no lines). The lines of the macros (`auto` of the clip: `{ macro1: { points: [[tick, value,
shape?]…], off?: true } }`, a tick 0..length, a value 0..1000, the shape of the segment after it none (a line), k of
  `curveShape` or `'hold'`; two points on a tick a jump; 2048 points; a clip without them hashes as before; "has
  content" is notes or points, `hasContent`): `track-auto.ts`, pure, the same for the track and the WAV
  (`clipMoves` of `render-clip.ts`): a line as the knots of a polyline (`lineKnots`: on a grid of 1/32 of a beat, a
  curve cut until within 0.1 %, a step `STEP_LEAD` before its tick, the seam of the loop a step, no moving piece
  shorter than a step), its pieces (`MacrosState.until`) sent as the notes are, those of a tick in one message, none of
  a flat part; a line takes its macro with a step to its level where it starts (Play, a locate, a line changed, a node
  made again, `resumeLine`), lets it go at Stop and when it is gone or off (the level of the preset); a hand or a CC
  takes a macro from its line until Stop (`$takenOver`). No tempo starts before the end of the last piece sent, a
  locate after the notes alone (`scheduleUntil`: the lines start again there). A tail of the WAV holds the level of the end (no seam). The lane under the roll (desktop; a
  phone plays the lines, no editor): its tabs VEL and the lines (`lane-tabs.tsx`: a tab of no points is the UI's, not
  the clip's; the free part of the row the separator, its height in localStorage `rollLaneHeight`), a line on a canvas
  (`line-lane.tsx`, `lane-view.ts` the px of the points, `lane-draw.ts`; the knob of its macro in the corner,
  `MacroKnob`), its edits pure (`auto-edit.ts`: a range replaced or erased keeps the shapes of its neighbors, a curve
  split as `curveShape` splits; a pencil's stroke thinned lines (Shift: steps)), through `setLine`/`moveLineGesture`/
  `switchLine` of the track (`withLine`: an explicit `auto`, `edit` merges the body). The keys act on the panel pressed
  last (`panel` of `use-roll-editor.ts`, lit): of the line its points, Legato and Quantize nothing. REC: Extend or
  Overdub (`$recordMode`: Overdub over a clip with content, a take keeps its mode; chosen by hand until another clip,
  New or a .mid); a macro moved while it records is a touch (`recordMacro`): from its first move to the release of the
  knob, or `TOUCH_PAUSE` after its last move (a CC, measured at the ticks of the player), its line paused meanwhile;
  a part replaces what it went over (`replaceSpan`, thinned within `THIN_ERROR`), the seam puts the pass into the
  line; a take one step of the undo, a part during a drag waits for its end (`recorder.parts`); REC opens its tab.
  Until the clip has them the lane draws them growing up to where the output plays (`recordingLine`, on the canvas
  of its playhead, as the roll the notes REC holds).
  Automate in clip, an item of the menu of a knob (`ControlActionsContext` of ui-kit: the same object always, its
  items read as a menu opens and again at its `subscribe` while it is open: nothing else renders as the macros, the
  routes and the lines change; `AutomateInClip` around the desktop layout alone): the one macro on the knob opens
  its line, else the first free one (no routes, a level of 0, no line: `automatePlan`; a name left from routes gone
  since is hidden and of no preset, it counts not) is routed uni
  (`addRoute(…, false)` explicitly: at 0 the knob stays) and named by the knob (`setMacroName(…, false)`: no
  `macro_name`), the roll opened on its line (`$shownLine`, taken by the roll); its route and name are the preset's,
  an undo of the clip leaves them.

### Rust cores (`dsp/`)

- One cdylib with a C ABI (no wasm-bindgen, no SharedArrayBuffer): `engine`, whose rlibs are `wavetable-osc` (the
  voices and the store, `osc_*`) and `chain` (`chain_*`, `unit_*`; the effects `limiter`, `reverb`, `distortion`,
  `compressor`, `chorus` are its rlibs, the delay, the EQ, the slots and the modulation its modules); `engine_*` is the block
  of both. Shared crates `dsp-core` (biquads, the oversampling chain, true peak, delay blocks, lanes, the envelopes
  and the LFOs), `jsmath`, `wasm-rt` (no_std on wasm32, panic traps, dlmalloc). Toolchain pinned in
  `dsp/rust-toolchain.toml`, `+simd128`, 64 KiB stack, `panic = "abort"`, fat LTO.
- The bundle `engine.worklet.ts` registers the one processor; the facades wrap the halves of the core
  (`wavetable-osc-wasm.ts`, `chain-wasm.ts`, `engine-wasm.ts`; `fx/effects/<effect>-wasm.ts`: an effect as a unit,
  for the specs and the benches). A new bundle is also named in `WASM_MODULES` (`wasm-support.ts`), `CORES` of
  `scripts/wasm.mjs`, the `worklets` script of `package.json`, the scenes of `scripts/wasm-browsers/scenes.mjs`.
  Specs load the perf build of the core with `wasmCore('engine')` (`test-utils/wasm.ts`; the bundle's import of
  `@chisper/wasm/engine.wasm` through `apps/chisper/wasm-babel-plugin.js`).
- NaN/±Inf input is taken as 0 by the effects, the decoded files and the worker.

### Snapshots

`apps/chisper/src/app/app/plugins/snapshot.ts` creates one `searchParamsSnapshotPlugin`; models `osc1`, `osc2`,
`noise`, `sub`, `filter`, `env`, `mod`, `fx`, `lfo` and the synth as `v` expose `{ [modelName]: { key: value } }`.
`getSnapshot()` / `applySnapshot(obj)` are used by presets; legacy URL params `<modelName>-<key>=<json>` are still
applied on init. Short keys and their ranges are in the schema (`libs/preset-schema`); legacy-only keys (e.g. `r` of
an oscillator) are read, never written.

### Presets and server (`apps/chisper/src/app/presets`, `netlify/functions`)

- `libs/preset-schema`: zod schema with ranges and defaults, `normalizePreset` (4 significant digits, sorted keys),
  `presetHash` (sha256 of normalized JSON without the name → dedup), profanity filter.
- API: `presets.mts` (`/api/presets` list/search/save with Turnstile, `/top`, `/:id` GET/PUT with edit token,
  `/report` with Turnstile: reports hide a preset at `REPORT_HIDE_THRESHOLD`, never a factory or a featured one,
  `/opened`, `/name-available`), `usage.mts` (listens and stays), `clips.mts` (track clips). Edit tokens
  are returned once, stored as sha256, kept by the client in localStorage. IPs only as salted hashes. Names unique
  case-insensitively.
- Scheduled: `recompute-scores.mts` (every 30 min: a score for every visible preset, the share of listeners who
  stayed over 60 days with a 30-day half-life, with a Bayesian prior of the share of its kind, factory or community;
  until `MIN_UNIQUE_USERS` stayed, the listens only lower it), `cleanup.mts` (daily).
- Client: the `presets` model (current preset, dirty flag by hash, `?preset=<id>`, applied through the sound
  switch); a start without `?preset=` opens a random popular preset as `auto`; sessionStorage keeps an edited state.
- Accounts (Better Auth: `netlify/utils/auth.ts`, `functions/auth.mts`; `db/migrations/011_auth.sql`), optional: a
  6-digit code by email (Mailtrap; Turnstile before a send and a check; 10 minutes, 3 tries) or Google (on
  chisper.qvantor.org alone, the redirect of its OAuth client; waveform.playtronica.com by email, its dialog a link to
  chisper.qvantor.org in place of the key: `auth-origins.ts`, `availability.ts` of the client). Nothing in the DB lets one in: a session is the sha256 of its token (`auth-adapter.ts`; a `__Secure-`
  cookie of `/api` alone, `SESSION_COOKIE_PATH`: at `/` the proxies of `netlify.toml` passed it to PostHog and the
  buckets; 30 days, renewed once a day), a code and the address of a code their HMAC by `BETTER_AUTH_SECRET`, a
  session keeps no IP nor user agent, an account no token of Google, the limits count salted hashes
  (`auth-limits.ts`, `auth_attempts`); a request about a session only from an Origin of ours (403). `presets.mts` and
  `clips.mts` read the session by SQL (`session.ts`): a save signed in is its user's (`owner_id`), deleted with the
  account (a sign-in of the last day, `freshAge`; one transaction of ours before Better Auth's, the user locked, then
  its clips: `deleteAccountRows`; their CDN tags purged; a preset of the synth or of a pack and a public clip of a pack
  or of a preset of another stay, no owner, public: a private preset hidden and private, as deleted to everyone, its
  private clip deleted). Not in a deploy
  preview (no keys: 503). The client, `app/account/`: the model `account` (`/api/me` only while localStorage
  `signedIn` says so), the key of the header, the sign-in dialog, the account window; Google in
  a window of its own, whose `/auth/done` tells the tab by BroadcastChannel `chisper-auth`. Everyone out at once (a
  leaked secret or dump): the head of `011_auth.sql`.
- Private presets and clips (`012_private.sql` before the deploy, `013_private_unique.sql` after it: the unique keys of
  the whole table go once no code saves by them): `private` of a row of an account (a guest's is public; never deleted by
  the cleanup, an owned row); to anyone else as deleted (no list, search, `/top`, counts, pack, listens, nor Favorites
  and Recent of another: `listedPresets` and its `viewer`, `NOT private`; `GET /:id` and a clip by its link a 404). A
  private one is read by the session of a GET (`readSessionUserId`: a GET of ours sends no Origin; an answer of a
  session `PRIVATE_HEADERS`, never the CDN's; a public preset never looks a session up). A public name is unique among
  the public presets and those of its owner, a private one among its owner's (`presets_public_name_key`,
  `presets_owner_name_key`); so is a sound, the notes of a clip among the public clips and those of an account
  (`*_public_hash_key`, `*_owner_hash_key`: `ON CONFLICT (hash) WHERE NOT private`; a preset hidden by reports holds
  both, shown again it has them; one an account left private is hidden and private, of no one, and holds none; a
  private row of another is never met: a save of its sound or notes is a row of its own,
  `ownAndShared`/`savedBefore` of `queries.ts`; a save of the sound of a preset of the account answers it as it is,
  who sees it changed in Mine alone, a save of the notes of its clip makes the clip private or public as asked, where
  it can). An account edits its own by its session, no edit token (none given at its saves);
  `/api/presets/mine` (its presets and its Favorites: the table `favorites`), `mine/visibility` (a public name or sound
  taken stays private: `taken`, `duplicate`), `mine/delete`, `/:id/favorite`, `/claim` (the first sign-in of a browser:
  its presets and clips by their tokens, but a sound or notes the account has: those stay the browser's, `left`, their
  tokens kept; its Favorites); each in a transaction.
  An own clip follows its presets (`followClips`: private with them but one a public preset, a preset of another or a
  pack plays; public with them, but notes another public clip has: they open with that one; a private preset opens with
  its owner's private clip alone). Made private or public: the tags of the preset, its clip, its pack, `packs` and the
  summaries (`SUMMARY_TAGS`: `/top`, the counts, the lists) purged, no build of the site (its pages keep the row until
  the next). The client: the presets model takes the account (`account`, optional: `$signedIn`, `$own`),
  at a sign-in claims what this browser kept and forgets it here (`presetEditTokens`, `clipEditTokens`,
  `presetFavorites`, in requests of `CLAIM_MAX`; a toast of `PresetToasts` tells how many), then Mine and Favorites are
  the account's (`loadOwn`, once the browser or the Save window opened: `wantOwn`; a save puts its row into them,
  `ownSaved`; a load asked before a change made here is asked again, `setOwn`; a sign-out gives back this browser's,
  Recent stays local); a preset or a clip of a link the
  server answers 404 is `$linkMissing` (a toast that never tells whether it is private; a guest may sign in, the link is
  opened again over the sound opened in its place, untouched). Mine of an account (`ownMine` of `usePresetBrowser`): who
  sees each, a filter, a sort, boxes to choose several (`useOwnActions` of `own-dialogs.tsx`: Make private asks where it
  has listeners or a pack, Make public asks a new name of a `taken` one, Delete asks, none of the synth nor of a pack:
  `isDeletable`; a phone chooses them from a long press of a row, `pick`, until its ×). A clip's first save (a new
  link) opens the Save clip window (`SaveClipDialog`: its name, who sees it); then it changes with its preset alone; an
  overwrite is quiet, by its token or the session.
- Loading shows: a preset opening shows its name at once (`$opening`) over a bar (`$loadProgress`: its request,
  then `$progress` of the sound switch — the fade, then the downloads of its tables/noise and their store,
  `load-share.ts`); the table and noise selectors show their own loads. Both draw `LoadProgress` (ui-kit, a canvas).
- A preset may name the clip it opens with (`presets.clip_id`, a checkbox of the Save dialog saves the clip of the
  track first if needed; GET returns the clip). The track opens it (`openPresetClip`) only over no notes or an
  unchanged clip a preset opened, never over a clip of the user or a `?clip=` link; cleanup keeps such clips.
- What a preset is lives in columns of `presets`, never in its data (the hash and the sound stay; no rehash):
  `category`/`subcategory`/`tags` (closed lists of `taxonomy.ts` in `libs/preset-schema`, slugs only grow; a
  subcategory is of its category, 3 tags at most), `description` (plain text, 280, no links, `isProfane`),
  `features` (Mono, Glide, Tempo-sync worked out of the data by `presetFeatures` as a preset is saved; With clip and
  AI of `clip_id`/`ai_generated`; `PRESET_FEATURES` is the order of the icons of a row), `factory` (the presets of
  the synth: cleanup keeps them) and `ai_generated` — the last two set by `scripts/presets/flags.mjs` alone (the API
  can't: new ported presets are saved without a prefix, then `flags.mjs --ai=<ids file> --apply`). Save takes the info
  (an existing sound keeps its own), PUT `/:id/info` changes it alone with the edit token (EDIT INFO of the card of
  an own preset); `/top` the popular presets of a start and of ◀ ▶ without a list (no filter); the browser is
  one list, `GET /api/presets` by `popular` (its default: the featured presets, then the score, one saved since the
  scores were counted the share of its kind as they were, `kind_shares`; of equal scores a clip first, then the newer; its
  cursor key the three of them, a next page after the preset of the cursor where it is now: a recount moves the
  unheard presets all at once; the browser shows a preset given again once), `new` or `name`, its first page with
  `total` (one count of the filter: the number under the list); `/counts` the presets of each category; `?ids=` a
  list of the browser (Favorites, Recent, Mine: tabs on the right of the header of the window with All,
  `HeaderTabs`: the tabs of a section in a sunk track; a list in place of every preset, its categories and their
  counts its own: `countsOf`).
- The browser is a window over the synth as the piano roll is (`overSynthStyle`; `$browserOpen` of the presets model:
  one opening closes the other; the name in the header toggles it, × and Esc close it): `usePresetBrowser` is its
  state and keys whatever its layout, run once by `PresetBrowserProvider` above the switch of the layouts (an iPad
  turned keeps its tab, search, sort, filters and an Edit info open; `renderWithPresets` has it); on a desktop
  `PresetWindow` (a column of the categories, their subcategories under the one chosen, and the filters always open;
  the search and the sort over a table; the card of the selected preset, `PresetCard`; a narrow window, `NARROW_WIDTH`,
  has it in place of the table from CARD over it, as a phone does); on a phone
  `PhonePresetBrowser` in place of the screen of the mode (kept under it, hidden: an editor open there stays; the
  categories in rows, the filters in a sheet with the sort, those on as chips; the player of the selected preset under
  the list, its card in place of the list; on its side the card beside the list). The MACROS of the card
  (`preset-macros.tsx`, under the clip: in its frame on a desktop) are the macros of the synth (`MacroKnob`: a turn is a use and takes a macro from
  its line), those without routes dimmed, all of them while the preset opens (`opening`: the synth has the one
  before); RESET sets the routed ones to the levels of the preset as opened or saved (`$presetMacros` of the presets
  model, `macros` of the state of the tab; `setPresetMacros`: no use, no REC, a line that holds one keeps it) and gives
  those taken back to their lines. The keys on the dark
  of a screen `ScreenKey`. The info of the existing presets: `categorize.mjs` (a sheet
  to check by hand, then `--apply --csv=`). `matchesPresetFilter` filters as the server does (Favorites, Recent and Mine
  are filtered in the browser).
- The clip of a row heard (its Play): the preset opens as a click does, the track holds the clip of the user aside
  (`auditionClip`: not in the url nor the tab; a free track opens it as a preset would) and plays the clip once
  `$switching` of the sound switch is over (`playAudition`); Stop, a click on a row, ◀ ▶ or Init of the header, the
  Stop of the track, REC or a MIDI Clock give it back (`endAudition`) with its undo and tempo, the track stopped. The
  window closed (the piano roll opened too: the clip right of the keys clicked, `setBrowserOpen(false)`) leaves the clip
  heard to the track (`keepAudition`): a free track keeps it playing as its own clip, a clip of the user aside comes back
  as `endAudition` puts it (one not playing yet never plays). A click on the notes of the clip of the card takes it
  into the track (`takeClip` of the presets and of the track: the one heard plays on, one not heard opens as a preset
  opens it, the transport as it was; over a clip of the user, aside or not, its notes one step of the undo back and
  the clip taken the user's, no preset takes its place; not while REC records) and opens its editor (`onOpenClip` of
  the layout: the roll over the synth, the CLIP screen of Synth on a phone). The current preset isn't opened again:
  its clip is the one it opened with, fetched alone where the model doesn't have it (a reload, a save) (its knobs
  turned stay). Keys of the open window (`use-browser-keys.ts`, before the
  page's: the Space of the track skips them): the arrows open the next or the one before of the selected preset (the one
  opening, else the current one: the lit row, `selectedOf`; ◀ ▶ of the header too), Space plays or stops its clip;
  without a clip the loop of the track
  (`play` of the track, as its Space; Space stops what plays). While Play is on (`$browserPlay` of the presets model) a
  step plays the clip of the next one, one without a clip the loop of the track.

### Wavetables and noises

- Wavetable files: mono 32-bit float WAV, 2048-sample frames, ≤256 frames, optional `clm ` chunk (a morph mark).
  Read by `synth/services/wav.ts` from the bytes, never with `decodeAudioData` (it resamples).
- The library of the tables: `assets/wavetables/manifest.json` (its categories in their order, a slug never changes
  and the list only grows; the tables of each by name), the files in the bucket `wavetables`
  (`tables.chisper.qvantor.org`) as `<category label>/<name>.wav`, each with the tags of an exported clip before its
  data (`scripts/wavetables/tags.mjs`). The path of a table in a preset is its category and its key,
  `['Basic', 'Basic/Basic Shapes.wav']` (`DEFAULT_WAVETABLE_PATH`), two levels as a noise has: a renamed table or
  label is a migration of the presets (`scripts/presets/retable.mjs`).
- Lists come from Netlify functions (`get-wavetables-list.mts`, `get-noises-list.mts`) over R2, in the order of the
  `order.json` of the bucket (`utils/bucket-tree.ts`; none: by key), kept a day by the CDN
  (`listResponse`; a deploy clears them: the free plan has 125k invocations a month); files are fetched
  from the public bucket domains (`synth/services/buckets.ts`), or through the site where a domain fails or stalls
  (`/files/*` rewrites of `netlify.toml`; `bucketLoader` of `synth/services/fetch.ts`). A load no model waits for
  any more is aborted with its download (`abortable`, `shared-loads.ts`).
- The wavetable editor (`synth/wave-table-editor/`) draws tables or builds them from an audio file
  (`synth/services/audio-file.ts`, decoded at 44.1 kHz).

### Promo pages (`apps/site`)

Astro static pages, one route per language (`src/i18n/locales.ts`, texts in `src/i18n/{en,es,de}.ts`; knob and
section names stay English; the Spanish and German words for each thing are those of `apps/site/GLOSSARY.md`, a new
term goes there first). The root `/` is the synth; the build merges the site into the synth's dist
(`scripts/site/merge.mjs`), then `scripts/site/lastmod.mjs` dates its pages in the sitemap: a page that says what
it says live (title, description, structured data, the text and links of its `<main>`; not scripts, markup or
navigation) keeps the `<lastmod>` of the live sitemap, a new or changed one takes the time of the build (a live
answer it can't read fails the build). Demo clips in `src/data/demos.ts` (mp3 not in git), images and video from
production by `scripts/site/*.mjs`. The only JS: players, the video, the canvas art (`src/art/`, pure math).

The packs (`src/packs/`, `components/packs/`): their list (`/packs/`, `/es/packs/`, `/de/packs/`, by genre) and a page
of each at its slug, of the API of production as the site builds (`PACKS_API` another site; an answer it can't read
fails the build: the build of the site is never cached, `cache: false` of `project.json`); the scripts of the packs
build it by its hook once they have written them, no commit. A sound plays its preview (`<audio preload="none">`, the
bucket of the previews and `/files/previews/*` of the site; its wave on a canvas of its peaks, `player.ts`); the page
of a pack has a dock at the bottom from the first sound played (`PackDock.astro`, `dock.ts`: ‹ › and ↑ ↓ the sound
before or after it, Space plays or pauses, the volume of every sound kept in localStorage; what it tells of a sound is
the `<template data-info>` of its row; one that ends stops); a cover
is the picture of the bucket of the covers, drawn as the synth draws it under it (`drawnCover` of the schema). The
names of packs, sounds, genres, subgenres and roles stay English; a description is of the language (`descriptions`
of the API), so is the title of the page of a pack, its h1, its `<title>`, its card and its links (`title` of its file,
the columns of `010_pack_titles.sql`, `titles` of the API, `titleOf`; none: its name).

The manual (how to use the synth), Learn (what a synth does, for a reader who may not know Chisper: no internals,
no test numbers) and Sound design (how to make a kind of sound, the presets that are its examples): pages and their
path per language in `src/manual/pages.ts` (three sections; an article of Learn or of Sound design, its slugs, the
presets it opens and the names of the synth its texts keep in English, in the `articles.ts` of its folder,
`src/content/learn/` or `src/content/sounds/`, beside its texts: a new one touches nothing out of that folder, as SEO
Machine's PRs of articles must; the sitemap and hreflang pair them, the synth's `MANUAL_PATH` opens the manual's hub, a
folder of a section redirects to its hub in `netlify.toml`), texts in `src/content/<section>/<lang>/<page>.mdx` (a
missing language fails the build; MDX is not run through Prettier: it breaks a paragraph at a line that starts with a
tag), components in `components/manual/` (`<OpenPreset preset=… inline />` in a row of a table that names the preset),
pictures in `src/assets/manual/` (`screens.mjs --only=manual`, with `synth-map.json`, the places of the parts of the
synth; `--only=editor --url=…` for a change of the editor not yet on production), the cover of an article of Sound
design in `src/content/sounds/covers/` (`cover` of its frontmatter, an alternative in each language; drawn from the
previews of its presets by `scripts/site/article-covers.mjs`, a design of an article in its `COVERS`), presets besides
the clips' in `src/manual/presets.ts` and those of the articles (`check-presets.mjs`). Every fact is the code's: a
change of what the synth shows or does updates the manual in the three languages in the same PR.
`tests/manual.test.mjs` checks the pages as built.

The Privacy Policy (`src/content/legal/<lang>/privacy.mdx`, `PrivacyPage.astro`, its paths `PRIVACY_PATHS` of
`src/manual/pages.ts`, in the footer; the synth links the English one, `PRIVACY_PATH` of its header; one address,
`PRIVACY_EMAIL` of `locales.ts`): what Chisper keeps, why, how long, who handles it. A change of what is kept, of a
processor or of a time updates it in the three languages in the same PR (`tests/privacy.test.mjs`).

### Libs

- `math`: number, vector, typed-array helpers, FFT utilities, biquads (`@chisper/math/biquad` avoids pulling the
  FFT into bundles).
- `ui-kit`: styled-components widgets (charts, `Handle` knobs, `Fader`, `DragValue`, `SwitchKey(s)`, piano, pitch
  wheel, analysers, ADSR, velocity curve), the control menu (`useControlMenu`), modulation visuals (`AmountDot`,
  `useModMark`, `useLiveDraw` on canvases; `liveValue` of a `Handle`: a mark of what sounds, `lineMacro` of a macro
  a line holds), `theme`/`GlobalStyle`. antd 6 is themed in `app/index.tsx`.
