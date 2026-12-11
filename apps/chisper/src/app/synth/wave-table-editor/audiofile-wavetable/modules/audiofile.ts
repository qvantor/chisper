import { map, mergeWith } from 'rxjs';
import { PrimitiveBS, ArrayBS, rxModel, rxModelReact } from '@chisper/rxjs-react';
import { number, typedArray } from '@chisper/math';
import { OscillatorModule } from '../../../common/modules';
import type { TableFrame } from '../../../common/modules/oscillator';

interface Props {
  audioBuffer: Float32Array;
}

interface Dependencies {
  oscillator: OscillatorModule;
}

export const audiofile = ({
  oscillator: [osc, { setWaveTable: setOscillatorTable, recordTable }],
}: Dependencies) =>
  rxModel(({ audioBuffer }: Props) => {
    const waveSizeRange = [4, 11];
    const pickersCountRange = [1, 64];

    const $phase = new PrimitiveBS<number>(0);
    const $waveSize = new PrimitiveBS<number>(9);
    const $wavesPickersCount = new PrimitiveBS<number>(32);
    const $wavePickers = new ArrayBS<number[]>([]);
    // the frames of the last table cut here: a cut over it replaces it in the same step of the undo (a file cut is one
    // step, however its knobs move); over any other table (the one before the file, one an undo brought back) or with
    // steps to redo it is a step of its own
    const cut: { frames: readonly TableFrame[] | null } = { frames: null };
    return {
      cut,
      waveSizeRange,
      pickersCountRange,
      audioBuffer,
      $wavesPickersCount,
      $wavePickers,
      $waveSize,
      $phase,
    };
  })
    .actions(({ $wavePickers, $wavesPickersCount, $waveSize, $phase, cut }) => {
      // the table of the oscillator is the last one cut here, as it was set (its morph on) and nothing undone since
      const onLastCut = () => {
        const frames = cut.frames;
        const table = osc.$waveTable.value;
        return (
          frames !== null &&
          osc.$morph.value &&
          osc.$history.value.future.length === 0 &&
          table.length === frames.length &&
          table.every(($frame, i) => $frame.value === frames[i])
        );
      };
      return {
        setWavesPickers: (array: number[]) => $wavePickers.next(array),
        setWavesPickersCount: (value: number) => $wavesPickersCount.next(value),
        setWaveSize: (value: number) => $waveSize.next(value),
        setPhase: (value: number) => $phase.next(value),
        // a table made here plays expanded by crossfades (a morph); a file shorter than a wave cuts none: the table
        // stays
        setWaveTable: (waves: number[][]) => {
          if (waves.length === 0) return;
          if (!onLastCut()) recordTable();
          cut.frames = waves;
          setOscillatorTable(waves, true);
        },
      };
    })
    .subscriptions(
      (
        { audioBuffer, $wavesPickersCount, $wavePickers, $waveSize, $phase },
        { setWavesPickers, setWaveTable }
      ) => [
        // set wave-pickers on all audioBuffer length
        $wavesPickersCount
          .pipe(
            mergeWith($phase),
            map(() => {
              const pickersCount = $wavesPickersCount.value;
              const step = Math.floor(audioBuffer.length / pickersCount);

              const result: number[] = [];
              for (let i = 0; i < pickersCount; i++) {
                result.push(Math.round((i + $phase.value / 100) * step));
              }
              return result;
            })
          )
          .subscribe(setWavesPickers),

        // set pick wave for every wave-pickers and save to wavetable
        $wavePickers
          .pipe(
            mergeWith($waveSize),
            map(() => {
              const result: number[][] = [];
              const waveSize = number.powerOfTwo($waveSize.value);
              for (let i = 0; i < $wavePickers.value.length; i++) {
                const picker = $wavePickers.value[i];
                if (picker + waveSize > audioBuffer.length) continue;
                result[i] = typedArray.slice(audioBuffer, picker, waveSize);
              }
              return result;
            })
          )
          .subscribe(setWaveTable),
      ]
    );
export const { ModelProvider: AudiofileProvider, useModel: useAudiofile } = rxModelReact(
  'audiofile',
  audiofile
);
