import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { combineLatest, distinctUntilChanged, map } from 'rxjs';
import { Handle, keepFocus, text10, theme } from '@chisper/ui-kit';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import { MACROS } from '@chisper/preset-schema';
import { featureUsed } from '../../common/services/analytics';
import { SCREEN_LINE } from '../../common/components';
import { useModulation } from '../../synth/common/modules';
import { MACRO_PRECISION, ModRoute } from '../../synth/common/modules/modulation';
import { MACRO_LINE_COLORS, sourceLabel } from '../../synth/envelope/envelope-colors';
import { MacroKnob } from '../../synth/macros';
import { useTrack } from '../../synth/track/modules/track';
import { PresetBrowserState } from '../hooks/use-preset-browser';
import { usePresets } from '../modules/presets';

const { colors } = theme;

// the macros of the card: inside the frame of the clip under it (a line between), else a frame of their own
const Root = styled.section`
  flex: none;
  display: flex;
  flex-direction: column;

  &.inside {
    border-top: ${SCREEN_LINE};
  }

  &:not(.inside) {
    border: 1px solid ${hexToRgba(colors.white, 0.06)};
    border-radius: 3px;
    background: rgb(0 0 0 / 30%);
  }

  .phone &:not(.inside) {
    border: none;
  }
`;

const Head = styled.div`
  ${text10};
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  color: ${colors.primaryDarkHighContrast};

  .phone & {
    height: 34px;
  }
`;

const Title = styled.h4`
  margin: 0;
  font: inherit;
  font-weight: 700;
  letter-spacing: 1.5px;
`;

// the preset they are of, after the title (the card of a pack: one of its presets)
const Of = styled.span`
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  font-weight: 600;
  color: ${colors.primaryDarkHighContrast};
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
`;

// RESET: in the lit blue of the browser, as tall as the head on a phone (a finger)
const Reset = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  height: 100%;
  margin-right: -10px;
  padding: 0 10px;
  border: none;
  background: none;
  color: ${colors.secondAccent};
  font: inherit;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 1px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;

  &:hover {
    color: ${colors.white};
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
    outline-offset: -1px;
  }

  .phone & {
    font-size: 11.5px;
  }
`;

const Cells = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 0 6px 10px;

  .phone & {
    padding-bottom: 12px;
  }
`;

const Cell = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
`;

// the knob of a macro without routes, as MacroKnob lays its own out: dimmed (disabled), at 0
const DimKnob = styled.div`
  flex: none;
  margin: -4px 0;
`;

// its plate and its name in a line under the knob
const Caption = styled.div`
  max-width: 100%;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 600;
  color: ${colors.white};

  &.dim {
    opacity: 0.5;
  }

  .phone & {
    font-size: 12.5px;
  }
`;

// the number of a macro on a plate of its color (the colors of its line in the piano roll)
const Plate = styled.span`
  flex: none;
  width: 14px;
  height: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 2px;
  background-image: linear-gradient(rgb(255 255 255 / 16%), rgb(255 255 255 / 0%) 70%);
  box-shadow: 0 1px 2px rgb(0 0 0 / 35%);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
  color: ${colors.white};
`;

const Name = styled.span`
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// the step of the knob of a macro a level is on
const stepOf = (level: number) => Math.round(level * MACRO_PRECISION);

// which macros have routes (the card shows their knobs)
const routedOf = (routes: readonly ModRoute[]) =>
  MACROS.map((id) => routes.some((route) => route.source === id));

// a macro with routes is not at the level the preset has (none known: nothing to go back to)
const editedOf = (
  levels: readonly number[],
  preset: readonly number[] | null,
  routes: readonly ModRoute[]
) => {
  if (preset === null) return false;
  const routed = routedOf(routes);
  return levels.some((level, k) => routed[k] && stepOf(level) !== stepOf(preset[k]));
};

interface Props {
  browser: PresetBrowserState;
  // in the frame of the clip, under it (a desktop): no frame of its own
  inside?: boolean;
  // the name of the preset after the title (none: the card of the preset tells it)
  of?: string;
}

// MACROS of the card of the selected preset: the knobs of its macros with routes, the very macros of the synth (a turn
// moves the sound, a line of the clip that plays one gives it to the hand until Stop), each with its plate and its name;
// those without routes dimmed. RESET: the levels of the preset again, the lines given their macros back. While the
// preset opens the synth has the one before: all of them dimmed
export const PresetMacros = ({ browser, inside = false, of }: Props) => {
  const [{ $routes, $macros, $macroNames }, { setPresetMacros }] = useModulation();
  const [{ $takenOver }, { resumeLine }] = useTrack();
  const [{ $presetMacros }] = usePresets();
  const routes = useBehaviorSubject($routes);
  const names = useBehaviorSubject($macroNames);
  // (a turn renders the section only as it leaves the level of the preset or comes back to it)
  const edited = useObservable(
    React.useMemo(
      () =>
        combineLatest([$macros, $presetMacros, $routes]).pipe(
          map(([levels, presetLevels, all]) => editedOf(levels, presetLevels, all)),
          distinctUntilChanged()
        ),
      [$macros, $presetMacros, $routes]
    ),
    editedOf($macros.value, $presetMacros.value, $routes.value)
  );
  const opening = browser.opening;
  const routed = opening ? MACROS.map(() => false) : routedOf(routes);

  const reset = () => {
    const levels = $presetMacros.value;
    if (!levels) return;
    const now = routedOf($routes.value);
    featureUsed('macro', 'reset');
    setPresetMacros(MACROS.map((_, k) => (now[k] ? levels[k] : null)));
    MACROS.forEach((id, k) => {
      if (now[k] && $takenOver.value[k]) resumeLine(id);
    });
  };

  return (
    <Root aria-label='Macros' className={cls({ inside })}>
      <Head>
        <Title>MACROS</Title>
        {of && <Of>{of}</Of>}
        {!opening && edited && (
          <Reset title='Back to the levels of the preset' onClick={reset}>
            RESET
          </Reset>
        )}
      </Head>
      <Cells>
        {MACROS.map((id, k) => {
          const plate = (
            <Plate aria-hidden style={{ backgroundColor: MACRO_LINE_COLORS[id] }}>
              {k + 1}
            </Plate>
          );
          if (!routed[k])
            return (
              <Cell key={id} aria-hidden data-testid='macro-unused'>
                <DimKnob>
                  <Handle value={0} min={0} max={1} disabled />
                </DimKnob>
                <Caption className='dim'>{plate}</Caption>
              </Cell>
            );
          const name = sourceLabel(id, names);
          return (
            <Cell key={id}>
              <MacroKnob id={id} index={k} name={name} />
              <Caption>
                {plate}
                <Name title={name}>{name}</Name>
              </Caption>
            </Cell>
          );
        })}
      </Cells>
    </Root>
  );
};
