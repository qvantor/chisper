import React from 'react';
import { css, styled } from 'styled-components';
import { distinctUntilChanged, map } from 'rxjs';
import { VolumeAnalyser, FqAnalyser, QUIET_MS, TapeSwitch, theme, useIsMobile } from '@chisper/ui-kit';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import { DEFAULT_WAVETABLE_PATH } from '@chisper/preset-schema';
import { useApp } from '../app';
import { Header, HeaderSection } from '../common/components';
import {
  PresetBrowser,
  PresetBrowserProvider,
  PresetSection,
  PresetsProvider,
  useBrowserClosing,
} from '../presets';
import { PerfHook } from '../perf/perf-hook';
import {
  SynthProvider,
  useSynth,
  InputControllerProvider,
  useInputController,
  EnvelopesProvider,
  useEnvelopes,
  LfoProvider,
  useLfos,
  ModulationProvider,
  useModulation,
  Oscillator1Provider,
  Oscillator2Provider,
  useOscillator1,
  useOscillator2,
  NoiseProvider,
  useNoise,
  SubProvider,
  useSub,
  KeyboardControllerProvider,
  SynthCoreProvider,
  useSynthCore,
  MidiControllerProvider,
  useMidiController,
  SoundSwitchProvider,
  useSoundSwitch,
  TransportProvider,
  useTransport,
} from './common/modules';
import { FilterProvider, FilterSection, useFilter } from './filter';
import { Oscillator1, Oscillator2, MasterHandle, LimiterStatus } from './synth/components';
import { VOICING_WIDTH, VoicingSection } from './voicing';
import { MidiInput, SettingsButton } from './settings';
import { EnvelopeSection, VelocitySection } from './envelope';
import { LfoSection } from './lfo';
import { MacrosSection } from './macros';
import { NoiseSection } from './noise';
import { SUB_LOW_SCREEN, SUB_WIDE_WIDTH, SUB_WIDTH, SubSection } from './sub';
import { MobileLayout } from './mobile';
import { FxScreen, FxProvider, useFx } from './fx';
import { desktopScreen, SYNTH_SCREENS, SynthScreen } from './screens';
import { DesktopPiano, KEY_HEIGHT } from './piano';
import { AutomateInClip, ClipPreview, RollWindow, TrackProvider, useLinkPreset, useTrack } from './track';
import { MidiLearnProvider } from './common/midi-learn/midi-learn';
import { MidiLearnLayer } from './midi-learn/midi-learn-layer';
import { EditedTablesProvider } from './wave-table-editor/edited-tables';

// the row of the modulation (and the voicing) lower than the one of the sound: it stays under the fx too
const Root = styled.div`
  display: grid;
  grid-template-rows: 1.6fr 1fr ${KEY_HEIGHT}px;
  height: calc(100vh - 80px);
  gap: 1px;
  background: ${theme.colors.primaryLowContrast};
`;

// the sub left of the oscillators (narrow: its knobs under its shapes; on a low screen wider, its knobs at their
// right), the noise (half the width of the filter) and the filter after them
const COLUMNS = css`
  grid-template-columns: ${SUB_WIDTH}px 3fr 3fr 1fr 2fr;

  @media ${SUB_LOW_SCREEN} {
    grid-template-columns: ${SUB_WIDE_WIDTH}px 3fr 3fr 1fr 2fr;
  }
`;
const SynthRow = styled.div`
  display: grid;
  ${COLUMNS};
  background: ${theme.colors.primaryLowContrast};
  gap: 1px;
`;

// the columns of the row above (fr shares what the gaps leave: the same tracks, so the lines meet): the macros
// under the sub, ENV under OSC 1, the LFOs under OSC 2 and the noise
const ModRow = styled.div`
  display: grid;
  ${COLUMNS};
  background: ${theme.colors.primaryLowContrast};
  gap: 1px;

  & > :nth-child(3) {
    grid-column: span 2;
  }
`;

// the velocity and the voicing under the filter: the voicing a column of its controls (VOICING_WIDTH), the rest the
// charts of VELO and NOTE
const ModRight = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) ${VOICING_WIDTH}px;
  gap: 1px;
`;

// exactly the right half of the screen: 50% of the header content box + its 10px right padding;
// split into full-height sections: tabs | preset | master
const HeaderRight = styled.div`
  flex: 0 0 50%;
  align-self: stretch;
  min-width: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  margin-right: -10px; // reach the right edge, cancels the Header padding
`;

// the tape switch's dark groove already separates the tabs, only master needs a divider
const MasterSection = styled(HeaderSection)`
  gap: 12px;
  padding: 0 16px;
`;

const HeaderEq = styled(FqAnalyser)`
  flex: 1 1;
  height: 100%;
  margin-left: -20px; // stick to the logo, cancels Header gap
`;

const SynthRowInternal = () => (
  <SynthRow>
    <SubSection />
    <Oscillator1 />
    <Oscillator2 />
    <NoiseSection />
    <FilterSection />
  </SynthRow>
);

// the sources of the modulation and the voicing, on both screens
const ModRowInternal = () => (
  <ModRow>
    <MacrosSection />
    <EnvelopeSection />
    <LfoSection />
    <ModRight>
      <VelocitySection />
      <VoicingSection />
    </ModRight>
  </ModRow>
);

interface ScreenProps {
  screen: SynthScreen;
  onScreenChange: (screen: SynthScreen) => void;
}

// the clip of the track right of the keys, as wide as an octave and a half: its screen fills it, square
const ClipSection = styled.div`
  flex: none;
  width: 240px;
  background: ${theme.colors.primary};
`;

const SectionPreview = styled(ClipPreview)`
  border-radius: 0;
`;

// the piano roll over the synth while it is open (its preview right of the keys opens and closes it): the keys and
// the preview stay under it; a link it shares opens the preset too while its sound is unchanged
const TrackRoll = () => {
  const [{ $rollOpen }] = useTrack();
  const open = useBehaviorSubject($rollOpen);
  const presetId = useLinkPreset();
  return open ? <RollWindow bottom={KEY_HEIGHT + 1} presetId={presetId} /> : null;
};

const DesktopLayout = ({ screen, onScreenChange }: ScreenProps) => {
  const [{ $sounding }] = useTrack();
  // OSC or FX chosen in the header shows: the browser of the presets over it closes
  const chooseScreen = useBrowserClosing(onScreenChange);
  return (
    <>
      <HeaderInternal screen={screen} onScreenChange={chooseScreen} />
      <Root>
        {/* the fx in the row of the oscillators, scrolled there */}
        {desktopScreen(screen) === 'osc' ? <SynthRowInternal /> : <FxScreen />}
        {/* the same element on both screens: the tabs, the charts and the dots of a note go on */}
        <ModRowInternal />
        <DesktopPiano
          $played={$sounding}
          aside={
            <ClipSection>
              <SectionPreview />
            </ClipSection>
          }
        />
      </Root>
      <TrackRoll />
      {/* the browser of the presets over the synth in place of the roll (one closes the other) */}
      <PresetBrowser bottom={KEY_HEIGHT + 1} />
    </>
  );
};

// a preset switch silences the voices, the fx and the output until the next preset can play
const SoundSwitchInternal = ({ children }: React.PropsWithChildren) => {
  const synthCore = useSynthCore();
  const synth = useSynth();
  const fx = useFx();
  const oscillator1 = useOscillator1();
  const oscillator2 = useOscillator2();
  const noise = useNoise();
  const sub = useSub();
  return (
    <SoundSwitchProvider
      initial={undefined}
      synthCore={synthCore}
      synth={synth}
      fx={fx}
      oscillator={[oscillator1, oscillator2]}
      noise={noise}
      sub={sub}
    >
      {children}
    </SoundSwitchProvider>
  );
};

// the fx follow the envelopes and the LFOs of the last note of the synth
const FxInternal = ({ children }: React.PropsWithChildren) => {
  const synthCore = useSynthCore();
  const synth = useSynth();
  const lfo = useLfos();
  const modulation = useModulation();
  const transport = useTransport();
  return (
    <FxProvider
      initial={{}}
      synthCore={synthCore}
      transport={transport}
      synth={synth}
      lfo={lfo}
      modulation={modulation}
    >
      <SoundSwitchInternal>{children}</SoundSwitchInternal>
    </FxProvider>
  );
};

// MIDI Learn: a CC of the MIDI input moves the control bound to it (any knob, switch or choice of the models)
const MidiLearnInternal = ({ children }: React.PropsWithChildren) => {
  const midiController = useMidiController();
  const synthCore = useSynthCore();
  const transport = useTransport();
  const envelopes = useEnvelopes();
  const lfo = useLfos();
  const modulation = useModulation();
  const oscillator1 = useOscillator1();
  const oscillator2 = useOscillator2();
  const noise = useNoise();
  const sub = useSub();
  const filter = useFilter();
  const synth = useSynth();
  const fx = useFx();
  return (
    <MidiLearnProvider
      initial={undefined}
      midiController={midiController}
      synthCore={synthCore}
      transport={transport}
      envelopes={envelopes}
      lfo={lfo}
      modulation={modulation}
      oscillators={[oscillator1, oscillator2]}
      noise={noise}
      sub={sub}
      filter={filter}
      synth={synth}
      fx={fx}
    >
      <MidiLearnLayer>{children}</MidiLearnLayer>
    </MidiLearnProvider>
  );
};

// a preset is applied through the sound switch, the track opens its clip
const PresetsInternal = ({ children }: React.PropsWithChildren) => {
  const soundSwitch = useSoundSwitch();
  const track = useTrack();
  return (
    <PresetsProvider initial={{}} soundSwitch={soundSwitch} track={track}>
      <EditedTablesProvider>{children}</EditedTablesProvider>
    </PresetsProvider>
  );
};

// the voices: the filter is in each of them, the fx follow the last note
const VoicesInternal = ({ children }: React.PropsWithChildren) => {
  const synthCore = useSynthCore();
  const transport = useTransport();
  const inputController = useInputController();
  const envelopes = useEnvelopes();
  const lfo = useLfos();
  const modulation = useModulation();
  const oscillator1 = useOscillator1();
  const oscillator2 = useOscillator2();
  const noise = useNoise();
  const sub = useSub();
  const filter = useFilter();
  return (
    <SynthProvider
      initial={{}}
      transport={transport}
      inputController={inputController}
      envelopes={envelopes}
      lfo={lfo}
      modulation={modulation}
      oscillator={[oscillator1, oscillator2]}
      noise={noise}
      sub={sub}
      filter={filter}
      synthCore={synthCore}
    >
      <FxInternal>{children}</FxInternal>
    </SynthProvider>
  );
};

// the track plays its clip into the synth at the tempo of the transport (Space plays and stops it)
const TrackInternal = ({ children }: React.PropsWithChildren) => {
  const app = useApp();
  const synthCore = useSynthCore();
  const transport = useTransport();
  const inputController = useInputController();
  const synth = useSynth();
  const modulation = useModulation();
  return (
    <TrackProvider
      initial={undefined}
      app={app}
      synthCore={synthCore}
      transport={transport}
      inputController={inputController}
      synth={synth}
      modulation={modulation}
    >
      {children}
    </TrackProvider>
  );
};

const Internal = () => {
  const isMobile = useIsMobile();
  // lives above the layout switch, so the selected screen survives crossing the mobile breakpoint
  const [screen, setScreen] = React.useState<SynthScreen>('osc');
  const app = useApp();
  const synthCore = useSynthCore();
  const inputController = useInputController();
  const transport = useTransport();

  return (
    <MidiControllerProvider initial={{}} inputController={inputController} transport={transport}>
      <FilterProvider initial={{}} synthCore={synthCore}>
        <VoicesInternal>
          <TrackInternal>
            <KeyboardControllerProvider initial={{}} app={app} inputController={inputController}>
              <PresetsInternal>
                <MidiLearnInternal>
                  {/* nothing but in the perf build (scripts/bench-perf): above the layout switch, never remounted */}
                  <PerfHook />
                  {/* a failed master limiter, on every screen: above the layout switch too */}
                  <LimiterStatus />
                  {/* the state of the browser of the presets above the layout switch: an iPad turned keeps it */}
                  <PresetBrowserProvider>
                    {isMobile ? (
                      <MobileLayout screen={screen} onScreenChange={setScreen} />
                    ) : (
                      // (Automate in clip in the menus of the knobs: the roll draws lines on the desktop alone)
                      <AutomateInClip>
                        <DesktopLayout screen={screen} onScreenChange={setScreen} />
                      </AutomateInClip>
                    )}
                  </PresetBrowserProvider>
                </MidiLearnInternal>
              </PresetsInternal>
            </KeyboardControllerProvider>
          </TrackInternal>
        </VoicesInternal>
      </FilterProvider>
    </MidiControllerProvider>
  );
};

const OscillatorInternal = ({ children }: React.PropsWithChildren) => {
  const synthCore = useSynthCore();
  return (
    <Oscillator1Provider
      initial={{ initialWavePath: DEFAULT_WAVETABLE_PATH, active: true }}
      synthCore={synthCore}
    >
      <Oscillator2Provider
        initial={{ initialWavePath: DEFAULT_WAVETABLE_PATH, active: false }}
        synthCore={synthCore}
      >
        <NoiseProvider initial={{}} synthCore={synthCore}>
          <SubProvider initial={{}} synthCore={synthCore}>
            {children}
          </SubProvider>
        </NoiseProvider>
      </Oscillator2Provider>
    </Oscillator1Provider>
  );
};

// a voice sounds: the meters of the output draw every frame; after the last one they sleep once its tails are over
const useSounding = () => {
  const [{ $voicesCount }] = useSynth();
  const $sounding = React.useMemo(
    () =>
      $voicesCount.pipe(
        map((count) => count > 0),
        distinctUntilChanged()
      ),
    [$voicesCount]
  );
  return useObservable($sounding, $voicesCount.value > 0);
};

// ms of silence the meters sleep after: past the longest gap between two echoes of the delay (in BPM up to 4 s)
const QUIET_MARGIN_MS = 500;
const useQuietMs = () => {
  const [{ $echoGap }] = useFx();
  const gap = useObservable($echoGap, 0);
  return Math.max(QUIET_MS, gap * 1000 + QUIET_MARGIN_MS);
};

// the meters render alone when the first voice starts and the last one ends, not the header
const OutputSpectrum = () => {
  const [{ audioCtx, output }] = useSynthCore();
  return <HeaderEq audioCtx={audioCtx} master={output} active={useSounding()} quietMs={useQuietMs()} />;
};

const OutputLevel = () => {
  const [{ audioCtx, output }] = useSynthCore();
  return <VolumeAnalyser audioCtx={audioCtx} master={output} active={useSounding()} quietMs={useQuietMs()} />;
};

const HeaderInternal = ({ screen, onScreenChange }: ScreenProps) => (
  <Header>
    <OutputSpectrum />
    <HeaderRight>
      <TapeSwitch
        options={SYNTH_SCREENS}
        value={desktopScreen(screen)}
        onChange={onScreenChange}
        switchOnDrag
      />
      <PresetSection
        actions={
          <>
            <MidiInput />
            <SettingsButton />
          </>
        }
      />
      <MasterSection>
        <MasterHandle />
        <OutputLevel />
      </MasterSection>
    </HeaderRight>
  </Header>
);

// the LFOs run in the engine node of the synth core, in BPM at the tempo of the transport
const LfoInternal = ({ children }: React.PropsWithChildren) => {
  const synthCore = useSynthCore();
  const transport = useTransport();
  return (
    <LfoProvider initial={{}} synthCore={synthCore} transport={transport}>
      {children}
    </LfoProvider>
  );
};

// the envelopes in BPM at the tempo of the transport
const EnvelopesInternal = ({ children }: React.PropsWithChildren) => (
  <EnvelopesProvider initial={{}} transport={useTransport()}>
    {children}
  </EnvelopesProvider>
);

// the tempo and the transport on the clock of the synth core
const TransportInternal = ({ children }: React.PropsWithChildren) => {
  const synthCore = useSynthCore();
  return (
    <TransportProvider initial={{}} synthCore={synthCore}>
      {children}
    </TransportProvider>
  );
};

export default () => (
  <InputControllerProvider initial={{}}>
    <SynthCoreProvider initial={{}}>
      <TransportInternal>
        <EnvelopesInternal>
          <LfoInternal>
            <ModulationProvider initial={{}}>
              <OscillatorInternal>
                <Internal />
              </OscillatorInternal>
            </ModulationProvider>
          </LfoInternal>
        </EnvelopesInternal>
      </TransportInternal>
    </SynthCoreProvider>
  </InputControllerProvider>
);
