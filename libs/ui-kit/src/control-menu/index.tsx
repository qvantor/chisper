import React from 'react';
import ReactDOM from 'react-dom';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { CloseOutlined, UndoOutlined } from '@ant-design/icons';
import { MdPiano } from 'react-icons/md';
import { number } from '@chisper/math';
import { theme } from '../common/constants';
import { text10, text12, textBold12 } from '../common/styles';
import { singlePointerTracker } from '../common/utils';
import { OFF_OPACITY, RouteRange, RouteValues, sameValues } from '../common/utils/mod-routes';
import { Lamp } from '../lamp';
import { AMOUNT_TRAVEL, amountText, stepAmount } from '../amount-dot';
import type { HandleModulation } from '../handle';
import { midiAttrs, MidiLearnContext, MidiMenuItem, useMidiMark } from '../midi-learn';
import { useLongPress } from './long-press';

// what the menu of a control shows and changes
export interface ControlMenuProps {
  // the name of the control and its value now, in the header
  name?: string;
  value: number;
  formatValue?: (value: number) => React.ReactNode;
  // the value of an empty preset: Default sets it, within min..max
  defaultValue?: number;
  min?: number;
  max?: number;
  onChange?: (value: number) => void;
  // the routes on it, an array (maybe empty) if it takes them: the amount of each dragged on its row, each
  // switched on or off, bipolar or not, removed; Clear modulation removes them all
  modulations?: HandleModulation[];
  // the values a route moves the control between (routeRange): a line under its row
  routeRange?: RouteRange;
  onClearModulations?: () => void;
  // its id of MIDI Learn: the menu has its items (MIDI Learn, Remove MIDI CC) under the routes
  midiTarget?: string;
}

// an item the app adds to the menu of a control that takes routes (Automate in clip): its label after an icon, a value
// right of it (`detail`), disabled why (a line under it); it closes the menu
export interface ControlAction {
  id: string;
  label: string;
  icon?: React.ReactNode;
  detail?: React.ReactNode;
  disabled?: boolean;
  why?: string;
  onSelect: () => void;
}

// the items of the menu of a control that takes routes, by its target (its id of MIDI Learn: of a knob its target of
// modulation), under the routes: read as the menu renders, which renders again at each call of a listener while it is
// open (the provider gives the same object always: a change of what the items are renders nothing else). A listener
// is called as it subscribes too (a change between the render of the menu and its subscription)
export interface ControlActionsApi {
  items: (target: string) => ControlAction[];
  subscribe: (listener: () => void) => () => void;
}

// without a provider (the specs of the kit, a phone) none
export const ControlActionsContext = React.createContext<ControlActionsApi | null>(null);

// px of the menu, its distance from the control and from the edges of the viewport
const WIDTH = 232;
const GAP = 6;
const EDGE = 8;

const Panel = styled.div`
  position: fixed;
  z-index: 60;
  box-sizing: border-box;
  width: ${WIDTH}px;
  max-width: calc(100vw - ${2 * EDGE}px);
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  background: ${theme.colors.primary};
  border-radius: ${theme.borderRadius.l};
  box-shadow: 0 3px 8px rgb(0 0 0 / 35%);
  color: ${theme.colors.primaryDarkMediumContrast};
  ${text12};
  touch-action: manipulation;
  -webkit-touch-callout: none;
`;

// as the header of a section
const Header = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 3px 5px;
  border-radius: 3px;
  background: ${theme.colors.primaryLowContrast};
  color: ${theme.colors.white};
  ${textBold12};
  white-space: nowrap;
`;

const Name = styled.span`
  flex: 1 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
`;

const HeaderValue = styled.span`
  font-weight: 400;
  font-variant-numeric: tabular-nums;
`;

// a route: its source and amount (AmountDrag) and its keys (Keys) on a line, under the first its range (Range), as
// wide as it
const Row = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: minmax(28px, auto) auto;
  align-items: center;
  column-gap: 5px;
  padding-right: 2px;

  & + & {
    border-top: 1px solid ${hexToRgba(theme.colors.primaryLowContrast, 0.6)};
  }

  @media (pointer: coarse) {
    grid-template-rows: minmax(36px, auto) auto;
  }
`;

// Uni | Bi, the lamp, ×
const Keys = styled.div`
  grid-column: 2;
  grid-row: 1;
  display: flex;
  align-items: center;
  gap: 5px;
`;

// the values the route moves the control between, under the line of its amount: the arrow over its middle (an amount
// of 0, the knob's own value), the value at 0 of the source left of it, the one at 1 right of it; one value alone
// over the middle
const Range = styled.div`
  grid-column: 1;
  grid-row: 2;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  padding: 0 5px 4px;
  ${text10};
  line-height: 13px;
  color: ${theme.colors.primaryHighContrast};
  font-variant-numeric: tabular-nums;
  white-space: nowrap;

  .off > & {
    opacity: 0.5;
  }
`;

const RangeEnd = styled.span`
  overflow: hidden;
  text-overflow: ellipsis;

  &:first-child {
    text-align: right;
  }
`;

const RangeArrow = styled.span`
  padding: 0 4px;
`;

const RangeValue = styled.span`
  grid-column: 1 / -1;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
`;

// the source and the amount of a route, dragged as a value of a strip: right or up raises the amount, left or
// down lowers it (AMOUNT_TRAVEL px from -100% to +100%, as its dot); the line under them shows it from its middle
const AmountDrag = styled.div`
  grid-column: 1;
  grid-row: 1;
  position: relative;
  min-width: 0;
  align-self: stretch;
  margin: 2px 0;
  padding: 0 5px;
  display: flex;
  align-items: center;
  gap: 7px;
  border-radius: 3px;
  transition: background 150ms;

  &.editable {
    cursor: ew-resize;
    touch-action: none;

    /* light, as the header of the panel: the panel is light */
    &:hover,
    &.active {
      background: ${hexToRgba(theme.colors.primaryLowContrast, 0.45)};
    }
  }

  /* a route switched off: its dot, source and amount faded */
  .off & > span {
    opacity: 0.5;
  }
`;

// as the dot of a source tab: its color in a white ring
const SourceDot = styled.span`
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px ${theme.colors.white};
`;

const Source = styled.span`
  font-weight: 600;
  white-space: nowrap;
`;

const Amount = styled.span`
  flex: 1 1;
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`;

// -100%..+100% along the row, 0 in its middle (a tick over the amount): light, as the header of the panel, every
// color of a source darker than it
const AmountLine = styled.div`
  position: absolute;
  left: 5px;
  right: 5px;
  bottom: 1px;
  height: 4px;
  border-radius: 2px;
  background: ${theme.colors.primaryLowContrast};
  pointer-events: none;

  &::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 0;
    bottom: 0;
    width: 1px;
    margin-left: -0.5px;
    background: ${theme.colors.primaryHighContrast};
  }
`;

// the amount, of the color of the source, from the middle
const AmountFill = styled.div`
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 2px;

  .off & {
    opacity: ${OFF_OPACITY};
  }
`;

// Uni | Bi on a small dark screen, as the mode switches
const Polarity = styled.div`
  flex: none;
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: ${theme.borderRadius.m};
  background: ${theme.colors.primaryDark};
  box-shadow: inset 0 1px 4px rgb(0 0 0 / 60%);
`;

const PolarityOption = styled.button`
  padding: 3px 5px;
  border: none;
  border-radius: ${theme.borderRadius.s};
  background: transparent;
  color: ${theme.colors.primaryHighContrast};
  ${text10};
  font-weight: 600;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &.current {
    background: ${theme.colors.primaryDarkMediumContrast};
    color: ${theme.colors.secondAccent};
    cursor: default;
  }

  @media (pointer: coarse) {
    padding: 6px 7px;
  }
`;

const Remove = styled.button`
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: ${theme.borderRadius.s};
  background: none;
  color: ${theme.colors.primaryHighContrast};
  font-size: 11px;
  cursor: pointer;
  transition: color 150ms;
  -webkit-tap-highlight-color: transparent;

  &:hover {
    color: ${theme.colors.red};
  }

  @media (pointer: coarse) {
    width: 30px;
    height: 30px;
  }
`;

const Hint = styled.p`
  ${text10};
  line-height: 13px;
  padding: 2px 5px;
  color: ${theme.colors.primaryHighContrast};
`;

// as the arrows of the mode switches: dark keys
const Action = styled.button`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border: none;
  border-radius: ${theme.borderRadius.m};
  background: ${theme.colors.primaryDark};
  color: ${theme.colors.white};
  ${textBold12};
  white-space: nowrap;
  cursor: pointer;
  transition: background 150ms;
  -webkit-tap-highlight-color: transparent;

  &:hover {
    background: ${theme.colors.primaryDarkHighContrast};
  }

  &:active {
    background: ${theme.colors.primaryDarkMediumContrast};
  }

  &:disabled {
    background: ${theme.colors.primaryDark};
    color: ${theme.colors.primaryHighContrast};
    cursor: default;
  }

  @media (pointer: coarse) {
    padding: 9px 8px;
  }
`;

// an item of the app and why it is disabled under it
const ActionItem = styled.div`
  display: flex;
  flex-direction: column;
`;

const ActionValue = styled.span`
  margin-left: auto;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  color: ${theme.colors.primaryLowContrast};
`;

// the events of the menu stay in it: React bubbles them through the portal to the control it belongs to (a press
// would turn the knob), a press takes no focus (the keys stay those of the notes), a right click opens no other menu
const stop = (e: React.SyntheticEvent) => e.stopPropagation();
const stopDefault = (e: React.SyntheticEvent) => {
  e.stopPropagation();
  e.preventDefault();
};
const ISOLATED: React.HTMLAttributes<HTMLDivElement> = {
  onPointerDown: stop,
  onClick: stop,
  onDoubleClick: stop,
  onKeyDown: stop,
  onMouseDown: stopDefault,
  onContextMenu: stopDefault,
};

const sameValue = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

const POLARITIES = [
  ['Uni', false],
  ['Bi', true],
] as const;

const RouteRow = ({ route, range }: { route: HandleModulation; range?: RouteValues }) => {
  const { label = route.id, color, amount, bipolar = false, off, formatAmount } = route;
  const { onChange, onPolarity, onOff, onRemove } = route;
  const [trackPointer] = React.useState(singlePointerTracker);
  const [active, setActive] = React.useState(false);
  const last = React.useRef(amount);
  const shown = amountText(amount, bipolar, formatAmount);

  // from the amount it had when pressed, by 1%, within -100%..+100%
  const onPointerDown = (e: React.PointerEvent) => {
    if (!onChange) return;
    last.current = amount;
    const [startX, startY] = [e.clientX, e.clientY];
    const tracked = trackPointer(
      e,
      (move) => {
        const diff = move.clientX - startX - (move.clientY - startY);
        const next = stepAmount(amount + (diff * 2) / AMOUNT_TRAVEL);
        if (next === last.current) return;
        last.current = next;
        onChange(next);
      },
      () => setActive(false)
    );
    if (tracked) setActive(true);
  };

  return (
    <Row className={cls({ off })} data-testid='menu-route'>
      <AmountDrag
        className={cls({ editable: !!onChange, active })}
        {...(onChange && {
          role: 'slider',
          'aria-label': `${label} amount`,
          'aria-valuemin': -100,
          'aria-valuemax': 100,
          'aria-valuenow': Math.round(amount * 100),
          ...(typeof shown === 'string' && { 'aria-valuetext': shown }),
          onPointerDown,
        })}
      >
        <SourceDot style={{ background: color }} />
        <Source>{label}</Source>
        <Amount>{shown}</Amount>
        <AmountLine>
          <AmountFill
            data-testid='menu-route-amount'
            style={{
              background: color,
              left: `${50 + Math.min(0, amount) * 50}%`,
              width: `${Math.abs(amount) * 50}%`,
            }}
          />
        </AmountLine>
      </AmountDrag>
      <Keys>
        {onPolarity && (
          <Polarity role='group' aria-label={`${label} polarity`}>
            {POLARITIES.map(([name, value]) => (
              <PolarityOption
                key={name}
                type='button'
                className={cls({ current: bipolar === value })}
                aria-pressed={bipolar === value}
                onClick={() => bipolar !== value && onPolarity(value)}
              >
                {name}
              </PolarityOption>
            ))}
          </Polarity>
        )}
        {onOff && <Lamp on={!off} color={color} label={`${label} on`} onChange={(on) => onOff(!on)} />}
        {onRemove && (
          <Remove type='button' aria-label={`Remove ${label}`} onClick={onRemove}>
            <CloseOutlined aria-hidden />
          </Remove>
        )}
      </Keys>
      {range && (
        <Range data-testid='menu-route-range'>
          {sameValues(range) ? (
            <RangeValue>{range[0]}</RangeValue>
          ) : (
            <>
              <RangeEnd>{range[0]}</RangeEnd>
              <RangeArrow>→</RangeArrow>
              <RangeEnd>{range[1]}</RangeEnd>
            </>
          )}
        </Range>
      )}
    </Row>
  );
};

interface MenuPanelProps {
  // the box of the control it belongs to
  anchor: DOMRect;
  onClose: () => void;
  // the name of the control (screen readers too) and its value: the header
  name?: string;
  value: React.ReactNode;
  // laid out again when it changes (a row removed: it gets lower; over the control it stays next to it)
  layout?: unknown;
  // a press on it doesn't close the menu (the control that opens and closes it)
  keepOpenOn?: React.RefObject<HTMLElement | null>;
  role?: string;
}

// the attribute of the box of a menu of a control (in a portal: out of the box of its control)
export const CONTROL_MENU_ATTR = 'data-control-menu';
const MENU_ATTRS = { [CONTROL_MENU_ATTR]: '' } as React.HTMLAttributes<HTMLDivElement>;

// a menu of a control under it (over it where it doesn't fit), within the viewport, in a portal, the name and the
// value of the control on top; closed by a press out of it, Escape, a scroll, a new size of the window or its blur
export const MenuPanel = ({
  anchor,
  onClose,
  name,
  value,
  layout,
  keepOpenOn,
  role = 'dialog',
  children,
}: React.PropsWithChildren<MenuPanelProps>) => {
  const ref = React.useRef<HTMLDivElement>(null);
  const [place, setPlace] = React.useState<{ left: number; top: number } | null>(null);

  React.useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const { clientWidth, clientHeight } = document.documentElement;
    const { offsetWidth: width, offsetHeight: height } = panel;
    const left = number.thresholds(
      anchor.left + anchor.width / 2 - width / 2,
      EDGE,
      Math.max(EDGE, clientWidth - EDGE - width)
    );
    const below = anchor.bottom + GAP;
    const top = below + height <= clientHeight - EDGE ? below : Math.max(EDGE, anchor.top - GAP - height);
    setPlace((last) => (last?.left === left && last.top === top ? last : { left, top }));
  }, [anchor, layout]);

  React.useEffect(() => {
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !keepOpenOn?.current?.contains(target)) onClose();
    };
    // (taken: a window of the app that closes on Escape, the presets, stays open)
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose, keepOpenOn]);

  return ReactDOM.createPortal(
    <Panel
      ref={ref}
      role={role}
      aria-label={name}
      style={place ?? { left: 0, top: 0, visibility: 'hidden' }}
      {...MENU_ATTRS}
      {...ISOLATED}
    >
      <Header>
        <Name>{name}</Name>
        <HeaderValue>{value}</HeaderValue>
      </Header>
      {children}
    </Panel>,
    document.body
  );
};

// the items of MIDI Learn of a control (MIDI Learn, Cancel MIDI Learn, Remove MIDI CC 74): each closes the menu
export const MidiMenuActions = ({ items, onClose }: { items: MidiMenuItem[]; onClose: () => void }) => (
  <>
    {items.map(({ id, label, detail, disabled, onSelect }) => (
      <Action
        key={id}
        type='button'
        disabled={disabled}
        onClick={() => {
          onSelect();
          onClose();
        }}
      >
        <MdPiano aria-hidden />
        {label}
        {detail && <ActionValue>{detail}</ActionValue>}
      </Action>
    ))}
  </>
);

// the items of the app (Automate in clip): each closes the menu
const ControlActions = ({ items, onClose }: { items: ControlAction[]; onClose: () => void }) => (
  <>
    {items.map(({ id, label, icon, detail, disabled, why, onSelect }) => (
      <ActionItem key={id}>
        <Action
          type='button'
          disabled={disabled}
          onClick={() => {
            onSelect();
            onClose();
          }}
        >
          {icon}
          {label}
          {detail && <ActionValue>{detail}</ActionValue>}
        </Action>
        {disabled && why && <Hint>{why}</Hint>}
      </ActionItem>
    ))}
  </>
);

// the menu of a control: the routes on it, the items of the app (of a control that takes routes), of MIDI Learn,
// Default and Clear modulation (with a route at least)
const ControlMenu = ({
  anchor,
  onClose,
  name,
  value,
  formatValue,
  defaultValue,
  min = -Infinity,
  max = Infinity,
  onChange,
  modulations,
  routeRange,
  onClearModulations,
  midiTarget,
}: ControlMenuProps & { anchor: DOMRect; onClose: () => void }) => {
  // the routes on it (0: a hint of how to add one)
  const rows = modulations?.length;
  // (rendered again with the control as its mark changes)
  const midi = React.useContext(MidiLearnContext);
  const midiItems = midi && midiTarget ? midi.menuItems(midiTarget) : null;
  const context = React.useContext(ControlActionsContext);
  const appActions = modulations !== undefined && midiTarget ? context : null;
  const [, refresh] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(() => appActions?.subscribe(refresh), [appActions]);
  const actions = appActions && midiTarget ? appActions.items(midiTarget) : null;
  // laid out again as its rows change while it is open: a route removed, an item of the app disabled with the line of
  // why (or no more), an item of MIDI Learn more or less
  const layout = [
    rows,
    actions?.map(({ id, disabled, why }) => (disabled && why ? `${id}:${why}` : id)).join(),
    midiItems?.length,
  ].join('|');
  const format = (shown: number) => formatValue?.(shown) ?? shown;
  const reset = defaultValue === undefined ? undefined : number.thresholds(defaultValue, min, max);
  return (
    <MenuPanel anchor={anchor} onClose={onClose} name={name} value={format(value)} layout={layout}>
      {rows ? (
        <div>
          {modulations?.map((route) => (
            <RouteRow key={route.id} route={route} range={routeRange?.(route)} />
          ))}
        </div>
      ) : null}
      {rows === 0 && <Hint>Drag a source tab here to add a modulation</Hint>}
      {actions?.length ? <ControlActions items={actions} onClose={onClose} /> : null}
      {midiItems && <MidiMenuActions items={midiItems} onClose={onClose} />}
      {reset !== undefined && onChange && (
        <Action
          type='button'
          disabled={sameValue(value, reset)}
          onClick={() => {
            onChange(reset);
            onClose();
          }}
        >
          <UndoOutlined aria-hidden />
          Default
          <ActionValue>{format(reset)}</ActionValue>
        </Action>
      )}
      {rows ? (
        <Action
          type='button'
          disabled={!onClearModulations}
          onClick={() => {
            onClearModulations?.();
            onClose();
          }}
        >
          <CloseOutlined aria-hidden />
          Clear modulation
        </Action>
      ) : null}
    </MenuPanel>
  );
};

// the menu of a control (a knob, a fader, a value): opened by a right click (onContextMenu: also Ctrl+click, the menu
// key, a long press of Android), by a long press on a touch screen (a press `track` follows: held still LONG_PRESS
// ms, within STILL px) or by its dot of the routes (`open`); `anchorRef` on the box it opens under, `menu` rendered
// with the control, `midi` the mark of MIDI Learn of the control (null without one) and `midiAttrs` the attributes of
// its box. A control without a default, routes nor MIDI Learn has none: its right click is the browser's
export const useControlMenu = (props: ControlMenuProps) => {
  const midi = useMidiMark(props.midiTarget);
  const enabled =
    props.modulations !== undefined ||
    (props.defaultValue !== undefined && !!props.onChange) ||
    midi !== null;
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = React.useState<DOMRect | null>(null);
  // the press of the control while it is held: taken once the menu opens
  const press = useLongPress();
  const { take } = press;

  const open = React.useCallback(() => {
    const element = anchorRef.current;
    if (!element) return;
    take();
    setAnchor(element.getBoundingClientRect());
  }, [take]);
  const close = React.useCallback(() => setAnchor(null), []);

  const onContextMenu = React.useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      open();
    },
    [open]
  );

  // a press of the control from its pointerdown, followed while it is held (one pointer, the main button): `onMove`
  // while it moves the control, `onEnd` when it is let go or lost (`tapped`: a finger let go where it was pressed, the
  // menu didn't open). A press the menu opened from moves the control no more, a finger moves it only once past STILL px
  // (`waits`: held still it changes nothing before the menu opens). Shift+Alt+click switches the polarity of the
  // selected route, the control doesn't move. False when the press isn't followed
  const track = (
    e: React.PointerEvent,
    onMove: (move: PointerEvent) => void,
    onEnd?: (tapped: boolean) => void
  ) => {
    const shown = props.modulations?.find(({ selected }) => selected);
    if (e.button === 0 && e.shiftKey && e.altKey && shown?.onPolarity) {
      shown.onPolarity(!shown.bipolar);
      return false;
    }
    const waits = enabled && (e.pointerType === 'touch' || e.pointerType === 'pen');
    return press.track(e, { waits, onLongPress: open, onMove, onEnd }) && { waits };
  };

  return {
    anchorRef,
    open: enabled ? open : undefined,
    onContextMenu: enabled ? onContextMenu : undefined,
    track,
    menu: enabled && anchor ? <ControlMenu {...props} anchor={anchor} onClose={close} /> : null,
    midi,
    midiAttrs: midiAttrs(props.midiTarget, midi),
  };
};
