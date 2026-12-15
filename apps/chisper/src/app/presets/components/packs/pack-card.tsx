import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { LoadingOutlined } from '@ant-design/icons';
import { AiOutlineDown, AiOutlineLeft, AiOutlineRight } from 'react-icons/ai';
import { keepFocus, text10, text12, textBold12, theme } from '@chisper/ui-kit';
import { genreLabel, Pack, PackPreset, packRowName, roleLabel, subgenreLabel } from '@chisper/preset-schema';
import {
  RetryKey,
  SCREEN_LINE,
  screenItemStyle,
  screenLitStyle,
  screenScrollStyle,
  ScreenKey,
} from '../../../common/components';
import { PackBrowserState } from '../../hooks/use-pack-browser';
import { PresetBrowserState } from '../../hooks/use-preset-browser';
import { bpmLabel, contentsOf, lengthOf, packSections } from '../../hooks/pack-list';
import { BlockedTip, only } from '../browser-parts';
import { PlayIcon, StopIcon } from '../feature-icons';
import { TextKey } from '../preset-filters';
import { PresetMacros } from '../preset-macros';
import { PackCover } from './pack-cover';

const { colors } = theme;

const Root = styled.section`
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

// what the card shows: on a computer its rows scrolled under the rest, on a phone all of it scrolled
const Body = styled.div`
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;

  .phone & {
    ${screenScrollStyle};
    padding: 10px 12px 14px;
  }
`;

// the top of the card of a phone: back to the packs (those it is of), its place among them and the steps through them
const PhoneTop = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 48px;
  padding: 0 4px 0 6px;
  border-bottom: ${SCREEN_LINE};
`;

const Place = styled.span`
  ${text12};
  flex: none;
  margin-left: auto;
  padding: 0 4px;
  color: ${colors.primaryDarkHighContrast};
  font-variant-numeric: tabular-nums;
`;

const PackStep = styled(ScreenKey)`
  width: 40px;
  height: 40px;
  padding: 0;
  justify-content: center;
`;

const Top = styled.div`
  flex: none;
  display: flex;
  gap: 14px;
`;

// back to the packs (the card in place of their covers)
const Back = styled(ScreenKey)`
  flex: none;
  align-self: flex-start;
  height: 28px;
  margin: -6px 0 -4px -6px;
  font-size: 12px;
  letter-spacing: 0.3px;
  text-transform: none;

  .phone & {
    flex: 0 1 auto;
    align-self: center;
    min-width: 0;
    height: 40px;
    margin: 0;
  }

  & > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

const Cover = styled(PackCover)`
  flex: none;
  width: 132px;
  height: 132px;
  box-shadow: 0 4px 14px rgb(0 0 0 / 40%);

  .phone & {
    width: 112px;
    height: 112px;
  }
`;

const Head = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
`;

const Kicker = styled.span`
  ${text10};
  color: ${colors.primaryDarkHighContrast};
  font-weight: 700;
  letter-spacing: 1.5px;
  text-transform: uppercase;
`;

const Name = styled.h2`
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  font-size: 17px;
  line-height: 21px;
  font-weight: 700;
  color: ${colors.white};
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
`;

const Sub = styled.span`
  font-size: 11.5px;
  color: ${colors.primaryDarkHighContrast};
`;

// ◀, Play of the pack (round, the green of Play), ▶; PLAY ALL on the line under them
const Transport = styled.div`
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 6px;
`;

const StepKey = styled(ScreenKey)`
  width: 28px;
  height: 28px;
  padding: 0;
  justify-content: center;
`;

const PlayKey = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  flex: none;
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: ${colors.accent};
  color: ${colors.primaryDark};
  cursor: pointer;

  svg {
    width: 14px;
    height: 14px;
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  &:focus-visible {
    outline: 1px solid ${colors.white};
    outline-offset: 2px;
  }
`;

// PLAY ALL: its light green while on
const AllKey = styled(ScreenKey)`
  align-self: flex-start;
  height: 26px;
  gap: 7px;
  padding: 0 10px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  font-size: 10.5px;
  letter-spacing: 0.8px;

  &::before {
    content: '';
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: ${colors.primaryDarkMediumContrast};
  }

  &[aria-pressed='true'] {
    color: ${colors.white};
  }

  &[aria-pressed='true']::before {
    background: ${colors.accent};
    box-shadow: 0 0 6px ${hexToRgba(colors.accent, 0.8)};
  }
`;

const Chips = styled.div`
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
`;

const Chip = styled.span`
  ${text10};
  height: 20px;
  display: flex;
  align-items: center;
  padding: 0 7px;
  border-radius: 2px;
  background: ${hexToRgba(colors.primaryDarkMediumContrast, 0.55)};
  color: ${colors.white};
  font-size: 11px;
  font-weight: 500;

  &.bpm {
    background: ${hexToRgba(colors.accent, 0.14)};
    color: ${colors.accent};
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
`;

const Description = styled.p`
  flex: none;
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: ${hexToRgba(colors.white, 0.78)};
  overflow-wrap: anywhere;

  &.clamped {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
  }
`;

const MoreKey = styled(TextKey)`
  flex: none;
  align-self: flex-start;
  margin-top: -8px;
  font-size: 12px;
`;

// a description this long (characters) shows its first lines, More the rest
const LONG_DESCRIPTION = 150;

// the description of the pack: a long one its first lines, More and Less
const About = ({ text }: { text: string }) => {
  const [more, setMore] = React.useState(false);
  const long = text.length > LONG_DESCRIPTION;
  return (
    <>
      <Description className={cls({ clamped: long && !more })}>{text}</Description>
      {long && (
        <MoreKey aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Less' : 'More'}
        </MoreKey>
      )}
    </>
  );
};

const ListHead = styled.div`
  ${text10};
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  color: ${colors.primaryDarkHighContrast};

  h3 {
    flex: 1;
    margin: 0;
    font: inherit;
    font-weight: 700;
    letter-spacing: 1.5px;
  }

  span {
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  span.playing {
    color: ${colors.accent};
  }
`;

const Rows = styled.div`
  ${screenScrollStyle};
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: -6px -6px 0;
  padding: 0 6px;

  .phone & {
    flex: none;
    overflow: visible;
  }
`;

const SectionTitle = styled.h4`
  ${text10};
  flex: none;
  margin: 0;
  padding: 12px 8px 5px;
  color: ${colors.primaryDarkHighContrast};
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 1.2px;
  text-transform: uppercase;
`;

// a preset of the pack: its number, the Play of its clip, its name (a click opens it and plays its clip), its role,
// its length; the selected one lit
const Row = styled.div`
  ${screenItemStyle};
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding-block: 0;
  cursor: pointer;

  &[aria-current='true'],
  &[aria-current='true']:hover {
    ${screenLitStyle};
  }

  .phone & {
    height: 40px;
  }
`;

const Number = styled.span`
  ${text10};
  flex: none;
  width: 20px;
  color: ${hexToRgba(colors.primaryDarkHighContrast, 0.8)};
  font-weight: 600;
  font-variant-numeric: tabular-nums;

  [aria-current='true'] > & {
    color: ${colors.secondAccent};
  }
`;

const RowName = styled.span`
  ${textBold12};
  flex: 1 1 auto;
  min-width: 0;
  color: ${colors.white};
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;

  [aria-current='true'] > & {
    color: ${colors.secondAccent};
  }
`;

const Role = styled.span`
  ${text10};
  flex: none;
  width: 46px;
  font-size: 11px;
  color: ${hexToRgba(colors.white, 0.75)};
`;

const Length = styled.span`
  ${text10};
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: ${colors.primaryDarkHighContrast};
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`;

// a sound that loops seamlessly (its length one round of it)
const LoopBadge = styled.span`
  padding: 0 4px;
  border: 1px solid ${hexToRgba(colors.accent, 0.5)};
  border-radius: 2px;
  color: ${colors.accent};
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  letter-spacing: 1px;
`;

const Note = styled.div`
  ${text12};
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 16px;
  color: ${colors.primaryDarkHighContrast};
  text-align: center;
`;

const PresetRow = ({
  browser,
  pack,
  preset,
  index,
}: {
  browser: PresetBrowserState;
  pack: Pack;
  preset: PackPreset;
  index: number;
}) => {
  const { packs } = browser;
  const playing = index === packs.heardIndex;
  const blocked = playing ? null : browser.auditionBlocked;
  const name = packRowName(preset);
  return (
    <Row aria-current={index === packs.index} data-preset={preset.id} onClick={() => packs.playRow(preset)}>
      <Number>{String(index + 1).padStart(2, '0')}</Number>
      <BlockedTip reason={blocked}>
        <ScreenKey
          className='square'
          aria-label={playing ? 'Stop its clip' : `Play ${name}`}
          aria-pressed={playing}
          disabled={blocked !== null}
          onClick={only(() => packs.playRow(preset))}
        >
          {playing ? <StopIcon /> : <PlayIcon />}
        </ScreenKey>
      </BlockedTip>
      <RowName>{name}</RowName>
      {pack.kind === 'loops' && <Role>{preset.role && roleLabel(preset.role)}</Role>}
      <Length>
        {preset.loop && <LoopBadge title='Loops seamlessly: its length is one round'>LOOP</LoopBadge>}
        {lengthOf(preset)}
      </Length>
    </Row>
  );
};

// what the card says of the place of a row in the pack: the one heard, else the one selected, else how many
const placeOf = ({ heardIndex, index }: PresetBrowserState['packs'], pack: Pack, count: number) => {
  if (heardIndex >= 0) return `Playing ${heardIndex + 1} of ${count}`;
  return index >= 0 ? `${index + 1} of ${count}` : contentsOf(pack, count);
};

// the packs the card is of: all of them, or those of a genre or a subgenre
const scopeOf = ({ filter }: PackBrowserState) => {
  if (!filter.genre) return 'Packs';
  return `Packs · ${filter.subgenre ? subgenreLabel(filter.genre, filter.subgenre) : genreLabel(filter.genre)}`;
};

// the top of the card of a phone: back to the packs, the place of the pack among those shown, ◀ ▶ through them (each
// opens, nothing heard)
const PackSteps = ({ packs, back }: { packs: PackBrowserState; back: React.ReactNode }) => {
  const shown = packs.groups.flatMap((group) => group.packs);
  const at = shown.findIndex(({ slug }) => slug === packs.slug);
  const to = (direction: 1 | -1) => {
    const next = shown[at + direction];
    if (next) packs.openPack(next);
  };
  return (
    <PhoneTop>
      {back}
      {at >= 0 && (
        <Place>
          {at + 1} of {shown.length}
        </Place>
      )}
      <PackStep aria-label='Previous pack' disabled={at <= 0} onClick={() => to(-1)}>
        <AiOutlineLeft />
      </PackStep>
      <PackStep aria-label='Next pack' disabled={at < 0 || at >= shown.length - 1} onClick={() => to(1)}>
        <AiOutlineRight />
      </PackStep>
    </PhoneTop>
  );
};

// the card without its pack: it loads, it failed (Retry), none is chosen
const PackNotes = ({ packs }: { packs: PackBrowserState }) => (
  <>
    {packs.packLoading && (
      <Note>
        <LoadingOutlined aria-label='Loading' />
      </Note>
    )}
    {packs.packError !== null && (
      <Note role='alert'>
        {packs.packError}
        <RetryKey onClick={packs.retryPack}>Retry</RetryKey>
      </Note>
    )}
    {!packs.packLoading && packs.packError === null && (
      <Note>Choose a pack: its presets, each with its clip</Note>
    )}
  </>
);

// what the card shows of its pack
const PackAbout = ({ browser, pack }: { browser: PresetBrowserState; pack: Pack }) => {
  const { packs } = browser;
  const count = pack.presets.length;
  const blocked = packs.heard ? null : browser.auditionBlocked;
  const selected = packs.index >= 0 ? pack.presets[packs.index] : undefined;
  return (
    <>
      <Top>
        <Cover key={pack.slug} pack={{ ...pack, count }} />
        <Head>
          <Kicker>
            {genreLabel(pack.genre)} › {subgenreLabel(pack.genre, pack.subgenre)}
          </Kicker>
          <Name>{pack.name}</Name>
          <Sub>{contentsOf(pack, count)}, each a preset with its clip</Sub>
          <Transport>
            <StepKey aria-label='Previous preset of the pack' onClick={() => packs.step(-1)}>
              <AiOutlineLeft />
            </StepKey>
            <BlockedTip reason={blocked}>
              <PlayKey
                aria-label={packs.heard ? 'Stop' : 'Play'}
                disabled={blocked !== null}
                onClick={packs.togglePack}
              >
                {packs.heard ? <StopIcon /> : <PlayIcon />}
              </PlayKey>
            </BlockedTip>
            <StepKey aria-label='Next preset of the pack' onClick={() => packs.step(1)}>
              <AiOutlineRight />
            </StepKey>
          </Transport>
          <AllKey
            aria-pressed={packs.playAll}
            title='Each preset of the pack plays its clip once, then the next'
            onClick={packs.togglePlayAll}
          >
            PLAY ALL
          </AllKey>
        </Head>
      </Top>
      {(pack.bpm || pack.roles.length > 0) && (
        <Chips>
          {pack.bpm && <Chip className='bpm'>{bpmLabel(pack.bpm)}</Chip>}
          {pack.roles.map((role) => (
            <Chip key={role}>{roleLabel(role)}</Chip>
          ))}
        </Chips>
      )}
      {pack.description && <About key={pack.slug} text={pack.description} />}
      <PresetMacros browser={browser} of={selected?.name} />
      <ListHead>
        <h3>PRESETS WITH CLIPS</h3>
        <span className={packs.heard ? 'playing' : undefined} role='status'>
          {placeOf(packs, pack, count)}
        </span>
      </ListHead>
      <Rows role='group' aria-label='Presets of the pack'>
        {packSections(pack).map(({ title, rows }) => (
          <React.Fragment key={`${title}-${rows[0].index}`}>
            {title && <SectionTitle>{title}</SectionTitle>}
            {rows.map(({ preset, index }) => (
              <PresetRow
                key={`${preset.id}-${preset.clip.id}`}
                browser={browser}
                pack={pack}
                preset={preset}
                index={index}
              />
            ))}
          </React.Fragment>
        ))}
      </Rows>
    </>
  );
};

interface Props {
  browser: PresetBrowserState;
  // a phone: the card in place of the list, its rows scrolled with it
  phone?: boolean;
  // the card in place of the covers: back to them on its top (none: the card beside them)
  onBack?: () => void;
}

// the card of the pack chosen: its cover, genre, name, what it has, ◀ Play ▶ and PLAY ALL, its tempo and roles (loops),
// its description, the macros of the preset open, its presets with their clips (a set of sound effects in its
// sections, a sound that loops marked)
export const PackCard = ({ browser, phone = false, onBack }: Props) => {
  const { packs } = browser;
  const back = onBack && (
    <Back aria-label='Back to the packs' onClick={onBack}>
      <AiOutlineDown />
      <span>{phone ? scopeOf(packs) : 'All packs'}</span>
    </Back>
  );
  return (
    <Root aria-label='Pack card' className={cls({ phone })}>
      {phone && back && <PackSteps packs={packs} back={back} />}
      <Body>
        {!phone && back}
        {packs.pack ? <PackAbout browser={browser} pack={packs.pack} /> : <PackNotes packs={packs} />}
      </Body>
    </Root>
  );
};
