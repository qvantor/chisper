import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { LoadingOutlined } from '@ant-design/icons';
import { keepFocus, text10, text12, textBold12, theme } from '@chisper/ui-kit';
import { PackListItem, subgenreLabel } from '@chisper/preset-schema';
import { RetryKey, screenScrollStyle } from '../../../common/components';
import { TextKey } from '../preset-filters';
import { PackBrowserState } from '../../hooks/use-pack-browser';
import { contentsOf, packCount } from '../../hooks/pack-list';
import { PlayIcon, StopIcon } from '../feature-icons';
import { PackCover } from './pack-cover';

const { colors } = theme;

const Root = styled.div`
  ${screenScrollStyle};
  flex: 1 1 auto;
  min-height: 0;
  padding: 0 18px 22px;

  &.phone {
    padding: 0 12px 16px;
  }
`;

// the title of a group (its genre), how many packs it has, a hairline to the edge
const GroupTitle = styled.div`
  ${text10};
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 0 12px;
  color: ${colors.primaryDarkHighContrast};

  h3 {
    margin: 0;
    font: inherit;
    font-weight: 700;
    letter-spacing: 1.5px;
    text-transform: uppercase;
  }

  &::after {
    content: '';
    flex: 1;
    height: 1px;
    background: ${hexToRgba(colors.white, 0.08)};
  }
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(192px, 1fr));
  gap: 20px 18px;

  .phone & {
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 16px 12px;
  }
`;

// a pack: its cover (the one chosen ringed in blue, its Play on it), its name, its subgenre and how many presets it
// has (while one of them plays: which)
const Item = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 0;
  border: none;
  background: none;
  color: ${colors.white};
  text-align: left;
  cursor: pointer;

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
    outline-offset: 3px;
  }
`;

const Art = styled.span`
  position: relative;
  display: block;
  aspect-ratio: 1;
  border-radius: 3px;
  box-shadow: 0 4px 12px rgb(0 0 0 / 35%);
  transition: box-shadow 120ms;

  [aria-pressed='true'] > & {
    box-shadow:
      0 0 0 2px ${colors.secondAccent},
      0 6px 18px rgb(0 0 0 / 45%);
  }

  & > :first-child {
    width: 100%;
    height: 100%;
  }
`;

// the Play of the pack chosen, on its cover (a hover shows it on the others)
const Badge = styled.span`
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: ${colors.accent};
  color: ${colors.primaryDark};
  box-shadow: 0 2px 10px rgb(0 0 0 / 45%);
  opacity: 0;
  transition: opacity 120ms;

  svg {
    width: 14px;
    height: 14px;
  }

  [aria-pressed='true'] &,
  button:hover > span > & {
    opacity: 1;
  }
`;

const Name = styled.span`
  ${textBold12};
  display: -webkit-box;
  overflow: hidden;
  line-height: 16px;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;

  [aria-pressed='true'] > & {
    color: ${colors.secondAccent};
  }
`;

const Meta = styled.span`
  ${text10};
  margin-top: -4px;
  font-size: 11px;
  color: ${colors.primaryDarkHighContrast};

  &.playing {
    color: ${colors.accent};
  }
`;

const Note = styled.div`
  ${text12};
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 6px;
  padding: 80px 20px;
  color: ${colors.primaryDarkHighContrast};
`;

// a pack of a phone: its cover and name open its card, its Play on the cover plays it (Stop while it plays)
const Cell = styled.div`
  min-width: 0;
  display: grid;

  & > * {
    grid-area: 1 / 1;
  }
`;

// (on the cover: its top as far down as the cover is wide, less its size and margin)
const PlayBadge = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  z-index: 1;
  align-self: start;
  justify-self: end;
  width: 40px;
  height: 40px;
  margin: calc(100% - 46px) 6px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgb(14 21 28 / 78%);
  color: ${colors.white};
  box-shadow: 0 2px 10px rgb(0 0 0 / 45%);
  -webkit-tap-highlight-color: transparent;

  svg {
    width: 15px;
    height: 15px;
  }

  &.chosen {
    background: ${colors.accent};
    color: ${colors.primaryDark};
  }
`;

const PackItem = ({
  pack,
  packs,
  phone,
}: {
  pack: PackListItem;
  packs: PackBrowserState;
  phone: boolean;
}) => {
  const chosen = pack.slug === packs.slug;
  const playing = chosen && packs.heard;
  const item = (
    <Item
      aria-pressed={chosen}
      aria-label={`${pack.name}, ${contentsOf(pack, pack.count)}`}
      data-pack={pack.slug}
      onClick={() => (phone ? packs.openPack(pack) : packs.pickPack(pack))}
    >
      <Art>
        <PackCover pack={pack} />
        {!phone && <Badge aria-hidden>{playing ? <StopIcon /> : <PlayIcon />}</Badge>}
      </Art>
      <Name>{pack.name}</Name>
      <Meta className={playing ? 'playing' : undefined}>
        {playing
          ? `Playing ${packs.heardIndex + 1} of ${pack.count}`
          : `${subgenreLabel(pack.genre, pack.subgenre)} · ${contentsOf(pack, pack.count)}`}
      </Meta>
    </Item>
  );
  if (!phone) return item;
  return (
    <Cell>
      {item}
      <PlayBadge
        className={chosen ? 'chosen' : undefined}
        aria-label={playing ? `Stop ${pack.name}` : `Play ${pack.name}`}
        aria-pressed={playing}
        onClick={() => packs.pickPack(pack)}
      >
        {playing ? <StopIcon /> : <PlayIcon />}
      </PlayBadge>
    </Cell>
  );
};

// the covers of the packs shown, in their groups (every genre: one a genre); the spinner while the list loads, Retry
// where it failed, what to do where none is found. A cover of a computer chooses its pack and plays it, of a phone
// opens its card (its Play on it plays it)
export const PackGrid = ({ packs, phone = false }: { packs: PackBrowserState; phone?: boolean }) => (
  <Root className={cls({ phone })}>
    {packs.groups.map(({ label, packs: shown }) => (
      <section key={label} aria-label={label}>
        <GroupTitle>
          <h3>{label}</h3>
          {packCount(shown.length)}
        </GroupTitle>
        <Grid>
          {shown.map((pack) => (
            <PackItem key={pack.slug} pack={pack} packs={packs} phone={phone} />
          ))}
        </Grid>
      </section>
    ))}
    {packs.loading && (
      <Note>
        <LoadingOutlined aria-label='Loading' />
      </Note>
    )}
    {!packs.loading && packs.retry && (
      <Note role='alert'>
        Couldn't load the packs
        <RetryKey onClick={packs.retry}>Retry</RetryKey>
      </Note>
    )}
    {!packs.loading && !packs.retry && packs.groups.length === 0 && (
      <Note>
        {packs.filtered ? 'No packs with these filters' : 'No packs found'}
        {packs.filtered && <TextKey onClick={packs.clearFilters}>Clear filters</TextKey>}
      </Note>
    )}
  </Root>
);
