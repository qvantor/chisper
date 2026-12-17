// `npm run wasm`: the Rust cores of the worklets (dsp/) into tmp/wasm/<name>.wasm, and with the counters of the
// perf build (the cargo feature `perf`, as __PERF__) into tmp/wasm-perf/<name>.wasm (`build:perf` and the specs).
// cargo builds them (dsp/rust-toolchain.toml: the toolchain and wasm32-unknown-unknown), wasm-opt -O3 of binaryen
// (a devDependency) shrinks them, never with fast-math: the bits stay those of the TS cores.
// --only=prod builds tmp/wasm alone (build, client:start), --only=perf tmp/wasm-perf alone (build:perf, the specs);
// --sizes prints their gzip sizes, --check-sizes fails over the budget of a module (CI), --watch builds them
// again on every change of dsp/ (client:start)
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, watch } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

const DSP = 'dsp';
const OUT = 'tmp/wasm';
const OUT_PERF = 'tmp/wasm-perf';
// the cores: crate, its bundle (the worklet bundle of the same name embeds it), the gzip budget (bytes, about 10%
// over the size of the port: dlmalloc, the tables of jsmath and the fmt the panic sites still reference are ~12 KB)
const CORES = [
  // the one core of the one node: the voices and the store of their tables (the crate wavetable-osc) into the chain
  // (the effects, their slots and their modulation, the delay, the master and the limiter). The runtime once,
  // where the two modules had it twice: 167.2 KB, they were 74.0 and 110.1; 178.2 KB with the spans of the filter of
  // a voice as lines (their coefficients a step on at every refresh in each of its loops, the lines taken); 182.5 KB
  // with the loops of a filter at rest apart from those of its lines (in one, a chord at rest was 3 % slower);
  // 187.0 KB with the EQ (a sixth slot, its unit and the lines of its bands); 192.5 KB with the warp of the
  // oscillators (the pass of the phases of a span through its map, a read loop a shape on them); 193.5 KB with its
  // knob through a one-pole and the edge of PWM a line (a pass of its own); 196.4 KB with the levels of a bend of
  // a < 0 sample by sample (the pass of its phases and of their shares of two levels, the loop of a span of them);
  // 198.3 KB with the warped mix of a still voice of such a bend (its cycle built once that way, read as a mix);
  // 199.8 KB with the loop of the voices of a warp apart from the one of no warp (render_voices_warped); 200.4 KB
  // with the passes of a warped mix over half its cycle, the rest their mirror (render_warped_cycle); 203.0 KB with
  // the cycle of a warped mix kept for the voices of a unison (its fill, the pass of the levels of its slopes, the
  // shares of a pitch and the mix of them: fill_warped_cycle, apply_warped_cycle); 203.1 KB with a build of a cycle
  // kept at its own cost in the budget (what a mix is built of worked out before the budget is asked: warped_plan);
  // 203.4 KB with a fade cut with its segment where the levels jump (render_cuts_warped); 204.3 KB with a table
  // under a still map read in one loop (render11_mapped: a voice held on PWM 6 % faster, on Bend + 2 %); 206.3 KB with
  // the macros of the node as sources of the routes of the voices and of the chain (Macros, the levels that wait
  // for their frames: Shared::set_macros, render_macros; the levels of the chain at the points: level_at); 207.4 KB
  // with the passes of the reverb four samples at a time (its early reflections, its shelves, its output: a
  // quarter less time) and the laws of a hall at the top of its Size and its Damp; 209.8 KB with the delay of the
  // Audio Unit (a segment of it in one loop of four samples from the rings into them, the passes of the plain order
  // beside it for a knob that moves: 59 % faster at rest; that loop from an odd sample too and the pairs of its
  // bandpass kept through a new design; the time of the delay and the offsets of its channels through the one-pole
  // of the Audio Unit at the points of their lines: `Smoothing`, a loop of their own, in the loop of every line the
  // lines of the EQ and of a mix were 5 % slower); 216.3 KB with the FX Filter (a seventh slot, its unit: its
  // knobs, Pan as two filters mixed in the lanes, the crossfade of a type, the level and the mix inside, the lines
  // of its routes) on the spans of the model types of a filter in dsp-core (model_spans: the filter of a voice and
  // of the chain run on them); 226.0 KB with the fast lines of those filters (a span whose cutoff goes further than
  // JUMP times in pieces, a line that steps every sample in loops of their own beside those of the refreshes:
  // fine_line, fine_pair_samples, fine_group_samples; a sample of them a call of its own was 3.2 KB less); 226.5 KB
  // with the first span of a note of a voice from the design of its start (Pass::start); 228.3 KB with a retrigger
  // that cuts the pass of that filter (Pass::cut, the points of the routes of its knobs there: Modulation::apply is no
  // longer inlined in the block of a voice, a call of its own; inlined always, 4.8 KB more; the points of a retrigger
  // in a function of their own, 1 KB more); 228.9 KB with the levels of the LFOs of a voice at the points of that cut
  // pass (LfoBlock::cut: its points run again from the state of the block, a function of their own; the LFOs of a
  // voice no longer inlined in its block); 229.2 KB with the knobs of those LFOs worked out at the points of that pass
  // too, besides those of the block (the routes of the knobs of an LFO given the retrigger: Modulation::apply);
  // 232.6 KB with a block of no retrigger as fast as before them: Modulation::apply inlined in the block of a voice
  // again (always), the points of a cut a copy of its loop of their own (apply_cut, cold: one for the routes of a
  // voice, one for those of its LFOs; LfoBlock::points_cut the same). A call of its own, the routes of a voice were 2
  // to 3 % slower in every block (`voice u1 routed` of the perf suite); 237.9 KB with the lines of those filters a
  // step every sample (advance_line in every sample of the loops of their lines, the steps of a saturating section on
  // their way from a refresh: line_refresh, line_steps); 238.1 KB with those steps on their way over the edge of a
  // span (a note that starts between two refreshes) and a fresh note's from the design of its start (keep_fresh, cold:
  // inlined before and after the spans of every loop of them, 0.7 KB more); 258.5 KB with the curves of those lines
  // where a fast LFO moves Res (ModelSlot::bend, Bend: what a type curves along a cubic through the designs of its
  // spans, three adds a sample a coefficient, in loops of their own beside those of the lines: curve_line,
  // curve_line_plain 1.8 KB, curve_pair_samples, curve_group_samples 5.6 KB, two pairs of ladders in one loop; next to
  // a lane FINE the fine loops call it, 0.3 KB less than a copy in each); 259.4 KB with a queue of the macros of their
  // own for both halves (macros.rs: the pieces of an automation from their frames inside a block, a level of now that
  // forgets the pieces of its macro; Glided::glide_piece); 259.5 KB with what is taken counted for each macro apart
  // (Shared::macro_epochs: a piece wakes the routes of the voices that read its macro alone); 262.8 KB with the pan of
  // the oscillators (a still one in the gains of the voices on their way into the bus, the centre voice a pass of its
  // own: pan_centre; one that moves, or off that way, in the mixes of the voices: mix_osc_panned, the pan of
  // mix_blend) and a voice at a gain of 0 (a side of a pan at its end) not rendered, its loops stepping its phase
  // alone (fixed_end, stepped_end: not inlined), mix_osc_panned in the lanes of doubles (one loop: a copy for each of
  // a pan that moves and a width cost 0.5 KB more); 264.3 KB with the Env of an LFO (lfo.rs of dsp-core, both
  // halves: its pass counted at the points across the anchors of the clock, its end held or looped from a point,
  // its Phase a place on the pass); 265.4 KB with the soft clip of the master in place of the limiter (clipper.rs: its
  // curve once, the group of four short of a block through the same loop; the fades of a switch of the last stage
  // a cold function of their own, fade_stage); 270.0 KB with Quantize of the warp (the phases of a span in its steps
  // and whether one jumps there: quantize_phases, the first segment of a note with none before it; the jumps smoothed
  // only then, a group with none skipped under a still knob: smooth_steps; a table and the levels of a pitch read on
  // them: render_table_quantized, render_levels_quantized; a still knob of few edges smoothed in windows around them:
  // smooth_windows, the passes of smooth_steps inlined into it, a call of them cost a moving knob 5 %; the samples
  // either side of a segment read as the segments there play them: the share of the next level held within 0..1, the
  // frame of a fade before it begins alone); 273.7 KB with Sync of the warp (its slave running: the drifts of a span
  // summed in the lanes, sync_pass, and its own wrapper, sync_phases: in one function with the passes of the other
  // maps, 0.1 KB less, their LFO cases paid 3 to 6 %; the drifts of the voices carried from a block to the next,
  // sync_block, sync_drift; the loop of warped voices an instance of its own for Sync, render_voices_warped::<true>,
  // 1.8 KB: the drifts in the loop of the other modes cost their LFO cases 2 to 5 %; a silent table restarts its
  // slaves, the version that fades out into one keeps them: sync_keeps); 274.3 KB with the phase of the sample before a
  // segment of Sync as its lanes played it, not rebuilt from the phase of the doubles (lane_at: a moving pitch whose
  // wrap falls between two segments, the drift of the slave on for a cycle); 276.1 KB with NOTE (note.rs: the curve of
  // the node, the level of a voice at the points of its routes, a line to a new one or a glide of x as its pitch; the
  // motions of a block and the points of the curve in room allocated with them: arrays of them were 3.8 KB of stores
  // of the constructors; a glide of NOTE that takes a voice over from where it is, the jump of its motion faded, and
  // ends on the curve of the node at its x: `end`); 278.3 KB with S&H of the LFOs (a hash a step of the stream of the
  // seed of a voice, its steps counted at the points as the pass of Env, the glide of Smooth: `step` of lfo.rs, out of
  // line; the share of S&H in the crossfades of a state; the seed of a voice, of a retrigger and of the note of the
  // chain; its Phase unwrapped, the turns of the clock without a note, a pass of Env held through a crossfade with it);
  // 279.6 KB with the tube of the distortion (a chain of its own for the fades between two modes, the loop of its
  // points: a division a point, the lines of the floor and the knee of its curve over a block); 280.6 KB with the
  // tone, the level and the DC blocker of the distortion in one loop, the last FIR of a chain alone in it (a loop of
  // its own for the chains of a fade), its gains and their lines kept while the knobs rest; 287.7 KB with PD of the
  // other oscillator (the voices of the one it reads into taps of their own before it: render_osc of Pd::Taps, the
  // crossfade of their versions on the taps, their sound into the voice after it in the order of the bus: mix_taps,
  // the mix of the channels of an oscillator a function of its own for both, mix_channels; the loop of the voices it
  // moves, render_voices_pd, their phases and the levels of each sample, pd_phases, the read of a segment of them as a
  // bend of a < 0 reads its own, a copy of it, render_pd_warped: the bend keeps its function as it was; the depth
  // through a one-pole of its own, the segments on the grid of the node; at rest none of it: pd_rests); 288.0 KB with
  // the knob read between the points of its routes on that grid and PD of each other changing hands without a jump
  // (the depth of the one that carried fades out: Pd::Fading); 288.4 KB with the version, the pan and the mute of an
  // oscillator inlined into its render again (out of it the voices without PD paid 1 to 3 % for the calls); 288.6 KB
  // with the taps of PD an arm of the match of the channels (checked before it, every voice of no PD paid 1 to 2 %);
  // 288.8 KB with the unison of the carrier of PD kept at no detune (cut_unisons, before the start of the sources:
  // Osc::start without it unrolled its loop over the voices, its sines of the detune in each, 1.8 KB, out of line now);
  // 292.3 KB with the taps of PD an instance of the loop of the voices of a warp of their own
  // (render_voices_warped::<false, true>, Sync by its mode: the arms of the taps in the loop of the others cost Sync 1
  // to 2 %, a chord on Bend + 1 %); 292.7 KB with the read of a segment of two levels inlined into the read of a bend
  // of a < 0 again (render21_shared_warped: a call of its own once PD read it too), a copy of it for PD
  // (render21_shared_pd: inlined into its read, a voice at a deep knob was 3 % slower); 293.5 KB with the read of
  // the knob of PD and its depth out of render_osc (pd_start, pd_levels: in it they cost Sync 0.4 %)
  { crate: 'engine', name: 'engine', budget: 293600 },
  // jsmath exported to the specs (not bundled)
  { crate: 'jsmath-check', name: 'jsmath-check', budget: null },
];

const args = process.argv.slice(2);
const require = createRequire(import.meta.url);
const wasmOpt = join(dirname(require.resolve('binaryen/package.json')), 'bin', 'wasm-opt');

const run = (command, commandArgs, options = {}) => {
  const { status, error } = spawnSync(command, commandArgs, { stdio: 'inherit', ...options });
  if (error)
    throw new Error(`${command}: ${error.message}${error.code === 'ENOENT' ? ' (is it installed?)' : ''}`);
  if (status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed (${status})`);
};

const artifact = (targetDir, crate) =>
  join(DSP, targetDir, 'wasm32-unknown-unknown', 'release', `${crate.replace(/-/g, '_')}.wasm`);

const cargo = (perf) => {
  const packages = CORES.flatMap(({ crate }) => ['-p', crate]);
  const features = perf
    ? [
        '--features',
        CORES.filter((c) => c.budget)
          .map((c) => `${c.crate}/perf`)
          .join(','),
      ]
    : [];
  const targetDir = perf ? 'target/perf' : 'target';
  run(
    'cargo',
    [
      'build',
      '--release',
      '--target',
      'wasm32-unknown-unknown',
      '--target-dir',
      targetDir,
      ...packages,
      ...features,
    ],
    // in dsp/: rustup reads the toolchain of dsp/rust-toolchain.toml from the working directory
    { cwd: DSP }
  );
  return targetDir;
};

// the functions of a core -O3 doesn't inline (patterns of their names in the build of cargo): the render of each
// source of a voice (the noise, the sub) stays a function of its own (inlined into Voice::process, its one caller, its loops would share
// the registers of everything else the voice does in a block); so do the spans of the filter of a voice alone
// (inlined into run_alone, next to the design of a span: a third slower), its fast lines (fine_*) and its curves
// (curve_*: inlined into the lines of the pairs and groups, next to the designs of their spans); so do the pass of a warped voice and its
// reads of a span (render_voices calls them where a voice is warped alone: inlined, each of its callers had a copy),
// the levels of a bend sample by sample too, and the loop of the voices of a warp (render_voices_warped: inlined into
// render_voices, the voices of no warp were 3 to 7 % slower; render_voices_pd, of PD, alike, its phases, pd_phases, and
// the read of a segment of them, render_pd_warped, and of two levels, render21_shared_pd). The soft clip of the master
// (a channel of it: one copy of its curve) and the fade of a switch of the last stage (cold: inlined into the block of
// the chain, its one caller, it was 1.2 KB in the path of the limiter) too
const NO_INLINE = {
  engine: [
    '*Noise11render_into*',
    '*Sub11render_into*',
    '*model_spans10model_span*',
    '*model_spans10model_line*',
    '*model_spans16model_line_plain*',
    '*model_spans9fine_line*',
    '*filter17fine_pair_samples*',
    '*filter18fine_group_samples*',
    '*model_spans10curve_line*',
    '*model_spans16curve_line_plain*',
    '*filter18curve_pair_samples*',
    '*filter19curve_group_samples*',
    '*warp11warp_phases*',
    '*warp11sync_phases*',
    '*voice12segment_warp*',
    '*voice18render_span_warped*',
    '*voice18render_fade_warped*',
    '*warp12local_phases*',
    '*voice19render_local_warped*',
    '*voice16render_pd_warped*',
    '*voice18render21_shared_pd*',
    '*voice20render_voices_warped*',
    '*voice16render_voices_pd*',
    '*voice8pd_start*',
    '*voice9pd_levels*',
    '*warp9pd_phases*',
    '*voice19render_table_mapped*',
    '*voice19render_jumps_warped*',
    '*clipper7channel*',
    '*Chain10fade_stage*',
    '*warp15quantize_phases*',
    '*warp12smooth_steps*',
    '*voice22render_table_quantized*',
    '*voice23render_levels_quantized*',
  ],
};

const optimize = (from, to, crate) => {
  // the features of the module from its target_features section; -O3, no --fast-math
  const kept = (NO_INLINE[crate] ?? []).map((pattern) => `--no-inline=${pattern}`);
  run(wasmOpt, [from, ...kept, '-O3', '--detect-features', '-o', to]);
};

const only = args.find((arg) => arg.startsWith('--only='))?.slice('--only='.length);
const VARIANTS = [
  [false, OUT],
  [true, OUT_PERF],
].filter(([perf]) => !only || only === (perf ? 'perf' : 'prod'));

const build = () => {
  const started = Date.now();
  for (const [perf, out] of VARIANTS) {
    const targetDir = cargo(perf);
    mkdirSync(out, { recursive: true });
    for (const { crate, name } of CORES) {
      const from = artifact(targetDir, crate);
      if (crate === 'jsmath-check') copyFileSync(from, join(out, `${name}.wasm`));
      else optimize(from, join(out, `${name}.wasm`), crate);
    }
    // a core that is no more (one a crate of CORES took in) is not left for a spec or a bench to load in its place
    for (const file of readdirSync(out)) {
      if (file.endsWith('.wasm') && !CORES.some(({ name }) => file === `${name}.wasm`))
        rmSync(join(out, file));
    }
  }
  const into = VARIANTS.map(([, out]) => out).join(' and ');
  console.log(`wasm: ${CORES.length} cores into ${into} in ${Date.now() - started} ms`);
};

const sizes = (check) => {
  let over = false;
  for (const { name, budget } of CORES) {
    if (budget === null) continue;
    const file = join(OUT, `${name}.wasm`);
    if (!existsSync(file)) throw new Error(`${file} is missing: run \`npm run wasm\``);
    const bytes = readFileSync(file);
    const gzip = gzipSync(bytes, { level: 9 }).length;
    const fits = gzip <= budget;
    over ||= !fits;
    console.log(`${name}.wasm: ${bytes.length} bytes, ${gzip} gzip (budget ${budget})${fits ? '' : ' OVER'}`);
  }
  if (check && over) {
    console.error('a wasm core is over its gzip budget (scripts/wasm.mjs)');
    process.exit(1);
  }
};

if (args.includes('--sizes') || args.includes('--check-sizes')) sizes(args.includes('--check-sizes'));
else {
  build();
  if (args.includes('--watch')) {
    let timer = null;
    watch(DSP, { recursive: true }, (_, file) => {
      if (!file || file.startsWith('target')) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          build();
        } catch (error) {
          console.error(error.message);
        }
      }, 200);
    });
  }
}
