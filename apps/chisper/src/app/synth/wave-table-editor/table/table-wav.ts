import { coverPng } from '../../services/wav-cover';
import { bextChunk, id3Chunk, infoChunk, localDate } from '../../services/wav-metadata';
import { chunkBytes, type WavChunk } from '../../services/wav-writer';
import { CHISPER, wavComment } from '../../track/export/wav-tags';
import { FRAME_SIZE, Frame, fullFrame } from './frame';

// a table as a file the synth opens again (a wavetable of the library: mono 32-bit float, frames of 2048 samples one
// after the other; with a morph its `clm ` mark, as other synths write it: `<!>2048 10000000 …`, its first flag 1),
// then the tags of a file of Chisper (tableTagChunks)

const SAMPLE_RATE = 44100;
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

export const MORPH_MARK = `<!>${FRAME_SIZE} 10000000 wavetable (chisper)`;

// `tags`: the chunks of metadata after the mark, before the data
export const tableWav = (
  frames: readonly Frame[],
  morph: boolean,
  tags: readonly WavChunk[] = []
): Uint8Array => {
  const samples = frames.length * FRAME_SIZE;
  const chunks = [...(morph ? [{ id: 'clm ', body: ascii(MORPH_MARK) }] : []), ...tags].map(chunkBytes);
  const chunksLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  // RIFF, fmt of a float (with its cbSize), fact, the mark and the tags, data
  const length = 12 + 8 + 18 + 12 + chunksLength + 8 + samples * 4;
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const text = (value: string) => {
    bytes.set(ascii(value), at);
    at += value.length;
  };
  const u32 = (value: number) => {
    view.setUint32(at, value, true);
    at += 4;
  };
  const u16 = (value: number) => {
    view.setUint16(at, value, true);
    at += 2;
  };
  text('RIFF');
  u32(length - 8);
  text('WAVE');
  text('fmt ');
  u32(18);
  u16(3);
  u16(1);
  u32(SAMPLE_RATE);
  u32(SAMPLE_RATE * 4);
  u16(4);
  u16(32);
  u16(0);
  text('fact');
  u32(4);
  u32(samples);
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  text('data');
  u32(samples * 4);
  for (const frame of frames) {
    const full = fullFrame(frame);
    for (let n = 0; n < FRAME_SIZE; n++) {
      const value = full[n];
      view.setFloat32(at, Number.isFinite(value) ? value : 0, true);
      at += 4;
    }
  }
  return bytes;
};

// what the tags of a table tell: its title, its frames, the link of the synth, when it was made (its local time)
export interface TableTags {
  title: string;
  frames: number;
  synthUrl: string;
  date: Date;
}

// The tags of a table, as an exported clip has them (wav-tags.ts) but a tempo and a loop (a wavetable has neither: a
// DAW would stretch it to its tempo): its origin (bext: the title, the frames and the comment), the tags of RIFF
// (ASCII) and of ID3 (any text; the icon of Chisper as its cover). No link of a preset: a table is none
export const tableTagChunks = ({ title, frames, synthUrl, date }: TableTags): WavChunk[] => {
  const comment = wavComment({ preset: null, synthUrl });
  return [
    bextChunk({
      description: `${title}, a wavetable of ${frames} frame${frames === 1 ? '' : 's'}. ${comment}`,
      originator: CHISPER,
      date,
    }),
    infoChunk([
      ['INAM', title],
      ['IART', CHISPER],
      ['ICMT', comment],
      ['ISFT', CHISPER],
      ['ICRD', localDate(date)],
    ]),
    id3Chunk({
      text: [
        ['TIT2', title],
        ['TPE1', CHISPER],
        ['TSSE', CHISPER],
        ['TYER', String(date.getFullYear())],
      ],
      comment,
      picture: { mime: 'image/png', data: coverPng() },
    }),
  ];
};

// the title of the file: the table's name, "edited" where the table was changed (the mark of the editor)
export const tableTitle = (name: string, edited: boolean) => {
  const table = name.replace(/\.wav$/i, '').trim() || 'Wavetable';
  return edited ? `${table} edited` : table;
};

// the name of the file: its title
export const tableFileName = (name: string, edited: boolean) => `${tableTitle(name, edited)}.wav`;
