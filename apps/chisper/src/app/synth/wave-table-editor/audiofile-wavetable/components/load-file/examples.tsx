import React from 'react';
import { ActionKey, SwitchKeys } from '@chisper/ui-kit';
import { StripGroup, StripLabel } from '../../../../../common/components';

interface Props {
  onLoad: (buffer: ArrayBuffer, name: string) => Promise<unknown>;
}

const EXAMPLES: [string, string, string][] = [
  ['square.mp3', 'Square Wave', 'SQUARE WAVE'],
  ['kick.ogg', '707 Kick', '707 KICK'],
  ['bass.wav', 'Bass sound', 'BASS SOUND'],
];

const exampleFile = async (name: string): Promise<ArrayBuffer> => {
  const data = await fetch(`/assets/examples/${name}`);
  return data.arrayBuffer();
};

// the sounds to try, on a plate of the strips of the editor
export const Examples = ({ onLoad }: Props) => (
  <StripGroup role='group' aria-label='Examples'>
    <StripLabel>EXAMPLES</StripLabel>
    <SwitchKeys aria-label='Example sounds'>
      {EXAMPLES.map(([file, name, label]) => (
        <ActionKey
          key={file}
          name={name}
          label={label}
          onClick={async () => {
            await onLoad(await exampleFile(file), file);
          }}
        />
      ))}
    </SwitchKeys>
  </StripGroup>
);
