import { CLIP_BAR, type Clip } from '@chisper/preset-schema';
import { number } from '@chisper/math';
import { saveFile } from '../../common/services';
import { countBucket, featureUsed, track } from '../../common/services/analytics';
import { midiFileName, writeMidiFile } from './midi-file';

// the notes of a clip saved as a .mid (`from`: the card of a preset in the browser; none: the piano roll)
export const exportMidi = (clip: Clip, from?: 'card') => {
  saveFile(new Blob([writeMidiFile(clip)], { type: 'audio/midi' }), midiFileName(clip));
  track('midi_export', {
    notes: countBucket(clip.notes.length),
    bars: number.round(clip.length / CLIP_BAR, 100),
    bpm: Math.round(clip.bpm),
    ...(from && { from }),
  });
  featureUsed('export', 'midi');
};
