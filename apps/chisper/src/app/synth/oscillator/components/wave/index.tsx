import React from 'react';
import { EditFilled } from '@ant-design/icons';
import { styled } from 'styled-components';
import { filter } from 'rxjs';
import { theme, Deactivated, HandleModulation, useIsMobile } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { featureUsed } from '../../../../common/services/analytics';
import { PresetsContext } from '../../../../presets/modules/presets';
import { EditedBadge } from '../../../wave-table-editor/edited-badge';
import { EditorWindow } from '../../../wave-table-editor/editor-window';
import { useHeld, useOscillatorContext } from '../../hooks';
import { OscillatorStatus } from '../oscillator-status';
import { Chart } from './chart';
import { PitchInfo } from './pitch-info';
import type { UnisonView } from './unison-overlay';
import { WaveInfo } from './wave-info';

// the wave, over it Oct, Semi and Fine, under it its frame, Phase, Phase rand and Unison: one dark block
const Root = styled.div`
  flex: 1 1;
  display: flex;
  flex-direction: column;
  background: ${theme.colors.primaryDark};
  border-radius: 3px;
`;

// the overlays (off, status, edit) cover the wave only, the values over and under it stay usable
const ChartArea = styled.div`
  flex: 1 1;
  position: relative;
`;

// the top left corner of the wave: the button of the editor, the mark of a table edited while it is closed
const Corner = styled.div`
  position: absolute;
  top: 5px;
  left: 5px;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
`;

const EditIcon = styled(EditFilled)`
  color: ${theme.colors.primaryDarkHighContrast};
  padding: 5px;
  border: 1px solid ${theme.colors.primaryDarkMediumContrast};
  border-radius: 3px;
  font-size: 10px;
  transition: all 150ms;

  &:hover {
    color: ${theme.colors.secondAccent};
    border: 1px solid ${theme.colors.secondAccent};
  }
`;

interface Props {
  // the routes of the Wave knob and of the Warp knob: the chart follows where they move them
  modulations?: HandleModulation[];
  warpModulations?: HandleModulation[];
  // the prefix of the modulation targets of the oscillator (osc1.pitch…)
  target: 'osc1' | 'osc2';
  // Detune, Blend or Unison is turned: the chart shows the voices of the unison, where the routes of Detune and Blend
  // move them
  unison?: UnisonView;
  // Unison (under the wave) is held or let go
  onUnisonActiveChange: (active: boolean) => void;
  // a narrow oscillator: the values of both strips smaller (they are as wide as the block)
  compact: boolean;
}

export const Wave = ({
  modulations,
  warpModulations,
  target,
  unison,
  onUnisonActiveChange,
  compact,
}: Props) => {
  const [{ $active, $edited }] = useOscillatorContext();
  const [editorOpen, setEditorOpen] = React.useState(false);
  // Phase and Phase rand held under the wave (both at once with two fingers): the chart shows them
  const [$phaseHeld, holdPhase] = useHeld();
  const toggleEditorOpen = () => {
    if (!editorOpen) featureUsed('wavetable_editor', 'open');
    setEditorOpen(!editorOpen);
  };
  // the browser of the presets opening closes the editor: two windows over the synth, the browser was under it
  const presets = React.useContext(PresetsContext);
  React.useEffect(() => {
    if (!presets) return;
    const subscription = presets[0].$browserOpen.pipe(filter(Boolean)).subscribe(() => setEditorOpen(false));
    return () => subscription.unsubscribe();
  }, [presets]);
  const active = useBehaviorSubject($active);
  const edited = useBehaviorSubject($edited);
  // no editor on a phone (a finger can't draw a frame of 2048 samples); one open closes as the screen narrows
  const mobile = useIsMobile();
  const open = editorOpen && !mobile;
  return (
    <Root>
      <PitchInfo target={target} compact={compact} />
      <ChartArea>
        {!active && <Deactivated />}
        <OscillatorStatus />
        {/* (the editor open has the mark in its bar) */}
        {(!mobile || (edited && !open)) && (
          <Corner>
            {!mobile && <EditIcon role='button' aria-label='Edit the wavetable' onClick={toggleEditorOpen} />}
            {edited && !open && <EditedBadge dark />}
          </Corner>
        )}
        {open ? (
          <EditorWindow oscName={target === 'osc1' ? 'Osc 1' : 'Osc 2'} onClose={toggleEditorOpen} />
        ) : (
          <Chart
            $phaseVisible={$phaseHeld}
            modulations={modulations}
            warpModulations={warpModulations}
            unison={unison}
          />
        )}
      </ChartArea>
      <WaveInfo
        target={target}
        onPhaseActiveChange={holdPhase}
        onUnisonActiveChange={onUnisonActiveChange}
        compact={compact}
      />
    </Root>
  );
};
