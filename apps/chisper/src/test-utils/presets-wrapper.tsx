import React from 'react';
import { render } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { PackListItem } from '@chisper/preset-schema';
import { AppProvider } from '../app/app';
import { createQueryClient } from '../app/app/query-client';
import { SynthCoreProvider, InputControllerProvider } from '../app/synth/common/modules';
import { PresetsProvider, usePresets } from '../app/presets/modules/presets';
import { PresetBrowserProvider } from '../app/presets/components/preset-browser';
import { PACKS_KEY } from '../app/presets/hooks/use-pack-browser';
import { TrackContext } from '../app/synth/track/modules/track';
import type { TrackModule } from '../app/synth/track/modules/track';
import type { SoundSwitchModule } from '../app/synth/common/modules/sound-switch';
import { ModulationContext } from '../app/synth/common/modules/modulation';
import { AccountContext } from '../app/account/modules/account';
import type { AccountModule } from '../app/account/modules/account';
import { createModulation, fakeTrack, immediateSoundSwitch } from './models';

type PresetsModule = ReturnType<typeof usePresets>;

// antd animations, tab measuring and debounce timers update state after user-event's act() scope ends,
// those warnings are noise for these tests
const consoleError = console.error.bind(console);
beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation((message: unknown, ...rest: unknown[]) => {
    if (typeof message === 'string' && message.includes('not wrapped in act(')) return;
    consoleError(message, ...rest);
  });
});
afterAll(() => jest.mocked(console.error).mockRestore());

const Capture = ({ onModel }: { onModel: (module: PresetsModule) => void }) => {
  onModel(usePresets());
  return null;
};

// renders the ui inside the providers the preset components need, returns the presets model to drive it and the
// modulation (the macros of the card of the browser: a preset applies its routes and levels there); the track (its clip
// goes with a preset) a fake one with an empty clip unless given, the sound switch one that applies a preset at once
// unless given; the list of the packs given (none: no packs, no tab of them), never asked for (null: asked for, as the
// app does: getPacks of the services); the account (none: no accounts, a guest always; fakeAccount of the models)
export const renderWithPresets = (
  ui: React.ReactElement,
  {
    track = fakeTrack(),
    soundSwitch = immediateSoundSwitch(),
    packs = [],
    account,
  }: {
    track?: TrackModule;
    soundSwitch?: SoundSwitchModule;
    packs?: PackListItem[] | null;
    account?: AccountModule;
  } = {}
) => {
  const modulation = createModulation();
  // the app's (what it reports), without retries
  const queryClient = createQueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (packs !== null) queryClient.setQueryData(PACKS_KEY, packs);
  let presets: PresetsModule | undefined;
  // a wrapper, not a parent element, so rerender() keeps the same providers and models
  const wrapper = ({ children }: React.PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <AppProvider initial={{}}>
        <SynthCoreProvider initial={undefined}>
          <InputControllerProvider initial={undefined}>
            <ModulationContext.Provider value={modulation}>
              <TrackContext.Provider value={track}>
                <AccountContext.Provider value={account ?? null}>
                  <PresetsProvider
                    initial={undefined}
                    soundSwitch={soundSwitch}
                    track={track}
                    account={account}
                  >
                    <Capture onModel={(module) => (presets = module)} />
                    {/* (the browser of the presets reads its state there, as above the layouts of the app) */}
                    <PresetBrowserProvider>{children}</PresetBrowserProvider>
                  </PresetsProvider>
                </AccountContext.Provider>
              </TrackContext.Provider>
            </ModulationContext.Provider>
          </InputControllerProvider>
        </SynthCoreProvider>
      </AppProvider>
    </QueryClientProvider>
  );
  const result = render(ui, { wrapper });
  if (!presets) throw new Error('presets model is not initialized');
  return { ...result, presets, modulation, queryClient };
};
