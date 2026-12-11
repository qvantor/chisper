import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { Tooltip } from 'antd';
import { text10 } from '../common/styles';
import { theme } from '../common/constants';
import { keepFocus } from '../common/utils';
import { midiInset, useMidiAttrs } from '../midi-learn';

export {
  AnchorIcon,
  BandPassIcon,
  ContiguousIcon,
  DottedIcon,
  ExtendIcon,
  FollowIcon,
  HighPassIcon,
  ICON_LINE,
  IconSvg,
  LegatoIcon,
  LoopIcon,
  LowPassIcon,
  NoiseIcon,
  NotchPeakIcon,
  OneShotIcon,
  OverdubIcon,
  PulseIcon,
  QuantizeIcon,
  RoundRectIcon,
  SampleHoldIcon,
  SawIcon,
  SelectIcon,
  SineIcon,
  SnapIcon,
  SquareIcon,
  TrackIcon,
  TriangleIcon,
  TripletIcon,
} from './icons';

interface Props {
  on: boolean;
  onChange?: (on: boolean) => void;
  // the full name (Triplets): the tooltip and screen readers
  name: string;
  // the short label on it (BPM), unless it shows an icon
  label?: string;
  // an icon in currentColor instead of the label (icons.tsx)
  icon?: React.ReactNode;
  // what it does, under the name in the tooltip
  hint?: string;
  // why it can't be switched, in the tooltip while it is disabled
  disabledHint?: string;
  disabled?: boolean;
  // the color it is lit in while on (a hex; the accent: green)
  lit?: string;
  className?: string;
  // its id of MIDI Learn (a CC switches it)
  midiTarget?: string;
}

// the hover of the tooltip: a disabled button takes no mouse events (Chrome), so it takes none and its wrapper does
const Wrap = styled.span`
  flex: none;
  display: flex;
  height: 100%;
`;

// its icon, its label, or both (an icon before its label: PROCESS)
const Content = styled.span`
  display: flex;
  align-items: center;
  gap: 5px;
  transition:
    opacity 150ms,
    filter 150ms;

  svg {
    width: 14px;
    height: 14px;
  }
`;

// a key of a plate (SwitchKeys): transparent on it, lit while it is on (green, or `$lit`), a disabled one only its
// label dimmed
const Key = styled.button<{ $lit: string }>`
  ${text10};
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 100%;
  padding: 0 6px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: ${theme.colors.primaryDarkHighContrast};
  font-weight: 600;
  letter-spacing: 0.5px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    color 150ms,
    background 150ms;

  &:hover {
    background: ${hexToRgba(theme.colors.white, 0.07)};
  }

  &.on {
    color: ${({ $lit }) => $lit};
    background: ${({ $lit }) => hexToRgba($lit, 0.12)};
  }

  &.on:hover {
    background: ${({ $lit }) => hexToRgba($lit, 0.18)};
  }

  /* what it opens is open (a popover under it): white over a lighter plate */
  &[aria-expanded='true'] {
    color: ${theme.colors.white};
    background: ${hexToRgba(theme.colors.white, 0.12)};
  }

  &.on ${Content} {
    filter: drop-shadow(0 0 3px ${({ $lit }) => hexToRgba($lit, 0.6)});
  }

  &:disabled {
    cursor: default;
    pointer-events: none;
    background: transparent;
  }

  &:disabled ${Content} {
    opacity: 0.4;
    filter: none;
  }

  &:focus {
    outline: none;
  }
`;

const TipName = styled.div`
  font-weight: 600;
`;

const TipText = styled.div`
  font-size: 12px;
  color: ${hexToRgba(theme.colors.white, 0.75)};
`;

const TipWhy = styled(TipText)`
  color: ${theme.colors.thirdAccent};
`;

// ms a key is hovered before its tooltip shows: passing over the keys (along a column of them) shows none; every
// tooltip of the app waits as long (the ConfigProvider of the app)
export const TIP_DELAY = 1200;

// the tooltip takes no pointer: moved onto it, the pointer leaves the key (the tooltip hides) and reaches the key
// under it (in a column the tooltip covers the key above)
export const TIP_STYLES = { root: { pointerEvents: 'none' } } as const;

// the keys of a plate all off (a bypassed effect), why
interface PlateOff {
  disabled: boolean;
  disabledHint?: string;
}
const PlateContext = React.createContext<PlateOff>({ disabled: false });

// the tooltip of a key (of a value hovered as long: DragValue): its name, what it does and, disabled, why
export const keyTip = (name: string, hint?: string, why?: string) => (
  <>
    <TipName>{name}</TipName>
    {hint && <TipText>{hint}</TipText>}
    {why && <TipWhy>{why}</TipWhy>}
  </>
);

type KeyProps = Omit<Props, 'on' | 'onChange'> & {
  // lit and pressed (a switch on); none: a key that acts once
  pressed?: boolean;
  // a key that opens something (a popover): whether it is open
  expanded?: boolean;
  onClick?: () => void;
  // the element of the key for what opens under it (a popover of antd passes it, as a prop of React 19)
  ref?: React.Ref<HTMLSpanElement>;
};

// a key of a plate: its label (lit while pressed); hovered a while, a tooltip the pointer passes through tells its
// name, what it does and, disabled, why (its plate's reason first)
const PlateKey = ({
  pressed,
  expanded,
  onClick,
  ref,
  name,
  label,
  icon,
  hint,
  disabledHint,
  disabled = false,
  lit = theme.colors.accent,
  className,
  midiTarget,
}: KeyProps) => {
  const plate = React.useContext(PlateContext);
  const midi = useMidiAttrs(midiTarget);
  const off = plate.disabled || disabled;
  const why = plate.disabled ? plate.disabledHint : disabledHint;
  return (
    <Tooltip
      mouseEnterDelay={TIP_DELAY / 1000}
      styles={TIP_STYLES}
      title={keyTip(name, hint, off ? why : undefined)}
    >
      <Wrap ref={ref} {...midi}>
        <Key
          type='button'
          className={cls(className, { on: pressed })}
          $lit={lit}
          aria-pressed={pressed}
          aria-expanded={expanded}
          aria-label={name}
          disabled={off}
          // no focus, nor does a press move it: Space would switch a focused key
          tabIndex={-1}
          onMouseDown={keepFocus}
          onClick={onClick}
        >
          <Content>{icon ?? label ?? name}</Content>
        </Key>
      </Wrap>
    </Tooltip>
  );
};

// a switch of a mode (BPM, the triplets of a rate): a key that lights its label while it is on
export const SwitchKey = ({ on, onChange, ...props }: Props) => (
  <PlateKey {...props} pressed={on} onClick={() => onChange?.(!on)} />
);

// a key of a plate that does something once (Undo, Quantize) rather than switch a mode, or opens something (a popover
// under it: `expanded` while it is open): the look and the tooltip of SwitchKey, never lit, no pressed state
export const ActionKey = (
  props: Omit<Props, 'on' | 'onChange' | 'lit'> & Pick<KeyProps, 'expanded' | 'onClick' | 'ref'>
) => <PlateKey {...props} />;

const LINE = `1px solid ${theme.colors.primaryDarkMediumContrast}`;

// (it clips its keys: their marks of MIDI Learn inside them)
const Plate = styled.div.attrs(midiInset)`
  flex: none;
  display: flex;
  height: 100%;
  overflow: hidden;
  border-radius: 3px;
  background: ${theme.colors.primaryDark};

  & > ${Wrap} + ${Wrap} {
    border-left: ${LINE};
  }

  /* the first key across the top, larger, the others in a row under it */
  &.stack {
    flex-wrap: wrap;
  }

  &.stack > ${Wrap} {
    box-sizing: border-box;
    flex: 1 1 0;
    height: 45%;
  }

  &.stack > ${Wrap}:first-child {
    flex-basis: 100%;
    height: 55%;
    border-bottom: ${LINE};
  }

  &.stack > ${Wrap}:nth-child(2) {
    border-left: none;
  }

  /* one key alone: all of it */
  &.stack > ${Wrap}:only-child {
    height: 100%;
    border-bottom: none;
  }

  &.stack > ${Wrap}:first-child ${Key} {
    font-size: 11px;
    letter-spacing: 1px;
  }

  &.stack ${Key}, &.fill ${Key}, &.column ${Key}, &.grid ${Key} {
    flex: 1 1;
    min-width: 0;
    padding: 0;
  }

  /* in a strip (fill): its keys as wide as those of the plates beside it (a share of the strip a key: its flex), the
     strip's height, a line between plates */
  &.fill {
    border-radius: 0;
    background: none;
  }

  &.fill + &.fill {
    border-left: ${LINE};
  }

  &.fill > ${Wrap} {
    flex: 1 1 0;
  }

  /* one key over another (the shapes of the sub), every one as high, as wide as the plate, a line between them */
  &.column {
    flex-direction: column;
  }

  &.column > ${Wrap} {
    flex: 1 1 0;
    min-height: 0;
    height: auto;
  }

  &.column > ${Wrap} + ${Wrap} {
    border-left: none;
    border-top: ${LINE};
  }

  /* two keys a row, every row as high (the categories of a filter): its height is the one given, a line between
     the keys of a row and over every row but the first */
  &.grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 1fr;
  }

  &.grid > ${Wrap} {
    min-width: 0;
    height: auto;
  }

  &.grid > ${Wrap}:nth-child(odd) {
    border-left: none;
  }

  &.grid > ${Wrap}:nth-child(n + 3) {
    border-top: ${LINE};
  }

  /* their icons as large as their keys let them (up to 26 px, two a row 20) */
  &.column ${Content}, &.grid ${Content} {
    height: 100%;
  }

  &.column ${Content} svg,
  &.grid ${Content} svg {
    width: auto;
    height: min(64%, 26px);
    aspect-ratio: 1;
  }

  &.grid ${Content} svg {
    height: min(64%, 20px);
  }

  /* all of it off (a bypassed effect): faded as a whole, as the switch of a mode is */
  &[aria-disabled='true'] {
    opacity: 0.5;
  }

  &[aria-disabled='true'] ${Key}:disabled ${Content} {
    opacity: 1;
  }
`;

interface KeysProps {
  // the name of the group (Tempo)
  'aria-label': string;
  // all of its keys off (a bypassed effect): faded as a whole, every key disabled, `disabledHint` in their tooltips
  disabled?: boolean;
  disabledHint?: string;
  // the first key across the top, larger, the others in a row under it (BPM over T and D beside a knob; one key
  // alone all of it); its size is the one given
  stack?: boolean;
  // in a strip (the window of the noise): the plates of the row share its width by their keys, every key as wide
  fill?: boolean;
  // one key over another, every one as high (the shapes of the sub): its height is the one given
  column?: boolean;
  // two keys a row, every row as high (the categories of the FX Filter): its height is the one given
  grid?: boolean;
  className?: string;
  // its id of MIDI Learn: the keys choose one option of a control (the shapes of the sub), a CC chooses one
  midiTarget?: string;
}

// keys on one plate, a line between them (the strips of the oscillator)
export const SwitchKeys = ({
  stack = false,
  fill = false,
  column = false,
  grid = false,
  disabled = false,
  disabledHint,
  className,
  midiTarget,
  children,
  ...props
}: React.PropsWithChildren<KeysProps>) => {
  const off = React.useMemo(() => ({ disabled, disabledHint }), [disabled, disabledHint]);
  const midi = useMidiAttrs(midiTarget);
  return (
    <Plate
      {...midi}
      role='group'
      aria-disabled={disabled || undefined}
      className={cls(className, { stack, fill, column, grid })}
      style={fill ? { flex: `${React.Children.toArray(children).length} 1 0` } : undefined}
      {...props}
    >
      <PlateContext.Provider value={off}>{children}</PlateContext.Provider>
    </Plate>
  );
};
