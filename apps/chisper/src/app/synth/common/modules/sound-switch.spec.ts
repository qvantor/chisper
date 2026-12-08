import { applySnapshot, getSnapshot } from '../../../app';
import { chainNode, chainPosts } from '../../../../test-utils/chain-node';
import { createFx, createSynth, initModel, stopModels } from '../../../../test-utils/models';
import { voiceEvents } from '../../../../test-utils/voice-events';
import { soundSwitch } from './sound-switch';

// the wavetable oscillator loads its module asynchronously
const flush = () => new Promise((resolve) => setTimeout(resolve));

const setup = async ({ running = true } = {}) => {
  const modules = createSynth();
  const [{ audioCtx, chain, wavetables }] = modules.synthCore;
  const fx = createFx(modules.synthCore, modules.modulation, modules.lfos, modules.transport).fx;
  await flush();
  jest.useFakeTimers();
  // the clock of the context, moved by the spec
  let now = 1;
  Object.defineProperty(audioCtx, 'currentTime', { get: () => now, configurable: true });
  Object.defineProperty(audioCtx, 'state', {
    get: () => (running ? 'running' : 'suspended'),
    configurable: true,
  });
  const synthActions = modules.synth[1] as Pick<(typeof modules.synth)[1], 'pause' | 'resume'>;
  // the voices of the notes played; the voices node tells one has ended
  const { voices, end } = voiceEvents(audioCtx, wavetables);
  const [, { onPress }] = modules.inputController;
  const pause = jest.spyOn(synthActions, 'pause');
  const resume = jest.spyOn(synthActions, 'resume');
  const clear = jest.spyOn(fx[1] as Pick<(typeof fx)[1], 'clear'>, 'clear');
  // the chain forgets the tails of its effects and its limiter in one message
  const clearChain = jest.spyOn(chain, 'clear');
  // the output of the chain: faded out by a mute, opened by an unmute
  const mute = jest.spyOn(chain, 'mute');
  const unmute = jest.spyOn(chain, 'unmute');
  const [osc1, osc2] = [modules.osc1[0], modules.osc2[0]];
  // the tables of both oscillators in the store (createSynth loads none: a loader that never resolves)
  [osc1, osc2].forEach(({ $waveTableLoading, $tableProgress }) => {
    $waveTableLoading.next(false);
    $tableProgress.next(null);
  });
  wavetables.$tables.next({ [osc1.id]: 'stored', [osc2.id]: 'stored' });
  const [{ $progress, $switching }, { switchSound }] = initModel(
    soundSwitch({
      synthCore: modules.synthCore,
      synth: modules.synth,
      fx,
      oscillator: [modules.osc1, modules.osc2],
      noise: modules.noise,
      sub: modules.sub,
    }),
    'soundSwitch',
    undefined
  );
  // the context renders up to `time`, the poll sees it after `ms`
  const render = (time: number, ms = 10) => {
    now = time;
    jest.advanceTimersByTime(ms);
  };
  // the order of the last call of a mock among all the mocks
  const last = (mock: jest.SpyInstance) => mock.mock.invocationCallOrder.at(-1) ?? 0;
  // the output opened again: an unmute after the mute
  const opened = () => last(unmute) > last(mute);
  // what the chain was told in the node of the engine since the switch model started (not the events of its
  // voices)
  const node = chainNode(audioCtx);
  const told = chainPosts(node).length;
  const messages = () => chainPosts(node).slice(told);
  return {
    switchSound,
    $progress,
    $switching,
    onPress,
    voices,
    end,
    osc1,
    osc2,
    noise: modules.noise,
    sub: modules.sub,
    wavetables,
    mute,
    unmute,
    messages,
    last,
    pause,
    resume,
    clear,
    clearChain,
    render,
    opened,
    synthCore: modules.synthCore,
  };
};

afterEach(() => jest.useRealTimers());

describe('soundSwitch', () => {
  it('fades the output out and pauses the voices, applies the preset once the fade is rendered', async () => {
    const { switchSound, mute, messages, pause, clear, clearChain, render, opened } = await setup();
    const apply = jest.fn();

    switchSound(apply);

    expect(mute.mock.calls).toEqual([[0.02]]);
    // (with the time of the context: the fade ends 20 ms after it)
    expect(messages()).toEqual([{ mute: 0.02, at: 1 }]);
    expect(pause).toHaveBeenCalledTimes(1);
    render(1.01);
    expect(apply).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();

    render(1.02);
    expect(apply).toHaveBeenCalledTimes(1);
    // after it: the effects start at the knobs of the preset, from those before Time of the delay would glide
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear.mock.invocationCallOrder[0]).toBeGreaterThan(apply.mock.invocationCallOrder[0]);
    // the tails of the effects and the limiter are forgotten together: one message to the chain
    expect(clearChain).toHaveBeenCalledTimes(1);
    expect(messages().at(-1)).toEqual({ clear: true });
    expect(opened()).toBe(false);
  });

  it('keeps the soft clip of the master the settings chose: no part of a preset, the node told nothing of it', async () => {
    const { switchSound, synthCore, messages, render, opened } = await setup();
    const [{ $masterStage }, { setMasterStage }] = synthCore;
    setMasterStage('clipper');
    expect(messages()).toEqual([{ masterStage: 'clipper' }]);
    // (a setting of the machine: not in the snapshot of a preset)
    expect(JSON.stringify(getSnapshot())).not.toMatch(/masterStage|clipper/);

    switchSound(() => applySnapshot({}));
    render(1.02);
    render(1.03);

    expect(opened()).toBe(true);
    expect($masterStage.value).toBe('clipper');
    // faded out, cleared and opened as through the limiter, the stage left as it is
    expect(messages().filter((message) => 'masterStage' in message)).toEqual([{ masterStage: 'clipper' }]);
    expect(messages().slice(-2)).toEqual([{ clear: true }, { unmute: true }]);
  });

  it('applies the preset once the voices it faded out have ended: their processors see the gate late', async () => {
    const { switchSound, onPress, voices, end, render } = await setup();
    onPress([4, 'C']);
    onPress([4, 'E']);
    const apply = jest.fn();
    switchSound(apply);
    render(1.03);
    expect(apply).not.toHaveBeenCalled();
    end(voices()[0]);
    render(1.035);
    expect(apply).not.toHaveBeenCalled();
    end(voices()[1]);
    render(1.04);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('a voice that never ends is waited for 200 ms at most', async () => {
    const { switchSound, onPress, render } = await setup();
    onPress([4, 'C']);
    const apply = jest.fn();
    switchSound(apply);
    render(1.1, 180);
    expect(apply).not.toHaveBeenCalled();
    render(1.2, 30);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('opens the output after the clear messages reached the worklets, then the keys start on the preset', async () => {
    const { switchSound, mute, unmute, messages, last, resume, render, opened } = await setup();
    switchSound(jest.fn());
    render(1.02);
    render(1.025);
    expect(opened()).toBe(false);
    expect(resume).not.toHaveBeenCalled();

    render(1.03);

    expect(opened()).toBe(true);
    expect(unmute).toHaveBeenCalledTimes(1);
    // the clear reached the chain before its output opened
    expect(messages().slice(-2)).toEqual([{ clear: true }, { unmute: true }]);
    // at once: nothing sounds before it, a fade would take the attacks of the keys
    expect(resume.mock.invocationCallOrder[0]).toBeGreaterThan(last(unmute));
    // over: the next preset fades out again
    switchSound(jest.fn());
    expect(mute).toHaveBeenCalledTimes(2);
  });

  it('tells it switches from the switch to the output opened, a switch that replaces one keeping it on', async () => {
    const { switchSound, $switching, osc1, render, opened } = await setup();
    const states: boolean[] = [];
    $switching.subscribe((switching) => states.push(switching));
    expect($switching.value).toBe(false);

    switchSound(jest.fn());
    switchSound(jest.fn());
    expect($switching.value).toBe(true);
    render(1.02);
    // a preset while silent: applied at once, the wait starts again
    switchSound(() => osc1.$waveTableLoading.next(true));
    render(1.03);
    expect($switching.value).toBe(true);
    osc1.$waveTableLoading.next(false);
    render(1.04);

    expect(opened()).toBe(true);
    expect($switching.value).toBe(false);
    expect(states).toEqual([false, true, false]);
  });

  it('tells the switch over when the output opens at MAX_SILENCE, a table still loading', async () => {
    const { switchSound, $switching, osc1, render } = await setup();
    switchSound(() => osc1.$waveTableLoading.next(true));
    render(1.02);
    render(2, 1980);
    expect($switching.value).toBe(true);
    render(2, 20);
    expect($switching.value).toBe(false);
  });

  it('a preset chosen during the fade replaces the one waiting for it', async () => {
    const { switchSound, pause, render } = await setup();
    const [first, second] = [jest.fn(), jest.fn()];
    switchSound(first);
    switchSound(second);
    render(1.02);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('a preset chosen while silent is applied at once, the wait starts again', async () => {
    const { switchSound, osc1, clear, resume, render, opened } = await setup();
    switchSound(jest.fn());
    render(1.02);
    // the next one loads a table
    const next = jest.fn(() => osc1.$waveTableLoading.next(true));

    switchSound(next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(2);
    render(1.1);
    expect(opened()).toBe(false);
    osc1.$waveTableLoading.next(false);
    render(1.11);
    expect(opened()).toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('stays silent until the tables of the oscillators on are in the store', async () => {
    const { switchSound, osc1, wavetables, render, opened } = await setup();
    switchSound(() => osc1.$waveTableLoading.next(true));
    render(1.02);
    render(1.2);
    expect(opened()).toBe(false);
    // loaded: its frames go to the worker, the store hasn't answered yet
    osc1.$waveTableLoading.next(false);
    wavetables.$tables.next({ ...wavetables.$tables.value, [osc1.id]: 'sending' });
    render(1.3);
    expect(opened()).toBe(false);

    wavetables.$tables.next({ ...wavetables.$tables.value, [osc1.id]: 'refused' });
    render(1.31);
    // refused (or failed): the version before plays
    expect(opened()).toBe(true);
  });

  it('an oscillator that is off is not waited for', async () => {
    const { switchSound, osc2, render, opened } = await setup();
    expect(osc2.$active.value).toBe(false);
    switchSound(() => osc2.$waveTableLoading.next(true));
    render(1.02);
    render(1.03);
    expect(opened()).toBe(true);
  });

  it('waits for the sample of the noise on, not for one that is off', async () => {
    const { switchSound, noise, wavetables, render, opened } = await setup();
    const [model] = noise;
    // off: its sample loading is not waited for
    switchSound(() => model.$sampleLoading.next(true));
    render(1.02);
    render(1.03);
    expect(opened()).toBe(true);
    switchSound(() => {
      model.$active.next(true);
      model.$sampleLoading.next(true);
    });
    render(1.05);
    render(1.06);
    expect(opened()).toBe(false);
    model.$sampleLoading.next(false);
    wavetables.$tables.next({ ...wavetables.$tables.value, [model.id]: 'sending' });
    render(1.07);
    expect(opened()).toBe(false);
    wavetables.$tables.next({ ...wavetables.$tables.value, [model.id]: 'stored' });
    render(1.08);
    expect(opened()).toBe(true);
  });

  it('waits for the table of the shape of the sub on, not for the sine nor for a sub that is off', async () => {
    const { switchSound, sub, wavetables, render, opened } = await setup();
    const [, actions] = sub;
    // off: its shape is not sent, not waited for
    switchSound(() => actions.setShape('saw'));
    render(1.02);
    render(1.03);
    expect(opened()).toBe(true);
    // on: the shape sent, waited for until it is stored
    switchSound(() => actions.toggleActive());
    wavetables.$tables.next({ ...wavetables.$tables.value, 'sub:saw': 'sending' });
    render(1.05);
    render(1.06);
    expect(opened()).toBe(false);
    wavetables.$tables.next({ ...wavetables.$tables.value, 'sub:saw': 'stored' });
    render(1.07);
    expect(opened()).toBe(true);
    // the sine: at once
    switchSound(() => actions.setShape('sine'));
    render(1.09);
    render(1.1);
    expect(opened()).toBe(true);
  });

  it('a table that never comes keeps it silent for MAX_SILENCE at most', async () => {
    const { switchSound, osc1, resume, render, opened } = await setup();
    switchSound(() => osc1.$waveTableLoading.next(true));
    render(1.02);
    render(2, 1980);
    expect(opened()).toBe(false);
    render(2, 20);
    expect(opened()).toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('a clock that does not move (an iOS interruption) is waited for 200 ms at most', async () => {
    const { switchSound, render } = await setup();
    const apply = jest.fn();
    switchSound(apply);
    render(1, 190);
    expect(apply).not.toHaveBeenCalled();
    render(1, 10);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('a clock that stands after the preset is applied is waited for 200 ms at most too', async () => {
    const { switchSound, resume, render, opened } = await setup();
    switchSound(jest.fn());
    render(1.02);
    // the clock stands from here on
    render(1.02, 190);
    expect(opened()).toBe(false);
    render(1.02, 10);
    expect(opened()).toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('a preset that throws still forgets the sound before and opens the output, its error goes on', async () => {
    const { switchSound, mute, clear, clearChain, resume, render, opened } = await setup();
    const error = new Error('broken preset');
    switchSound(() => {
      throw error;
    });

    expect(() => render(1.02)).toThrow(error);

    expect(clear).toHaveBeenCalledTimes(1);
    expect(clearChain).toHaveBeenCalledTimes(1);
    render(1.03);
    expect(opened()).toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
    // over: the next preset fades out again
    switchSound(jest.fn());
    expect(mute).toHaveBeenCalledTimes(2);
  });

  it('a preset that throws while silent: the error reaches its caller, the output opens all the same', async () => {
    const { switchSound, clear, resume, render, opened } = await setup();
    switchSound(jest.fn());
    render(1.02);
    const error = new Error('broken preset');

    expect(() =>
      switchSound(() => {
        throw error;
      })
    ).toThrow(error);

    expect(clear).toHaveBeenCalledTimes(2);
    render(1.03);
    expect(opened()).toBe(true);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('a context that does not run is not waited for: applied and opened at once', async () => {
    const { switchSound, $switching, pause, resume, opened } = await setup({ running: false });
    const apply = jest.fn(() => expect($switching.value).toBe(true));
    switchSound(apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(opened()).toBe(true);
    expect($switching.value).toBe(false);
    expect(resume).toHaveBeenCalledTimes(1);
    // over: the next one pauses again
    switchSound(jest.fn());
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('stopped, it waits for nothing', async () => {
    const { switchSound, render } = await setup();
    const apply = jest.fn();
    switchSound(apply);
    stopModels();
    render(1.1);
    expect(apply).not.toHaveBeenCalled();
  });

  describe('its progress', () => {
    it('is 0 until the next sound is applied, then how far the tables of the oscillators on are loaded', async () => {
      const { switchSound, $progress, osc1, osc2, render } = await setup();
      expect($progress.value).toBeNull();
      expect(osc2.$active.value).toBe(false);
      switchSound(() => {
        osc1.$tableProgress.next(0);
        osc2.$tableProgress.next(0);
      });
      expect($progress.value).toBe(0);
      render(1.01);
      expect($progress.value).toBe(0);

      render(1.02);
      expect($progress.value).toBe(0);
      osc1.$tableProgress.next(0.45);
      expect($progress.value).toBe(0.45);
      // (off: not waited for)
      osc2.$tableProgress.next(0.9);
      expect($progress.value).toBe(0.45);
      osc2.$tableProgress.next(null);
      osc1.$tableProgress.next(0.95);
      expect($progress.value).toBe(0.95);
      osc1.$tableProgress.next(null);
      expect($progress.value).toBeNull();
      // over: a later load is no switch
      osc1.$tableProgress.next(0.5);
      expect($progress.value).toBeNull();
    });

    it('takes the mean of every source on, a played one counts whole', async () => {
      const { switchSound, $progress, osc1, osc2, noise, render } = await setup();
      const [model] = noise;
      switchSound(() => {
        osc2.$active.next(true);
        model.$active.next(true);
        osc1.$tableProgress.next(0.3);
        model.$sampleProgress.next(0.6);
      });
      render(1.02);
      expect($progress.value).toBeCloseTo((0.3 + 1 + 0.6) / 3);
      osc1.$tableProgress.next(null);
      expect($progress.value).toBeCloseTo((1 + 1 + 0.6) / 3);
      model.$sampleProgress.next(null);
      expect($progress.value).toBeNull();
    });

    it('ends at once with a sound that loads nothing, or has no source on', async () => {
      const { switchSound, $progress, osc1, render } = await setup();
      switchSound(jest.fn());
      render(1.02);
      expect($progress.value).toBeNull();

      render(3, 2000);
      switchSound(() => osc1.$active.next(false));
      expect($progress.value).toBe(0);
      render(3.02);
      expect($progress.value).toBeNull();
    });

    it('leaves out a source turned on after the sound is applied and a load after one that ended', async () => {
      const { switchSound, $progress, osc1, osc2, noise, render } = await setup();
      const [model] = noise;
      switchSound(() => {
        model.$active.next(true);
        // (its sample played: whole)
        model.$sampleProgress.next(null);
        osc1.$tableProgress.next(0.2);
      });
      render(1.02);
      expect($progress.value).toBeCloseTo((0.2 + 1) / 2);
      // a sample picked, an oscillator turned on with a table loading
      model.$sampleProgress.next(0);
      model.$sampleProgress.next(0.3);
      osc2.$active.next(true);
      osc2.$tableProgress.next(0.1);
      expect($progress.value).toBeCloseTo((0.2 + 1) / 2);
      osc1.$tableProgress.next(0.6);
      expect($progress.value).toBeCloseTo((0.6 + 1) / 2);
      osc1.$tableProgress.next(null);
      expect($progress.value).toBeNull();
    });

    it('counts a load replaced by another (its progress went down) and a failed one as whole', async () => {
      const { switchSound, $progress, osc1, osc2, render } = await setup();
      switchSound(() => {
        osc2.$active.next(true);
        osc1.$tableProgress.next(0.5);
        osc2.$tableProgress.next(0.4);
      });
      render(1.02);
      expect($progress.value).toBeCloseTo((0.5 + 0.4) / 2);
      // (a table picked on it: a new load)
      osc1.$tableProgress.next(0);
      expect($progress.value).toBeCloseTo((1 + 0.4) / 2);
      osc1.$tableProgress.next(0.9);
      expect($progress.value).toBeCloseTo((1 + 0.4) / 2);
      osc2.$tableProgress.next('failed');
      expect($progress.value).toBeNull();
    });

    it('goes on after the output opened at MAX_SILENCE, while a table still loads', async () => {
      const { switchSound, $progress, osc1, render, opened } = await setup();
      switchSound(() => {
        osc1.$waveTableLoading.next(true);
        osc1.$tableProgress.next(0.2);
      });
      render(1.02);
      render(3, 2000);
      expect(opened()).toBe(true);
      expect($progress.value).toBe(0.2);
      osc1.$waveTableLoading.next(false);
      osc1.$tableProgress.next(null);
      expect($progress.value).toBeNull();
    });

    it('starts again with the next switch, the loads of the sound before are left', async () => {
      const { switchSound, $progress, osc1, osc2, render } = await setup();
      switchSound(() => osc1.$tableProgress.next(0.5));
      render(1.02);
      expect($progress.value).toBe(0.5);

      // while silent: applied at once
      switchSound(() => {
        osc1.$tableProgress.next(null);
        osc2.$active.next(true);
        osc2.$tableProgress.next(0.1);
      });
      expect($progress.value).toBeCloseTo((1 + 0.1) / 2);
      render(3, 2000);
      // after the output opened: 0 again during the fade
      switchSound(jest.fn());
      expect($progress.value).toBe(0);
      osc2.$tableProgress.next(0.8);
      expect($progress.value).toBe(0);
    });

    it('follows the loads of a preset that throws', async () => {
      const { switchSound, $progress, osc1, render } = await setup();
      switchSound(() => {
        osc1.$tableProgress.next(0.5);
        throw new Error('broken preset');
      });
      expect(() => render(1.02)).toThrow('broken preset');
      expect($progress.value).toBe(0.5);
    });
  });
});
