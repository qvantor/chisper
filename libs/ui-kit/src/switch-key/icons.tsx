import React from 'react';

// icons of the keys of the tempo, of the noise, of the sub and of the wavetable editor, 16 × 16 in currentColor: shown at the size of the
// key's text and up

const Icon = ({ children }: React.PropsWithChildren) => (
  <svg viewBox='0 0 16 16' fill='currentColor' aria-hidden focusable='false'>
    {children}
  </svg>
);

// a quarter note: its head at the bottom left, its stem up from its right
const Quarter = ({ x }: { x: number }) => (
  <>
    <ellipse cx={x} cy={12.3} rx={2.8} ry={2} transform={`rotate(-22 ${x} ${12.3})`} />
    <rect x={x + 1.45} y={2.2} width={1.3} height={10} rx={0.4} />
  </>
);

// the phase anchored to the beats of the transport (HOST)
export const AnchorIcon = () => (
  <Icon>
    <g fill='none' stroke='currentColor' strokeWidth={1.4} strokeLinecap='round' strokeLinejoin='round'>
      <circle cx={8} cy={3.4} r={1.6} />
      <path d='M8 5v9.2M5.2 7.6h5.6' />
      <path d='M2.8 9.4c.3 2.9 2.4 4.8 5.2 4.8s4.9-1.9 5.2-4.8' />
      <path d='M1.6 10.9l1.2-1.6 1.6 1.1M14.4 10.9l-1.2-1.6-1.6 1.1' />
    </g>
  </Icon>
);

// a note with a 3 over its right: triplets
export const TripletIcon = () => (
  <Icon>
    <Quarter x={4.4} />
    <path
      d='M10.2 2.4h3.6l-2 2.3c1.3 0 2.1.8 2.1 1.9 0 1.2-.9 2-2.2 2-.8 0-1.4-.3-1.8-.8'
      fill='none'
      stroke='currentColor'
      strokeWidth={1.3}
      strokeLinecap='round'
      strokeLinejoin='round'
    />
  </Icon>
);

// a note with the dot right of its head: dotted
export const DottedIcon = () => (
  <Icon>
    <Quarter x={5.2} />
    <circle cx={11.6} cy={11.6} r={1.5} />
  </Icon>
);

const LINE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

// a sample played around and around: a loop of an arrow
export const LoopIcon = () => (
  <Icon>
    <g {...LINE}>
      <path d='M3 9.2V7.6a3 3 0 0 1 3-3h7' />
      <path d='M11 2.6l2 2-2 2' />
      <path d='M13 6.8v1.6a3 3 0 0 1-3 3H3' />
      <path d='M5 13.4l-2-2 2-2' />
    </g>
  </Icon>
);

// a sample played once: an arrow up to a stop
export const OneShotIcon = () => (
  <Icon>
    <g {...LINE}>
      <path d='M2 8h9' />
      <path d='M8 5l3 3-3 3' />
      <path d='M13.6 3.6v8.8' />
    </g>
  </Icon>
);

// the pitch following the keys: two keys of a keyboard under a rising arrow
export const TrackIcon = () => (
  <Icon>
    <g {...LINE}>
      <rect x={2.2} y={8.4} width={4.8} height={6} rx={0.6} />
      <rect x={9} y={8.4} width={4.8} height={6} rx={0.6} />
      <path d='M3 5.6l4-3.2 2.6 2 3.6-3' />
      <path d='M11 1.4h2.2v2.2' />
    </g>
  </Icon>
);

// selecting: the four corners of a frame
export const SelectIcon = () => (
  <Icon>
    <g {...LINE}>
      <path d='M2 5.6V2h3.6' />
      <path d='M10.4 2H14v3.6' />
      <path d='M14 10.4V14h-3.6' />
      <path d='M5.6 14H2v-3.6' />
    </g>
  </Icon>
);

// snapping to the grid: a magnet, its poles up
export const SnapIcon = () => (
  <Icon>
    <g {...LINE}>
      <path d='M2 2v6.5a6 6 0 0 0 12 0V2h-4v6.5a2 2 0 0 1-4 0V2z' />
      <path d='M2 5h4M10 5h4' />
    </g>
  </Icon>
);

// quantizing: notes on the lines of a grid
export const QuantizeIcon = () => (
  <Icon>
    <path
      d='M2.5 1.5v13M8 1.5v13M13.5 1.5v13'
      fill='none'
      stroke='currentColor'
      strokeWidth={1}
      opacity={0.55}
    />
    <rect x={2.5} y={3.6} width={4.4} height={2.8} rx={0.8} />
    <rect x={8} y={9.6} width={4.4} height={2.8} rx={0.8} />
  </Icon>
);

// legato: notes each up to the next one, a slur under them
export const LegatoIcon = () => (
  <Icon>
    <rect x={1.5} y={8.2} width={4.6} height={2.6} rx={0.8} />
    <rect x={6.1} y={5.4} width={4.4} height={2.6} rx={0.8} />
    <rect x={10.5} y={2.6} width={4} height={2.6} rx={0.8} />
    <path d='M2.2 12.6Q8 16 13.8 12.6' {...LINE} />
  </Icon>
);

// following the playhead: its line with its head, an arrow on with it
export const FollowIcon = () => (
  <Icon>
    <path d='M2.6 1.8h4.8L5 4.6z' />
    <g {...LINE}>
      <path d='M5 4.4v9.8' />
      <path d='M8.4 9.2h5.6' />
      <path d='M11.8 7l2.2 2.2-2.2 2.2' />
    </g>
  </Icon>
);

// the recording that extends the loop: the loop unrolled, on past its end
export const ExtendIcon = () => (
  <Icon>
    <g {...LINE}>
      <path d='M10 7A4.4 4.4 0 1 0 5.6 11.4H14' />
      <path d='M12 9.4l2 2-2 2' />
    </g>
  </Icon>
);

// the recording that overdubs: round and round the loop, adding to it
export const OverdubIcon = () => (
  <Icon>
    <g {...LINE}>
      <path d='M13.2 6.2A5.6 5.6 0 1 0 13.6 9' />
      <path d='M13.6 2.8v3.6H10' />
      <path d='M8 5.6v4.8M5.6 8h4.8' />
    </g>
  </Icon>
);

// a high pass: the response of the filter, the lows down its slope at the left, flat from its cutoff on
export const HighPassIcon = () => (
  <Icon>
    <path d='M1.5 13.5c3.4 0 3.4-9.5 6.6-9.5h6.4' {...LINE} />
  </Icon>
);

// a low pass: the high pass mirrored, flat up to its cutoff, the highs down its slope at the right
export const LowPassIcon = () => (
  <Icon>
    <path d='M1.5 4h6.4c3.2 0 3.2 9.5 6.6 9.5' {...LINE} />
  </Icon>
);

// a band pass: a hump at its cutoff, both sides down
export const BandPassIcon = () => (
  <Icon>
    <path d='M1.5 13.5c3 0 4-9.5 6.5-9.5s3.5 9.5 6.5 9.5' {...LINE} />
  </Icon>
);

// a peak and a notch: a flat response, a bump up, then a narrow dip down
export const NotchPeakIcon = () => (
  <Icon>
    <path d='M1.5 8h1.6c1.6 0 1.6-5 3.1-5s1.5 5 3.1 5c.9 0 1 5.5 1.6 5.5s.7-5.5 1.6-5.5h2' {...LINE} />
  </Icon>
);

// the shapes of the sub: one cycle each across the key
export const SineIcon = () => (
  <Icon>
    <path d='M1.5 8c1.6-6.4 4.9-6.4 6.5 0s4.9 6.4 6.5 0' {...LINE} />
  </Icon>
);

// sample and hold: a random level held a step, the next one jumped to
export const SampleHoldIcon = () => (
  <Icon>
    <path d='M1.5 9.5h3V4h3.5v8.5h3V6.5h3.5' {...LINE} />
  </Icon>
);

export const RoundRectIcon = () => (
  <Icon>
    <path
      d='M1.5 8V5.4a2.4 2.4 0 0 1 2.4-2.4h1.7a2.4 2.4 0 0 1 2.4 2.4v5.2a2.4 2.4 0 0 0 2.4 2.4h1.7a2.4 2.4 0 0 0 2.4-2.4V8'
      {...LINE}
    />
  </Icon>
);

export const TriangleIcon = () => (
  <Icon>
    <path d='M1.5 8l3.25-5 6.5 10 3.25-5' {...LINE} />
  </Icon>
);

export const SawIcon = () => (
  <Icon>
    <path d='M1.5 12.5l6.5-9v9l6.5-9' {...LINE} />
  </Icon>
);

export const SquareIcon = () => (
  <Icon>
    <path d='M1.5 12.5v-9H8v9h6.5v-9' {...LINE} />
  </Icon>
);

export const PulseIcon = () => (
  <Icon>
    <path d='M1.5 12.5v-9h3.5v9h9.5v-9' {...LINE} />
  </Icon>
);

// noise: a cycle of random levels across the key
export const NoiseIcon = () => (
  <Icon>
    <path d='M1.5 8l1.2-3.6 1.3 7 1.3-5.4 1.3 4.4 1.3-7 1.3 6.2 1.3-3.4 1.3 4 1.3-4.6 1.2 2.4' {...LINE} />
  </Icon>
);

// a note going on with the phase of the one before: a wave across the line between them
export const ContiguousIcon = () => (
  <Icon>
    <path d='M8 1.5v13' fill='none' stroke='currentColor' strokeWidth={1} strokeDasharray='1.6 1.6' />
    <path d='M1.5 9c1.6-5.4 4.9-5.4 6.5-1s4.9 4.4 6.5-1' {...LINE} />
  </Icon>
);

// the frame and the lines of these icons, for the icons of the app
export { Icon as IconSvg, LINE as ICON_LINE };
