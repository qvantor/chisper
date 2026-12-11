import React from 'react';
import { styled } from 'styled-components';
import { AiOutlineEdit } from 'react-icons/ai';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import {
  ActionKey,
  NoiseIcon,
  SawIcon,
  SineIcon,
  SquareIcon,
  SwitchKey,
  SwitchKeys,
  TriangleIcon,
} from '@chisper/ui-kit';
import { screenStyle, Strip, StripGroup, StripLabel } from '../../../common/components';
import { useOscillatorContext } from '../../oscillator/hooks';
import type { Shape } from '../table/frame-ops';
import type { Symmetry } from '../table/strokes';
import { Tool, useTableEditor } from '../modules/table-editor';
import {
  CurveIcon,
  HalfWaveIcon,
  LineIcon,
  MirrorIcon,
  SmoothIcon,
  StepsIcon,
  SymmetryOffIcon,
} from '../icons';
import { FillPopover } from './fill-popover';
import { HistoryKeys } from './history-keys';
import { ProcessPopover } from './process-popover';

// the strip of the editor on its own screen, under the header, as the strip of the roll over its notes
export const ToolStrip = styled(Strip)`
  ${screenStyle};
`;

// the tools, their names and icons, and how each draws (its tooltip)
export const TOOLS: [Tool, string, React.ReactNode, string][] = [
  [
    'pencil',
    'Pencil',
    <AiOutlineEdit />,
    'Draw through the points of the grid, straight from one to the next · ⌥ off the grid',
  ],
  [
    'line',
    'Line',
    <LineIcon />,
    'Drag from one point of the grid to another for a straight segment · ⌥ off the grid · on the harmonics a straight slope across the bars',
  ],
  [
    'curve',
    'Curve',
    <CurveIcon />,
    'Click to add a point · drag a point · drag a ring to bend its segment (off the grid) · double-click a point, or hold the right button over points, to remove them · ⌥ off the grid. The two ends move together, so the loop has no seam.',
  ],
  ['steps', 'Steps', <StepsIcon />, 'Each column of Grid X to a row of Grid Y · ⌥ any level'],
  [
    'smooth',
    'Smooth',
    <SmoothIcon />,
    'Brush over the wave to soften it, the zone around the pointer; Brush sets how wide',
  ],
];

const SYMMETRIES: [Symmetry, string, React.ReactNode, string][] = [
  ['off', 'Symmetry off', <SymmetryOffIcon />, 'The cycle as you draw it'],
  ['half', '½ wave', <HalfWaveIcon />, 'The second half the first upside down: odd harmonics only'],
  ['mirror', 'Mirror', <MirrorIcon />, 'The second half the first the other way round and upside down'],
];

const SHAPES: [Shape, string, React.ReactNode][] = [
  ['sine', 'Sine', <SineIcon />],
  ['tri', 'Triangle', <TriangleIcon />],
  ['saw', 'Saw', <SawIcon />],
  ['square', 'Square', <SquareIcon />],
  ['noise', 'Noise', <NoiseIcon />],
];

const MORPH_HINT =
  'The table plays 256 frames, crossfading between these. Adding or removing a frame moves where the Wave knob finds the others.';

// the strip of the Draw tab, in groups as the strip of the roll: the tool, Symmetry, a shape into the frame, the
// changes of the frames (Process, Fill, Morph), undo and redo
export const Toolbar = () => {
  const [osc] = useOscillatorContext();
  const [model, actions] = useTableEditor();
  const tool = useBehaviorSubject(model.$tool);
  const symmetry = useBehaviorSubject(model.$symmetry);
  const morph = useBehaviorSubject(osc.$morph);
  return (
    <ToolStrip data-testid='editor-toolbar'>
      <StripGroup role='group' aria-label='Tools'>
        <SwitchKeys aria-label='Drawing tool'>
          {TOOLS.map(([id, name, icon, hint]) => (
            <SwitchKey
              key={id}
              name={name}
              icon={icon}
              hint={hint}
              on={tool === id}
              onChange={() => actions.setTool(id)}
            />
          ))}
        </SwitchKeys>
      </StripGroup>
      <StripGroup role='group' aria-label='Symmetry'>
        <StripLabel>SYMMETRY</StripLabel>
        <SwitchKeys
          aria-label='Symmetry of the drawing'
          disabled={tool === 'curve'}
          disabledHint='Curve draws without it'
        >
          {SYMMETRIES.map(([id, name, icon, hint]) => (
            <SwitchKey
              key={id}
              name={name}
              icon={icon}
              hint={hint}
              on={symmetry === id}
              onChange={() => actions.setSymmetry(id)}
            />
          ))}
        </SwitchKeys>
      </StripGroup>
      <StripGroup role='group' aria-label='Insert'>
        <StripLabel>INSERT</StripLabel>
        <SwitchKeys aria-label='Shapes'>
          {SHAPES.map(([id, label, icon]) => (
            <ActionKey
              key={id}
              name={`Insert a ${label} into the frame`}
              icon={icon}
              onClick={() => actions.insertShape(id)}
            />
          ))}
        </SwitchKeys>
      </StripGroup>
      <StripGroup role='group' aria-label='Frames'>
        <SwitchKeys aria-label='Changes of the frames'>
          <ProcessPopover />
          <FillPopover />
          <SwitchKey name='Morph' label='MORPH' hint={MORPH_HINT} on={morph} onChange={actions.setMorph} />
        </SwitchKeys>
      </StripGroup>
      <HistoryKeys />
    </ToolStrip>
  );
};
