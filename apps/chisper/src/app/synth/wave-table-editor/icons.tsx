import React from 'react';
import { ICON_LINE, IconSvg as Icon } from '@chisper/ui-kit';

// icons of the keys of the wavetable editor, 16 × 16 in currentColor, as those of the strip of the roll (its pencil,
// its undo, the shapes of the sub are those of the app: AiOutlineEdit, AiOutlineUndo, SineIcon…)

const Lines = ({ d, children }: React.PropsWithChildren<{ d: string }>) => (
  <Icon>
    <g {...ICON_LINE}>
      <path d={d} />
      {children}
    </g>
  </Icon>
);

// Line: a straight segment from one point of the grid to another
export const LineIcon = () => (
  <Lines d='M4.1 11.9l7.8-7.8'>
    <circle cx={2.9} cy={13.1} r={1.5} />
    <circle cx={13.1} cy={2.9} r={1.5} />
  </Lines>
);

// Curve: a bent segment between two points
export const CurveIcon = () => (
  <Lines d='M4.2 12.6c3.4 0 2.6-9.2 6-9.2 1.8 0 2.2 2.6 2.6 4'>
    <circle cx={2.7} cy={12.6} r={1.5} />
    <circle cx={13.3} cy={8.9} r={1.5} />
  </Lines>
);

// Steps: a column of the grid to a row of it, one after the other
export const StepsIcon = () => <Lines d='M1.5 12.5h3.3V6.2h3.4v4h3.4V3.5h2.9' />;

// Smooth: a rough line going on softened
export const SmoothIcon = () => (
  <Lines d='M1.5 8.6l1.1-3.1 1.1 5.2 1.1-4.2 1.1 2.6C7.6 9 8.6 5 10.6 5s2.6 3.6 3.9 3.6' />
);

// Symmetry off: a cycle drawn as it is
export const SymmetryOffIcon = () => <Lines d='M1.5 8C2.6 2.4 4.6 2.8 7 6.6s3.2 4.6 5 1.4 2.5-1.6 2.5-1.6' />;

// the middle of the cycle the other half is drawn from
const Middle = () => <path d='M8 1.5v1.6M8 12.9v1.6' />;

// ½ wave: the second half the first upside down
export const HalfWaveIcon = () => (
  <Lines d='M1.5 8C2.3 3.2 4.4 3.2 8 8c.8 4.8 2.9 4.8 6.5 0'>
    <Middle />
  </Lines>
);

// Mirror: the second half the first the other way round and upside down
export const MirrorIcon = () => (
  <Lines d='M1.5 8C2.3 3.2 4.4 3.2 8 8c3.6 4.8 5.7 4.8 6.5 0'>
    <Middle />
  </Lines>
);

// Process: the sliders of a change
export const ProcessIcon = () => (
  <Lines d='M1.5 5h7.2M12.3 5h2.2M1.5 11h2.2M7.3 11h7.2M10.5 3.2v3.6M5.5 9.2v3.6' />
);

// Fill: frames between two, gliding from one to the other
export const FillIcon = () => (
  <Lines d='M1.5 3.5h3M1.5 12.5h3M11.5 3.5h3M11.5 12.5h3M4.5 3.5c3.5 0 3.5 9 7 9M4.5 12.5c3.5 0 3.5-9 7-9' />
);
