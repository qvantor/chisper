import React from 'react';
import { ModeOption, ModePlate } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { WARP_MODES, WarpMode as WarpModeId } from '@chisper/preset-schema';
import { useOscillatorContext } from '../hooks';
import { WarpModeIcon } from './warp-mode-icons';

interface WarpLook {
  label: string;
  // the knobs its glyph draws it at: the first bold, a second faint (Bend +/-: both ways)
  knobs: [number, number?];
}

// the modes of the Warp as the plate and its menu show them (WARP_MODES, by index): its glyph and its name. PWM at
// 0.375 reaches the top of its glyph on a step (40 of 64): its edge straight up and down. Quantize at 0.71 has 4.1
// steps a cycle: four and a sliver, a staircase from corner to corner. Sync at 0.5845 reads the frame just under 4
// times a cycle: four ramps, the last one ending at the top right. PD at 0.37 (a depth of 0.15 cycles) bends the
// diagonal both ways under a sine of the other oscillator; its label names the other one (`labelOf`), too wide for
// the plate: there PD alone (the menu names it)
const WARP_LOOKS: Record<WarpModeId, WarpLook> = {
  off: { label: 'Off', knobs: [0] },
  'bend+': { label: 'Bend +', knobs: [0.85] },
  'bend-': { label: 'Bend -', knobs: [0.85] },
  'bend+-': { label: 'Bend +/-', knobs: [0.05, 0.95] },
  pwm: { label: 'PWM', knobs: [0.375] },
  quantize: { label: 'Quantize', knobs: [0.71] },
  sync: { label: 'Sync', knobs: [0.5845] },
  'pd-osc': { label: 'PD', knobs: [0.37] },
};

type Target = 'osc1' | 'osc2';

// the label of mode `id` on the oscillator `target`: PD names the oscillator it reads (PD (OSC 2) on OSC 1)
const labelOf = (id: WarpModeId, target: Target) =>
  id === 'pd-osc' ? `${WARP_LOOKS[id].label} (OSC ${target === 'osc1' ? 2 : 1})` : WARP_LOOKS[id].label;

// the labels of the modes of an oscillator by index (a CC of MIDI Learn chooses among them)
export const warpModeLabels = (target: Target) => WARP_MODES.map((id) => labelOf(id, target));

const optionsOf = (target: Target): ModeOption<number>[] =>
  WARP_MODES.map((id, index) => ({
    id: index,
    label: labelOf(id, target),
    short: id === 'pd-osc' ? WARP_LOOKS[id].label : undefined,
    icon: <WarpModeIcon mode={index} knobs={WARP_LOOKS[id].knobs} />,
    off: id === 'off',
  }));
const OPTIONS: Record<Target, ModeOption<number>[]> = { osc1: optionsOf('osc1'), osc2: optionsOf('osc2') };

interface Props {
  // a narrow oscillator: the glyph alone
  compact: boolean;
  // the prefix of the ids of the oscillator (osc1.warpMode)
  target: Target;
}

// the mode of the Warp on a plate right of its knob: its glyph and its name, a press lists the modes; it renders on
// the mode
export const WarpMode = ({ compact, target }: Props) => {
  const [{ $warpMode }, { setWarpMode }] = useOscillatorContext();
  const mode = useBehaviorSubject($warpMode);
  return (
    <ModePlate
      name='Warp mode'
      hint='How the Warp knob reshapes the frame'
      options={OPTIONS[target]}
      value={mode}
      onChange={setWarpMode}
      compact={compact}
      midiTarget={`${target}.warpMode`}
    />
  );
};
