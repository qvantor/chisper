import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import { distinctUntilChanged, map } from 'rxjs';
import { MdDragIndicator } from 'react-icons/md';
import { Dropdown, DropdownProps, MenuProps } from 'antd';
import { ModSource } from '@chisper/preset-schema';
import { startModDrag, theme, useLongPress } from '@chisper/ui-kit';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import { headerTabStyle } from '../../common/components';
import { ModRoute } from '../common/modules/modulation';
import { useEnvelopes, useModulation } from '../common/modules';
import { bipolarByDefault } from '../common/modulation/modulation-targets';
import { FilterContext } from '../filter/modules';
import { SOURCE_COLORS, SOURCE_LABELS, sourceLabel } from '../envelope/envelope-colors';

// the whole header (a plain one): a segmented control on its grey, as high as the other headers
const Root = styled.div`
  flex: 1 1;
  min-width: 0;
  display: flex;
  gap: 2px;
  padding: 2px;
`;

// an equal share of the header each, its label white as the titles of the other headers, after a dot of the color
// of its source (the color of its routes on the knobs). The selected one is a white key with a dark label, the one
// a section shows while another section's is selected a translucent one
const Tab = styled.button`
  ${headerTabStyle};
  flex: 1 1 0;
  min-width: 0;
  height: 17px;
  padding: 0 6px;
  touch-action: none;

  &.selected {
    cursor: grab;
  }

  &.shown {
    color: ${theme.colors.primaryDarkMediumContrast};
    background: rgba(255, 255, 255, 0.55);
  }

  /* never an outline: the selected one is a white key */
  &:focus-visible {
    outline: none;
  }
`;

// the dot and the name of its source, centered in the tab
const Label = styled.span`
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
`;

// a white ring around it (the colors are about as dark as the grey of the header), the number of the routes of
// its source in it (none: empty)
const Dot = styled.span`
  flex: none;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px ${theme.colors.white};
  font-size: 9px;
  font-weight: 700;
  line-height: 13px;
  text-align: center;
  color: ${theme.colors.white};
`;

// the grip of the selected tab, in its right corner: the label stays centered
const GRIP_RIGHT = 3;
const GRIP_SIZE = 13;
const Grip = styled(MdDragIndicator)`
  position: absolute;
  right: ${GRIP_RIGHT}px;
  top: 50%;
  transform: translateY(-50%);
  font-size: ${GRIP_SIZE}px;
  color: ${theme.colors.primaryMediumContrast};
`;

// px a side of the label has at least for the grip: from the edge of the tab to the left of its dots (they end 9/24
// of the icon off its left side) and 3 px off the label
const GRIP_ROOM = GRIP_RIGHT + (GRIP_SIZE * 15) / 24 + 3;

// a ref of the label of a tab and whether the grip fits right of it (the label centered: as much room on each side;
// a narrow tab, VELO | NOTE in a narrow column, has none). The tab and the label are observed: a column resized, the
// font loaded. Until a size (the specs) it fits
const useGripFits = () => {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [fits, setFits] = React.useState(true);
  React.useLayoutEffect(() => {
    const label = ref.current;
    const tab = label?.parentElement;
    if (!label || !tab) return;
    const observer = new ResizeObserver(() =>
      setFits((tab.clientWidth - label.offsetWidth) / 2 >= GRIP_ROOM)
    );
    observer.observe(tab);
    observer.observe(label);
    return () => observer.disconnect();
  }, []);
  return [ref, fits] as const;
};

type TabAttributes = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'id' | 'onSelect'>;

interface SourceTabProps<S extends ModSource> extends TabAttributes {
  id: S;
  // it is the selected source (the knobs show its routes): a white key with the grip
  selected: boolean;
  // the section shows it while another source is selected: a translucent key
  shown?: boolean;
  // selected (or dropped on a knob)
  onSelect: (id: S) => void;
  // the knobs its source goes to (all by default): the others don't light up while it is dragged
  accepts?: (target: string) => boolean;
  // held still by a finger (the menu of the tab: a long press opens it)
  onLongPress?: () => void;
}

// the number of the routes of `source`
const routeCount = (source: ModSource, routes: ModRoute[]) =>
  routes.filter((route) => route.source === source).length;

// the number of the routes of a source: a route added or removed renders, not an amount
export const useRouteCount = (id: ModSource) => {
  const [{ $routes }] = useModulation();
  const $count = React.useMemo(
    () =>
      $routes.pipe(
        map((routes) => routeCount(id, routes)),
        distinctUntilChanged()
      ),
    [$routes, id]
  );
  return useObservable($count, routeCount(id, $routes.value));
};

// what a tab of a source does whatever it looks like (a tab of a header, the plate of a macro), its handlers: a click
// selects it, a press drags it onto a knob (under its label: the name of a macro given one), which assigns its
// source to it at +50% (an LFO bipolar on a knob centered on 0: Var of an EQ type by the type of the filter; a
// macro uni) and selects it, the knobs show the new route at once. With `onLongPress` (a tab with a menu) a finger
// held still LONG_PRESS ms (within STILL px, under the THRESHOLD of the drag) calls it: the press drags no more
export const useSourceTab = <S extends ModSource>(
  id: S,
  onSelect: (id: S) => void,
  accepts?: (target: string) => boolean,
  onLongPress?: () => void
) => {
  const [{ $macroNames }, { addRoute }] = useModulation();
  const filter = React.useContext(FilterContext)?.[0];
  const press = useLongPress();
  return {
    onClick: () => onSelect(id),
    onPointerDown: (e: React.PointerEvent) => {
      const stop = startModDrag(e, {
        label: sourceLabel(id, $macroNames.value),
        color: SOURCE_COLORS[id],
        accepts,
        onDrop: (target) => {
          addRoute(id, target, undefined, bipolarByDefault(id, target, filter?.$filterType.value));
          onSelect(id);
        },
      });
      if (onLongPress && (e.pointerType === 'touch' || e.pointerType === 'pen'))
        press.track(e, {
          waits: true,
          onLongPress: () => {
            if (stop()) onLongPress();
          },
          // (the drag follows the finger)
          onMove: () => undefined,
        });
    },
  };
};

// the tab of a source (useSourceTab): the dot has the number of the routes of its source, the grip of the selected
// one tells it where it fits
const SourceTab = <S extends ModSource>({
  id,
  selected,
  shown,
  onSelect,
  accepts,
  onLongPress,
  ...attributes
}: SourceTabProps<S>) => {
  const count = useRouteCount(id);
  const handlers = useSourceTab(id, onSelect, accepts, onLongPress);
  const [label, fits] = useGripFits();
  return (
    <Tab type='button' {...attributes} {...handlers} className={cls({ selected, shown: shown && !selected })}>
      <Label ref={label}>
        <Dot aria-hidden data-testid='route-count' style={{ background: SOURCE_COLORS[id] }}>
          {count || null}
        </Dot>
        {SOURCE_LABELS[id]}
      </Label>
      {selected && fits && <Grip aria-hidden data-testid='env-grip' />}
    </Tab>
  );
};

// the menu of a tab opens on a right click (a long press of Android too), on a touch screen on a long press as well
// (iOS sends no contextmenu: `onLongPress` of the tab)
const MENU_TRIGGER: DropdownProps['trigger'] = ['contextMenu'];

interface Props<S extends ModSource> {
  // the accessible name of the tabs
  label: string;
  sources: readonly S[];
  // the tab of the source the section shows (the ENV section: the last envelope selected), a translucent key while
  // another source is selected; without it the section shows each of its sources (VELO)
  shown?: S;
  // a tab was selected (or dropped on a knob): the section shows it
  onSelect?: (id: S) => void;
  // the knobs its sources go to (all by default): the others don't light up while one is dragged
  accepts?: (target: string) => boolean;
  // the menu of a tab, by its source (a right click, a long press on a touch screen: NOTE's)
  menus?: Partial<Record<S, MenuProps>>;
}

// the tabs of sources in the header of a section, ENV 1 | ENV 2 | ENV 3, VELO or LFO 1 | … | LFO 4 (SourceTab each):
// the selected one (of every source, the tabs of the other sections too) is the source the knobs show the routes of
export const SourceTabs = <S extends ModSource>({
  label,
  sources,
  shown,
  onSelect,
  accepts,
  menus,
}: Props<S>) => {
  const [{ $selected }, { select: selectSource }] = useEnvelopes();
  const selected = useBehaviorSubject($selected);
  const select = (id: S) => {
    selectSource(id);
    onSelect?.(id);
  };
  // the tab whose menu is open (a right click, a long press: what the rest of that press sends, the contextmenu of
  // Android, the mousedown and the click of iOS, is on the tab and closes it not; a press out of it or an item does)
  const [open, setOpen] = React.useState<S | null>(null);
  return (
    <Root role='tablist' aria-label={label}>
      {sources.map((id) => {
        const menu = menus?.[id];
        const tab = (
          <SourceTab
            key={id}
            id={id}
            role='tab'
            // the tab of what the section shows: one of each tablist
            aria-selected={shown === undefined || id === shown}
            selected={id === selected}
            shown={id === shown}
            onSelect={select}
            accepts={accepts}
            onLongPress={menu && (() => setOpen(id))}
          />
        );
        return menu ? (
          <Dropdown
            key={id}
            trigger={MENU_TRIGGER}
            menu={menu}
            open={open === id}
            onOpenChange={(next) => setOpen(next ? id : null)}
          >
            {tab}
          </Dropdown>
        ) : (
          tab
        );
      })}
    </Root>
  );
};
