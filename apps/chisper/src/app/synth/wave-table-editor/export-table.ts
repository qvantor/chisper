import { saveFile } from '../../common/services';
import { featureUsed } from '../../common/services/analytics';
import { synthUrl } from '../../presets/services';
import type { OscillatorModel } from '../common/modules';
import { tableFileName, tableTagChunks, tableTitle, tableWav } from './table/table-wav';

// the table of an oscillator as it plays, saved as a .wav the synth reads back, with the tags of a file of Chisper
// (an untouched table of the library too: its name without "edited")
export const exportTable = ({ $waveTable, $morph, $edited }: OscillatorModel, name: string) => {
  featureUsed('export', 'wavetable');
  const frames = $waveTable.value.map(($frame) => $frame.value);
  const edited = $edited.value;
  const tags = tableTagChunks({
    title: tableTitle(name, edited),
    frames: frames.length,
    synthUrl: synthUrl(),
    date: new Date(),
  });
  saveFile(
    new Blob([tableWav(frames, $morph.value, tags) as BlobPart], { type: 'audio/wav' }),
    tableFileName(name, edited)
  );
};
