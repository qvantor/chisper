import React from 'react';
import toast from 'react-hot-toast';
import { styled } from 'styled-components';
import { MdOutlineAudioFile } from 'react-icons/md';
import {
  ActionKey,
  AUDIO_ACCEPT,
  FileDrop,
  isAudioFile,
  SwitchKeys,
  text12,
  text14,
  theme,
} from '@chisper/ui-kit';
import { ImportIcon, screenStyle, StripGroup } from '../../../../../common/components';
import { featureUsed } from '../../../../../common/services/analytics';
import { MAX_FRAMES } from '../../../../common/wavetable/wavetable-mipmap';
import { AudioFile, readAudioFile } from '../../../../services/audio-file';
import { Wavetable } from '../../../../services/wavetable';
import { Examples } from './examples';

const { colors } = theme;

// a screen of the editor as large as the tab, what it takes in the middle
const Drop = styled(FileDrop)`
  ${screenStyle};
  flex: 1 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 6px;
  padding: 20px;
  text-align: center;
`;

const Picture = styled(MdOutlineAudioFile)`
  font-size: 56px;
  color: ${colors.primaryDarkMediumContrast};
  margin-bottom: 6px;
`;

const Title = styled.h2`
  ${text14};
  font-weight: 700;
  margin: 0;
  color: ${colors.white};
  letter-spacing: 1.5px;
  text-transform: uppercase;
`;

const Sizes = styled.span`
  ${text12};
  color: ${colors.primaryDarkHighContrast};
`;

// the plates of its keys, as high as those of a strip
const Keys = styled.div`
  display: flex;
  height: 32px;
  margin-top: 14px;
`;

// the longest audio file cut into waves
export const MAX_SECONDS = 12;

const waves = (count: number) => `${count} wave${count === 1 ? '' : 's'}`;

interface Props {
  // the samples of an audio file, cut into waves next
  onLoad: (samples: Float32Array) => void;
  // a WAV wavetable, its waves as they are
  onWavetable: (wavetable: Wavetable) => void;
}

// a file dropped, chosen (a finger or a pen too: nothing to drag there) or an example: a WAV wavetable plays at once,
// an audio file of MAX_SECONDS at most goes to the cutter; a toast says why another one is not taken
export const LoadFile = ({ onLoad, onWavetable }: Props) => {
  const input = React.useRef<HTMLInputElement>(null);
  // whether the file was taken
  const load = async (buffer: ArrayBuffer, name: string) => {
    let file: AudioFile;
    try {
      file = await readAudioFile(buffer);
    } catch {
      toast.error(`${name} can't be read as audio`);
      return false;
    }
    if (file.kind === 'wavetable') {
      const { wavetable, frames } = file;
      onWavetable(wavetable);
      const kept = wavetable.frames.length;
      toast.success(
        kept < frames
          ? `${name}: the first ${kept} of ${waves(frames)}`
          : `${name}: a wavetable of ${waves(kept)}`
      );
      return true;
    }
    if (file.samples.length / file.sampleRate > MAX_SECONDS) {
      toast.error(`${name} is longer than ${MAX_SECONDS} seconds`);
      return false;
    }
    onLoad(file.samples);
    return true;
  };
  // a file of the user (not an example)
  const loadFile = async (file: File) => {
    if (await load(await file.arrayBuffer(), file.name)) featureUsed('wavetable_editor', 'audio_import');
  };
  const onChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // the same file may be chosen again
    e.target.value = '';
    if (!file) return;
    if (!isAudioFile(file)) {
      toast.error(`${file.name} is not an audio file`);
      return;
    }
    await loadFile(file);
  };
  return (
    <Drop onFileDrop={loadFile}>
      <Picture aria-hidden />
      <Title>Drop an audio file or a WAV wavetable here</Title>
      <Sizes>
        Audio up to {MAX_SECONDS} seconds, a wavetable of up to {MAX_FRAMES} waves
      </Sizes>
      <input
        ref={input}
        type='file'
        accept={AUDIO_ACCEPT}
        onChange={onChosen}
        hidden
        aria-label='Audio or wavetable file'
      />
      <Keys>
        <StripGroup role='group' aria-label='File'>
          <SwitchKeys aria-label='Open a file'>
            <ActionKey
              name='Choose a file'
              hint='WAV, MP3, OGG, FLAC, M4A: whatever your browser plays'
              icon={
                <>
                  <ImportIcon />
                  CHOOSE A FILE
                </>
              }
              onClick={() => input.current?.click()}
            />
          </SwitchKeys>
        </StripGroup>
      </Keys>
      <Keys>
        <Examples onLoad={load} />
      </Keys>
    </Drop>
  );
};
