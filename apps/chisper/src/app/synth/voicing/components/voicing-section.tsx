import React from 'react';
import { styled } from 'styled-components';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { DraggableNumber, Section, Checkbox, theme } from '@chisper/ui-kit';
import { PORTAMENTO_MAX, PRESET_DEFAULTS, VOICES_MAX } from '@chisper/preset-schema';
import { RxHandle } from '../../../common/components';
import { useSynth } from '../../common/modules';

const Root = styled.div`
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 5px;
`;

// px of the section on the desktop: its controls one under another (Poly, the voices that sound, Legato), the knob
// of the portamento under them
export const VOICING_WIDTH = 96;

// as wide as the section, in a wide one (a phone) at most CONTROLS_MAX px at its right
const CONTROLS_MAX = 120;
const ControlsContainer = styled.div`
  align-self: flex-end;
  width: 100%;
  max-width: ${CONTROLS_MAX}px;
  display: flex;
  flex-direction: column;
  gap: 5px;
`;

const Voices = styled.div`
  font-size: 12px;
  line-height: 12px;
  text-align: right;
  background: ${theme.colors.primaryLowContrast};
  border-radius: 3px;
  color: ${theme.colors.white};
  padding: 5px 6px;
  font-weight: 600;

  span {
    font-weight: 400;
  }
`;
const HandleContainer = styled.div`
  flex: 1 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
`;

export const VoicingSection = () => {
  const [{ $maxVoices, $legato, $portamento, $voicesCount }, { setMaxVoices, setPortamento, setLegato }] =
    useSynth();
  const maxVoices = useBehaviorSubject($maxVoices);
  const legato = useBehaviorSubject($legato);
  const voicesCount = useBehaviorSubject($voicesCount);
  return (
    <Section name='Voicing'>
      <Root>
        <ControlsContainer>
          <DraggableNumber
            value={maxVoices}
            range={[1, VOICES_MAX]}
            label='Poly'
            name='Voices'
            defaultValue={PRESET_DEFAULTS.v.max}
            onChange={setMaxVoices}
            midiTarget='voicing.poly'
          />
          <Voices>
            <span>{voicesCount} /</span> {maxVoices}
          </Voices>
          <Checkbox checked={legato} onChange={setLegato} label='Legato' midiTarget='voicing.legato' />
        </ControlsContainer>
        <HandleContainer>
          <RxHandle
            $value={$portamento}
            min={0}
            max={PORTAMENTO_MAX}
            label='Portamento'
            name='Glide time'
            defaultValue={PRESET_DEFAULTS.v.port}
            onChange={setPortamento}
            plotSize={200}
            precision={1}
            formatValue={(value) => `${value}ms`}
            midiTarget='voicing.portamento'
          />
        </HandleContainer>
      </Root>
    </Section>
  );
};
