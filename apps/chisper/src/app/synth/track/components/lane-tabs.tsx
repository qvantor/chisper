import React from 'react';
import { keyframes, styled } from 'styled-components';
import cls from 'classnames';
import { distinctUntilChanged, map } from 'rxjs';
import hexToRgba from 'hex-to-rgba';
import { Dropdown } from 'antd';
import { MdAdd, MdPowerSettingsNew, MdReplay } from 'react-icons/md';
import { MacroId, MACROS } from '@chisper/preset-schema';
import { text10, theme } from '@chisper/ui-kit';
import { useBehaviorSubject, useBehaviorSubjectField, useObservable } from '@chisper/rxjs-react';
import { readStored, writeStored } from '../../../common/services';
import { useModulation } from '../../common/modules';
import { SOURCE_COLORS, sourceLabel } from '../../envelope/envelope-colors';
import { useRouteCount } from '../../modulation/source-tabs';
import { useTrack } from '../modules/track';
import { clamp } from '../track-edit';
import { releaseLost } from './roll-cell';
import { RollEditor } from './use-roll-editor';

// px of the row of the tabs, of the lane as it opens (VEL as it was), of the lane and of the grid of the notes at
// least, a step of the arrows on the separator
export const TABS_HEIGHT = 24;
export const LANE_DEFAULT = 83;
export const LANE_MIN = 56;
export const GRID_MIN = 72;
const KEY_STEP = 8;
// the height of the lane, one for all its tabs (localStorage, not in the clip)
const LANE_HEIGHT_KEY = 'rollLaneHeight';
const isHeight = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= LANE_MIN;

// the height of the lane under the roll as it was set (kept by the browser), set (within LANE_MIN and `max`) and
// back to its default
export const useLaneHeight = () => {
  const [height, setHeight] = React.useState(() =>
    readStored('localStorage', LANE_HEIGHT_KEY, LANE_DEFAULT, isHeight)
  );
  const set = React.useCallback((next: number, max: number) => {
    const clamped = Math.round(clamp(next, LANE_MIN, max));
    setHeight(clamped);
    writeStored('localStorage', LANE_HEIGHT_KEY, clamped === LANE_DEFAULT ? null : clamped);
  }, []);
  return [height, set] as const;
};

// the row between the grid of the notes and the lane: the tabs on the left, the rest of it the separator
const Row = styled.div`
  grid-column: 1 / -1;
  min-width: 0;
  display: flex;
  align-items: stretch;
  background: ${theme.colors.primaryDark};
  border-top: 1px solid ${theme.colors.primaryDarkMediumContrast};
`;

// the tabs: scrolled across where they don't fit
const List = styled.div`
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
`;

const Tab = styled.div`
  ${text10};
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  color: ${theme.colors.primaryDarkHighContrast};
  font-weight: 600;
  letter-spacing: 0.5px;
  white-space: nowrap;
  cursor: pointer;
  border-right: 1px solid ${theme.colors.primaryDarkMediumContrast};
  transition:
    background 120ms,
    color 120ms;

  &:hover {
    color: ${theme.colors.white};
  }

  &.active {
    color: ${theme.colors.white};
    background: ${hexToRgba(theme.colors.primaryDarkMediumContrast, 0.7)};
    box-shadow: inset 0 -2px 0 var(--tab-color, ${theme.colors.accent});
  }

  &.off .name {
    opacity: 0.5;
    text-decoration: line-through;
  }

  &:focus-visible {
    outline: 1px solid ${theme.colors.accent};
    outline-offset: -1px;
  }
`;

const Dot = styled.span`
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--tab-color);
`;

// REC writes the line of the macro now: a red dot, pulsing
const pulse = keyframes`
  to {
    opacity: 0.35;
  }
`;
const RecMark = styled.span`
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: ${theme.colors.red};
  animation: ${pulse} 1s ease-in-out infinite alternate;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
`;

// a macro without routes: its line moves nothing
const Note = styled.span`
  color: ${theme.colors.primaryDarkHighContrast};
  font-weight: 400;
  opacity: 0.8;
`;

const IconKey = styled.button`
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  opacity: 0.75;

  &:hover {
    opacity: 1;
    background: ${hexToRgba(theme.colors.white, 0.12)};
  }

  &.on {
    color: var(--tab-color);
    opacity: 1;
  }

  &.taken {
    color: ${theme.colors.secondAccent};
    opacity: 1;
  }
`;

const Add = styled(IconKey)`
  width: 24px;
  height: auto;
  border-radius: 0;
  font-size: 14px;
  color: ${theme.colors.primaryDarkHighContrast};
`;

// the free part of the row: dragged up or down it sets the height of the lane, a double click its default
const Separator = styled.div`
  flex: 1 1;
  min-width: 24px;
  cursor: row-resize;
  touch-action: none;
  outline: none;

  &:hover,
  &:focus-visible,
  &.dragging {
    background: ${hexToRgba(theme.colors.white, 0.06)};
  }
`;

// the name of a macro (sourceLabel) and the number of its routes
const useMacroInfo = (id: MacroId) => {
  const [{ $macroNames }] = useModulation();
  const names = useBehaviorSubject($macroNames);
  return { name: sourceLabel(id, names), routes: useRouteCount(id) };
};

const routesText = (count: number) => (count ? `${count} route${count === 1 ? '' : 's'}` : 'no routes');

// the tab of the line of a macro: its color and name (without routes: no routes), a mark while REC writes it, the key
// that switches its line on and off (a line of points), the one that gives the macro back to it while a hand took it
// over; its menu (a right click): the line copied, pasted in its place, cleared, its tab closed with it
const MacroTab = ({ id, editor }: { id: MacroId; editor: RollEditor }) => {
  const [{ $takenOver }, { switchLine, resumeLine }] = useTrack();
  const [{ $written }] = useModulation();
  const index = MACROS.indexOf(id);
  const line = editor.clip.auto?.[id];
  const taken = useBehaviorSubjectField($takenOver, index);
  // (whether REC writes it: not every level it writes)
  const writing = useObservable(
    React.useMemo(
      () =>
        $written.pipe(
          map((levels) => levels[index] !== null),
          distinctUntilChanged()
        ),
      [$written, index]
    ),
    $written.value[index] !== null
  );
  const { name, routes } = useMacroInfo(id);
  const active = editor.lane === id;
  const off = !!line?.off;
  const items = [
    { key: 'copy', label: 'Copy line', disabled: !line },
    { key: 'paste', label: 'Paste line', disabled: !editor.canPasteLine },
    { key: 'clear', label: 'Clear', disabled: !line },
    { key: 'close', label: 'Remove', danger: true },
  ];
  const onMenu = ({ key }: { key: string }) => {
    if (key === 'copy') editor.copyLine(id);
    if (key === 'paste') editor.pasteLine(id);
    if (key === 'clear') editor.clearLine(id);
    if (key === 'close') editor.closeTab(id);
  };
  return (
    <Dropdown trigger={['contextMenu']} menu={{ items, onClick: onMenu }}>
      <Tab
        role='tab'
        tabIndex={-1}
        aria-selected={active}
        className={cls({ active, off })}
        style={{ '--tab-color': SOURCE_COLORS[id] } as React.CSSProperties}
        title={routes ? undefined : 'This macro has no routes: its line moves nothing'}
        onClick={() => editor.setLane(id)}
        data-testid={`lane-tab-${id}`}
      >
        <Dot aria-hidden />
        <span className='name'>{name}</span>
        {!routes && <Note>no routes</Note>}
        {writing && <RecMark role='img' aria-label='Recording' title='REC writes this line' />}
        {taken && (
          <IconKey
            type='button'
            className='taken'
            aria-label={`Play the line of ${name} again`}
            title='A hand took the macro: play its line again'
            onClick={(e) => {
              e.stopPropagation();
              resumeLine(id);
            }}
          >
            <MdReplay />
          </IconKey>
        )}
        {line && (
          <IconKey
            type='button'
            className={cls({ on: !off })}
            aria-label={off ? `Turn the line of ${name} on` : `Turn the line of ${name} off`}
            aria-pressed={!off}
            onClick={(e) => {
              e.stopPropagation();
              switchLine(id, off);
            }}
          >
            <MdPowerSettingsNew />
          </IconKey>
        )}
      </Tab>
    </Dropdown>
  );
};

// an item of the menu of +: a macro with no tab, its name and routes
const AddItem = ({ id }: { id: MacroId }) => {
  const { name, routes } = useMacroInfo(id);
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <Dot aria-hidden style={{ '--tab-color': SOURCE_COLORS[id] } as React.CSSProperties} />
      {name}
      <Note>{routesText(routes)}</Note>
    </span>
  );
};

interface Props {
  editor: RollEditor;
  // px of the lane, of the grid of the notes now; the height of the lane set
  height: number;
  gridHeight: number;
  onHeight: (height: number, max: number) => void;
}

// the row of the tabs of the lane under the notes: VEL (always), the lines of the macros (those of the clip, those
// opened), + (the macros with none: their names and routes; hidden once all four have one); its free part the
// separator of the lane and the grid (dragged, its arrows; a double click: the lane as it opens; never past the least of
// either)
export const LaneTabs = ({ editor, height, gridHeight, onHeight }: Props) => {
  const missing = MACROS.filter((id) => !editor.tabs.includes(id));
  const drag = React.useRef<{ y: number; height: number } | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const stopDrag = () => {
    drag.current = null;
    setDragging(false);
  };
  // the lane and the grid share their heights: the lane takes from the grid down to its least
  const max = height + gridHeight - GRID_MIN;
  return (
    <Row>
      <List role='tablist' aria-label='Lanes'>
        <Tab
          role='tab'
          tabIndex={-1}
          aria-selected={editor.lane === 'vel'}
          className={cls({ active: editor.lane === 'vel' })}
          onClick={() => editor.setLane('vel')}
          data-testid='lane-tab-vel'
        >
          VEL
        </Tab>
        {editor.tabs.map((id) => (
          <MacroTab key={id} id={id} editor={editor} />
        ))}
        {missing.length > 0 && (
          <Dropdown
            trigger={['click']}
            menu={{
              items: missing.map((id) => ({ key: id, label: <AddItem id={id} /> })),
              onClick: ({ key }) => editor.setLane(key as MacroId),
            }}
          >
            <Add type='button' aria-label='Add a line of a macro' title='Add a line of a macro'>
              <MdAdd />
            </Add>
          </Dropdown>
        )}
      </List>
      <Separator
        role='separator'
        aria-orientation='horizontal'
        aria-label='Height of the lane'
        aria-valuenow={height}
        aria-valuemin={LANE_MIN}
        aria-valuemax={Math.max(LANE_MIN, max)}
        tabIndex={0}
        className={cls({ dragging })}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          drag.current = { y: e.clientY, height };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const current = drag.current;
          if (!current) return;
          if (releaseLost(e)) {
            stopDrag();
            return;
          }
          onHeight(current.height - (e.clientY - current.y), max);
        }}
        onPointerUp={stopDrag}
        onLostPointerCapture={stopDrag}
        onDoubleClick={() => onHeight(LANE_DEFAULT, max)}
        onKeyDown={(e) => {
          // (the arrows of the separator move no note: the keys of the roll skip a key taken)
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          onHeight(height + (e.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP), max);
        }}
        data-testid='lane-separator'
      />
    </Row>
  );
};
