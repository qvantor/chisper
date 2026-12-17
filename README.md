<div align="center">

# Chisper

**Chisper is a free wavetable synthesizer that runs in the browser on a computer, a Chromebook or a phone: no download, no account.**

Built with TypeScript, Rust (WebAssembly), RxJS and the Web Audio API. Nothing to install and no account needed: open it and play.

[![CI](https://github.com/qvantor/chisper/actions/workflows/ci.yml/badge.svg)](https://github.com/qvantor/chisper/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-PolyForm_Noncommercial_1.0.0-blue)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-000000?logo=rust&logoColor=white)
![WebAssembly](https://img.shields.io/badge/WebAssembly-654FF0?logo=webassembly&logoColor=white)
![React 19](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![Web Audio API](https://img.shields.io/badge/Web_Audio_API-FF6F00)
[![Netlify](https://img.shields.io/badge/deployed_on-Netlify-00C7B7?logo=netlify&logoColor=white)](https://chisper.qvantor.org/)

[**▶ Live demo**](https://chisper.qvantor.org/) · [Manual](https://chisper.qvantor.org/manual/getting-started/) · [Features](#features) · [Getting started](#getting-started) · [Architecture](#architecture) · [Contributing](#contributing)

![Chisper playing the "Biting Brass Keys" preset](screenshot.webp)

</div>

## Features

Every part is explained in the [manual](https://chisper.qvantor.org/manual/getting-started/), in English, Spanish and German.

### 🎛 Sound engine

- **Two wavetable oscillators**: Wave (the frame), Oct (±3), Semi (±24), Fine (±100 cents), unison of 1–8 voices with Detune and Blend, start phase and random phase, Gain and Pan. They run in an AudioWorklet on a Rust core and are band-limited, with as little aliasing on high notes as Chrome's native oscillator
- **Warp** reshapes the frame as it plays: Bend +, Bend −, Bend +/−, PWM and Quantize
- Tables with a morph mark play as 256 frames crossfaded between their waves; a voice glides into a new frame over one cycle, without a click
- **Sub oscillator**: sine, round rect, triangle, saw, square or pulse, ±4 octaves and Coarse, each note from a fixed phase or from the phase of the one before
- **Noise oscillator** in every voice: white, pink and brown noise, hats, vinyl crackle and more, looped or played once, with Pitch Track, Start, Rand, Pitch, Fine and Pan
- **Filter** in every voice, 31 types: Ladder 6–24, Low and High 6–24, Band, Peak and Notch 12 and 24, the Low and High EQ shelves and the Band EQ bell, and the 8 Biquad types. Drive saturates the sound before the filter, Comp gives back the level the resonance takes, the resonance saturates on loud sounds, and a chart shows the real frequency response
- **Polyphony** up to 12 voices (8 by default), with portamento and legato; at Poly 1 it plays **mono**: a new note takes the voice over, and releasing it goes back to the key still held. A stolen voice fades out without a click
- Pitch wheel with a bend range of 0–24 semitones up and down, kept in the preset
- **Master** volume from −40 to +12 dB, then a transparent true peak limiter (−0.5 dBTP ceiling, 2 ms lookahead, program-dependent release: louder without clipping) or, chosen in the settings, a soft clip in its place (2.3 ms less latency, peaks over −3 dBFS saturate); a volume meter and a spectrum analyser
- **Clean preset switching**: the sound fades out in 20 ms, effect tails are cleared, and the next preset starts once its wavetables are ready, with the keys still held
- **Latency setting** (desktop Chromium): Auto (the default) plays at low latency and switches to Normal on this computer if the sound crackles; Low and Normal can be chosen by hand

### 🌀 Modulation

- Drag the tab of a source onto any knob: **ENV 1–3**, **LFO 1–4**, **MACRO 1–4** or the velocity (**VELO**). Up to 64 routes in a preset and 4 on one knob, each with its amount, unipolar or bipolar, and a switch in the menu of the knob. While notes play, the knobs, the waves, the filter response and the FX charts show where the sources move them
- The oscillators (Gain, Pan, Wave, Warp, Detune, Blend, Pitch, Fine), the noise, the sub, the filter, every FX knob and mix, and the Rate, Delay, Rise, Smooth and Phase of the LFOs take routes
- **Three envelopes** (attack, hold, decay, sustain, release, up to 32 s each, or in note values with BPM). ENV 1 is the volume. Drag the point in the middle of a stage to bend its curve
- **Four LFOs**: 24 ready shapes (basic waves, sidechain pumps, rhythmic gates, steps) or your own, drawn with up to 64 points and curved segments; Retrig, Free or Env mode (one pass like an envelope, with a loop point); Rate, Delay, Rise, Smooth and Phase; tempo sync with triplets and dotted values, and an anchor that keeps a free LFO on the beats
- **Velocity** through a curve of your own; by default it sets the volume of each note
- **Four macros**: one knob that turns many, with a name of your own. They move their knobs with no note held too, and their levels and names are saved in the preset

### ✨ FX rack

- Seven effects in a chain you reorder by drag and drop, each with its dry/wet mix, an on/off switch, presets of its own and every knob open to modulation. The delay time and the chorus rate can follow the tempo (with triplets and dotted values)
- **Distortion**: Soft clip, Hard clip and Tube (a measured curve that bends the whole wave, its drive a travel of its own), 4× oversampled through linear phase filters (the hard clip antialiased on top: no inharmonic aliases on high notes), drive up to 12 dB with an automatic makeup gain (a note keeps its loudness at any drive of the clips), a tone lowpass, an output level and a transfer curve display
- **Filter**: the Ladder, Low, High, Band, Peak and Notch types of the voice filter on the whole sound, with Drive, Fat and a Pan that spreads the cutoffs of the two channels
- **Chorus**: four taps, two per channel, moved by an LFO, with feedback up to a flanger and a lowpass or highpass on the wet signal; drag the taps on its display
- **Delay**: normal and ping-pong modes, a Pan that delays the echoes of one channel, a bandpass filter in the feedback loop, and tape-like pitch bends as the time moves
- **Compressor**: one band, or three with upward compression for the dense OTT sound
- **Reverb**: an algorithmic 16-line feedback delay network with low cut, predelay, size, decay, hi damp, a bass multiplier, early reflections, stereo separation and tail modulation, plus a decay-over-frequency display. An **Era** switch colors it like vintage units: Now, 80s and 70s
- **EQ**: two bands (low shelf, peak or low cut; high shelf, peak or high cut), with a curve to drag
- The voices, the effects, the master gain and the limiter run in one AudioWorklet node on one Rust core; the envelopes and the LFOs of the last note move the FX knobs too

### 🎼 Piano roll and clips

- A looped clip played by the synth at 30–240 BPM: a piano roll to draw, select, quantize and undo, and **REC** to record what you play (Overdub, or Extend up to 32 bars)
- **Lines of the macros**: draw or record the moves of a macro under the notes, and every knob it is routed to moves with the clip. **Automate in clip** in the menu of a knob sets one up in a click
- MIDI files: import a `.mid` into the clip, export its notes
- **WAV export**, faster than real time: 16-bit, 24-bit or 32-bit float, 44.1 or 48 kHz; the clip as a loop, with its tail or as a seamless loop; as played or with headroom. The file carries its tempo, its loop and tags
- A preset can open with a clip of its own

### 🌊 Wavetables

- Wavetable library, browsable as a folder tree; arrows step through the tables
- Import a WAV wavetable (with a `clm` marker, or whole 2048-sample frames, up to 256 of them), never resampled
- **Wavetable editor**: draw your own waves by hand, or cut any audio file (up to 12 s) into a morph table

### 💾 Presets

- **Save and share** a sound as a link (`?preset=<id>`), with a category, tags and a description
- **Browse and search** every preset in one list, sorted by **Popular** (the share of listeners who keep playing a preset for a minute instead of skipping on), New or A–Z, and narrowed by category, tags, features or factory and community presets; your own lists of Favorites, Recent and Mine. A fresh visit opens a random popular preset
- A preset with a clip plays it right from the list; the arrows and Space step through the list and play
- Step through presets with ◀ ▶, back to an empty patch with Init
- **Edit your own presets** later; the edit token stays in your browser
- The tab keeps an unsaved sound when you reload the page
- Duplicate sounds are detected, names are unique, and spam is blocked with Cloudflare Turnstile and rate limits; listens behind Popular pass an invisible Turnstile check too
- Report inappropriate presets. A preset is removed 90 days after it was last saved or opened, unless two listeners stayed with it

### 🎹 Play anywhere

- On-screen piano (multitouch, glissando), the computer keyboard (by the place of a key, so QWERTZ and AZERTY play alike) and the pitch wheel
- **Web MIDI** with input and channel selection, velocity and pitch bend
- **MIDI Clock**: a DAW or a drum machine leads the tempo and starts and stops the clip; a DAW plays Chisper through a virtual MIDI port
- **MIDI Learn**: every knob, switch and choice follows a CC of your controller, with Jump or Pickup takeover; the bindings stay in the browser
- **Mobile layout** with Synth and Keys modes and a clip screen, multitouch and a two-tier keyboard

### 🔒 Privacy

- No accounts. IP addresses are stored only as salted hashes, for rate limits and to count unique listeners.
- Anonymous usage and error reports (PostHog Cloud EU, through this site): which features a page load used, the
  downloads of WAV and MIDI, what failed. No cookies or storage, no IP addresses, no persistent ID, nothing you type
  (preset names, searches, file names).

## Browser support

Current Chrome, Edge, Safari and Firefox, on desktop and mobile (Chrome and Edge 91, Firefox 89, Safari 16.4 or newer). The synth needs AudioWorklet and WebAssembly SIMD, and AudioWorklet needs a secure context: HTTPS or `localhost`. Web MIDI works in Chrome, Edge, Opera and Firefox; Safari and every browser on iOS have none.

## Keyboard shortcuts

| Keys                                  | Action                                  |
| ------------------------------------- | --------------------------------------- |
| `Z` `S` `X` `D` `C` … `M` (`,` … `/`) | Notes from C3 (lower row)               |
| `Q` `2` `W` `3` `E` … `U` (`I` … `]`) | Notes from C4 (upper row)               |
| `↓` `↑`                               | Both rows an octave down or up (0 to 6) |
| `Space`                               | Play or stop the clip                   |
| `Cmd/Ctrl` + `S`                      | Save preset                             |
| `?` (in the piano roll)               | The keys of the piano roll              |

Notes go by the place of a key, not its letter, at velocity 100. They are ignored while a text field has focus or `Cmd/Ctrl` is held.

## Getting started

### Prerequisites

- Node.js (the version is in [`.nvmrc`](.nvmrc)) and npm
- [rustup](https://rustup.rs/): the first build installs the Rust toolchain pinned in [`dsp/rust-toolchain.toml`](dsp/rust-toolchain.toml) with its `wasm32-unknown-unknown` target (`wasm-opt` comes with npm)
- [mkcert](https://github.com/FiloSottile/mkcert) (`brew install mkcert` on macOS) for the local HTTPS certificate of `netlify dev`
- For wavetables, noise samples and presets: two Cloudflare R2 buckets, one with wavetable `.wav` files and one with the noise samples (`scripts/noises`), each with a CORS policy allowing `GET` (see [`.env.example`](.env.example)), and a Postgres database (Neon, Supabase or any other)

### Installation

```bash
git clone https://github.com/qvantor/chisper.git
cd chisper
npm ci
cp .env.example .env   # then fill in the values
mkcert -install        # once per machine: trusts the mkcert CA
npm run certs          # certificate for localhost and your LAN IPs in .certs/
```

Apply the database migrations in order:

```bash
for f in db/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done
```

### Run

```bash
npm start
```

This builds the Rust core and the worklet bundles (and rebuilds them on every change), then starts `netlify dev` (functions on `https://localhost:8888`) and the dev server on [https://localhost:4200](https://localhost:4200) (over the same certificate; plain HTTP without it). The dev server proxies `/api/*`, `/.netlify/*` and `/files/*` to the functions. `netlify dev` doesn't start without the certificate from `npm run certs`; rerun it when your LAN IP changes.

To run only the frontend use `npm run client:start`. The lists of the wavetables and noise samples and the
presets won't load in that mode (the tables of the patch do: they come from the domain of their bucket).

### Environment variables

| Variable                                        | Description                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| `R2_ACCOUNT_ID`                                 | Cloudflare R2 account (its S3 API: the lists of the buckets)                |
| `R2_BUCKET`, `R2_NOISES_BUCKET`                 | R2 buckets of the wavetables and of the noise samples                       |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`      | Keys of an R2 API token (Object Read & Write on both buckets)               |
| `DATABASE_URL`                                  | Postgres connection string (pooled)                                         |
| `NX_PUBLIC_TURNSTILE_SITE_KEY`                  | Cloudflare Turnstile site key, inlined into the client at build time        |
| `TURNSTILE_SECRET`                              | Cloudflare Turnstile secret, used by functions                              |
| `IP_HASH_SALT`                                  | Random string for hashing IPs (`openssl rand -hex 32`)                      |
| `MIN_UNIQUE_USERS`                              | Listeners who stayed before a score can rise over its kind's average        |
| `POPULAR_MIN_USERS`                             | Listeners who stayed a preset needs to be among those a fresh visit opens   |
| `SCORE_PRIOR_LISTENERS`                         | Listeners of its kind's average share added to every preset's score         |
| `REPORT_HIDE_THRESHOLD`                         | Reports (from different IPs, last 180 days) that hide a preset              |
| `NX_PUBLIC_ANALYTICS_KEY`                       | PostHog project key, inlined at build time; empty (keep it so locally): off |
| `POSTHOG_CLI_API_KEY`, `POSTHOG_CLI_PROJECT_ID` | Upload of the source maps in the production builds of Netlify               |
| `RENDERS_AU`, `RENDERS_TABLES`                  | Only for the measurement renders of `scripts/renders` (macOS)               |

`.env.example` ships with Cloudflare test keys that always pass, which is handy for local development.

## Scripts

| Command                  | Description                                                                       |
| ------------------------ | --------------------------------------------------------------------------------- |
| `npm start`              | Functions and dev server together                                                 |
| `npm run client:start`   | Frontend only                                                                     |
| `npm run certs`          | Local HTTPS certificate for `netlify dev` (needs mkcert)                          |
| `npm run build`          | Production build of the synth and the site to `dist/apps/chisper` (needs network) |
| `npm run wasm`           | Rust core of the worklet to WebAssembly (`tmp/wasm`, `tmp/wasm-perf`)             |
| `npm run worklets`       | AudioWorklet and Web Worker bundles with esbuild (`tmp/worklets`)                 |
| `npm run test:all`       | All Jest tests (`npx nx test <project>` for one project)                          |
| `npm run test:scripts`   | Tests of the scripts (`node --test`)                                              |
| `npm run dsp:check`      | `cargo fmt`, `clippy`, `cargo test` and the size budgets of the Rust core         |
| `npm run lint`           | ESLint for all projects                                                           |
| `npm run typecheck`      | `tsc --noEmit` for every app, lib and the functions, `astro check` for the site   |
| `npm run knip`           | Unused files, exports and dependencies                                            |
| `npm run prettier:check` | Formatting check (`prettier:fix` to fix)                                          |
| `npm run precheck`       | Everything CI runs                                                                |
| `npm run build:perf`     | Production build with a test hook for the perf suite (`scripts/bench-perf`)       |
| `npx nx dev site`        | The promo pages and the manual on [http://localhost:4321](http://localhost:4321)  |
| `npx nx run site:verify` | Build of the site and checks of its HTML                                          |

## Tech stack

- **Frontend**: TypeScript, React 19, RxJS, Web Audio API (AudioWorklet), Web Workers, Web MIDI API, antd 6, styled-components, react-query, dnd-kit
- **DSP**: Rust compiled to WebAssembly with SIMD (`no_std`, no wasm-bindgen), binaryen `wasm-opt`; the same bits in every browser
- **Backend**: Netlify Functions (v2, including scheduled functions), Postgres, Cloudflare R2, zod
- **Site**: Astro and MDX, static pages in English, Spanish and German
- **Analytics**: PostHog Cloud EU
- **Tooling**: Nx monorepo, Jest, ESLint, Prettier, knip, cargo clippy and fmt, Playwright benchmarks and browser checks, GitHub Actions (CI and nightly fuzzing)

## Project structure

```
apps/
  chisper/              React app: synth modules, worklets, UI, piano roll, presets client
  site/                 promo pages, the manual and Learn (Astro, en/es/de), merged into the build
libs/
  math/                 number, vector and typed-array helpers, FFT, biquads, the filter and warp designs of the charts
  rxjs-react/           rxModel: RxJS state models bound to React context
  ui-kit/               knobs, faders, charts, piano, analysers, ADSR widget, modulation marks, theme
  preset-schema/        zod schema of presets and clips, normalization, hashing, categories (shared by client and server)
dsp/                    Rust core of the worklet: engine = wavetable-osc (the voices) into chain (the effects in
                        their slots, the master gain, the limiter or the soft clip); the effects limiter, reverb,
                        distortion, compressor and chorus, dsp-core (shared blocks), jsmath (JS Math bit for bit),
                        wasm-rt; golden hashes of their sound, measurements the specs compare it with
netlify/
  functions/            presets and clips API, usage stats, lists of wavetables and noises, scheduled jobs
  tests/                function specs
db/migrations/          Postgres schema
assets/noises/          manifest and sources of the noise samples
scripts/                wasm build, perf suite and benchmarks, browser checks of the core, null test, renders and
                        fits of the measurements, tools for presets, noises and the site, local certificates
```

## Architecture

All state and audio logic live in RxJS **models** (`rxModel` from `libs/rxjs-react`), not in React state. A model holds BehaviorSubjects and Web Audio nodes, exposes actions and wires state to audio in subscriptions. React components only subscribe to it. Models depend on each other through nested providers.

The audio graph:

```mermaid
flowchart LR
  W[Web Worker<br/>band-limited levels] --> S[(Table store)]
  S --> V
  MOD[ENV · LFO · macros · velocity] -.-> V
  subgraph V[Voice, one per note]
    direction LR
    O[Sub + Osc 1 + Osc 2 + Noise] --> F[Filter] --> E[ENV 1]
  end
  V --> FX[FX chain] --> M[Master gain] --> L[Limiter or soft clip] --> OUT((Output))
  MOD -.-> FX
```

The whole path is one AudioWorkletNode on one Rust core compiled to WebAssembly (`dsp/`): every voice (both oscillators with their unison voices, the noise, the sub, the filter, the envelopes and the modulation), then the effects, the master gain and the limiter or the soft clip; the voices are summed into the chain inside the core, and only the output crosses to JavaScript. A Web Worker builds the band-limited levels of each wavetable and streams them to a table store on the audio thread, which all voices share. The core gives the same bits in every browser and in Node, and golden hashes of its output (`dsp/goldens/`) keep the sound from changing by accident.

Note input from the on-screen piano, QWERTY, MIDI and the clip (played by a worker clock, 50 ms ahead) goes through one shared input controller. Synth state is serialized into presets through a snapshot plugin and validated by the shared zod schema.

See [CLAUDE.md](CLAUDE.md) for a detailed walkthrough of the models, the audio graph, the Rust core, snapshots and the presets API.

## Contributing

Contributions are welcome! To get started:

1. Fork the repo and create a branch from `main`.
2. Make your changes. New features need tests (see the existing `*.spec.ts` files; Rust has its own `cargo test`). A change of what the synth shows or does updates the manual (`apps/site`) in all three languages.
3. Run `npm run precheck`: formatting, types, lint, knip, the Rust checks and tests must pass, the same checks CI runs on every PR. A change of the sound of the Rust core needs its golden hashes recorded again (`UPDATE_GOLDENS=1`, see [CLAUDE.md](CLAUDE.md)).
4. Open a pull request.

Found a bug or have an idea? [Open an issue](https://github.com/qvantor/chisper/issues).

## License

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE): use, change and share it for any noncommercial purpose (personal use, hobby projects, research, education, nonprofit organizations). Commercial use needs a separate license: [contact the author](https://github.com/qvantor).

Earlier versions were released under the Apache License 2.0 and stay under it. Third-party code and its licenses are listed in [NOTICE](NOTICE).
