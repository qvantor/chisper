import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import { PACK_ROLES, packRowName } from '@chisper/preset-schema';
import { packCount, PACK_SEARCH_HINT, PACK_TEMPOS } from '../../hooks/pack-list';
import { PackBrowserState } from '../../hooks/use-pack-browser';
import { PresetBrowserState } from '../../hooks/use-preset-browser';
import { BottomSheet, SortSegments } from '../filter-sheet';
import { PlayerStrip } from '../mini-player';
import { ActiveChips, chipLabel, ChipLine, Column, Screen, SearchBar } from '../phone-parts';
import { Chip, GroupHead } from '../preset-filters';
import { PackCard } from './pack-card';
import { PackCover } from './pack-cover';
import { RoleChips, TempoChips } from './pack-filters';
import { PackGrid } from './pack-grid';

// the genres with packs in a row (All first), the subgenres of the one chosen under it (All of it first)
const GenreChips = ({ packs }: { packs: PackBrowserState }) => {
  const { genre, subgenre } = packs.filter;
  const { chooseGenre } = packs;
  const chosen = packs.genres.find(({ slug }) => slug === genre);
  return (
    <>
      <ChipLine role='group' aria-label='Genres'>
        <Chip aria-pressed={genre === undefined} onClick={() => chooseGenre(undefined)}>
          {chipLabel('All', packs.count)}
        </Chip>
        {packs.genres.map(({ slug, label: name, count }) => (
          <Chip key={slug} aria-pressed={genre === slug} onClick={() => chooseGenre(slug)}>
            {chipLabel(name, count)}
          </Chip>
        ))}
      </ChipLine>
      {chosen && chosen.subgenres.length > 0 && (
        <ChipLine className='subs' role='group' aria-label='Subgenres'>
          <Chip aria-pressed={subgenre === undefined} onClick={() => chooseGenre(chosen.slug)}>
            All {chosen.label}
          </Chip>
          {chosen.subgenres.map(({ slug, label: name, count }) => (
            <Chip
              key={slug}
              aria-pressed={subgenre === slug}
              onClick={() => packs.changeFilter({ subgenre: slug })}
            >
              {chipLabel(name, count)}
            </Chip>
          ))}
        </ChipLine>
      )}
    </>
  );
};

// the tempos and roles chosen, each with its × (taken off), Clear all
const ActivePackFilters = ({ packs }: { packs: PackBrowserState }) => {
  const { tempos, roles } = packs.filter;
  if (!packs.filtered) return null;
  return (
    <ActiveChips
      chips={[
        ...PACK_TEMPOS.filter(({ value }) => tempos.includes(value)).map(({ value, label }) => ({
          key: value,
          label: `${label} BPM`,
          onRemove: () => packs.changeFilter({ tempos: tempos.filter((tempo) => tempo !== value) }),
        })),
        ...PACK_ROLES.filter(({ slug }) => roles.includes(slug)).map(({ slug, label }) => ({
          key: slug,
          label,
          onRemove: () => packs.changeFilter({ roles: roles.filter((role) => role !== slug) }),
        })),
      ]}
      onClear={packs.clearFilters}
    />
  );
};

const showLabel = (count: number) =>
  count === 0 ? 'NO PACKS MATCH' : `SHOW ${packCount(count).toUpperCase()}`;

// the sort and the filters of the packs in a sheet over them, how many packs they leave
const PackFilterSheet = ({ packs, onClose }: { packs: PackBrowserState; onClose: () => void }) => (
  <BottomSheet
    show={showLabel(packs.shown.length)}
    none={packs.shown.length === 0}
    clearable={packs.filtered}
    onClear={packs.clearFilters}
    onClose={onClose}
  >
    <SortSegments label='Sort packs' value={packs.sort} onChange={packs.setSort} />
    {packs.tempos.length > 0 && (
      <>
        <GroupHead>Tempo, BPM</GroupHead>
        <TempoChips packs={packs} />
      </>
    )}
    {packs.roles.length > 0 && (
      <>
        <GroupHead>Contains</GroupHead>
        <RoleChips packs={packs} />
      </>
    )}
  </BottomSheet>
);

const Thumb = styled(PackCover)`
  flex: none;
  width: 44px;
  height: 44px;
`;

// the player of the packs of a phone: the row of the pack chosen heard (else selected, else its first), its place in
// the pack, Play of the pack (Stop while one of it plays) and the way to its card
const PackPlayer = ({ browser }: { browser: PresetBrowserState }) => {
  const { packs } = browser;
  const { pack } = packs;
  if (!pack || pack.presets.length === 0) return null;
  const count = pack.presets.length;
  const at = Math.max(packs.heard ? packs.heardIndex : packs.index, 0);
  const preset = pack.presets[at];
  const blocked = packs.heard ? null : browser.auditionBlocked;
  return (
    <PlayerStrip
      length={preset.clip.clip.length}
      hearing={packs.heard}
      thumb={<Thumb pack={{ ...pack, count }} />}
      name={packRowName(preset)}
      meta={
        <>
          {packs.heard && 'Playing '}
          {at + 1} of {count} · {pack.name}
        </>
      }
      lit={packs.heard}
      stop={packs.heard}
      disabled={blocked !== null}
      onToggle={packs.togglePack}
      openLabel='Open the pack'
      onOpen={packs.openCard}
    />
  );
};

// the packs of a phone in place of its presets: the search and the key of the filters (a sheet over the covers), the
// genres in rows, the filters on, the covers; in portrait the player of the pack chosen under them and its card in
// place of them, in landscape the card beside them
export const PhonePacks = ({ browser, portrait }: { browser: PresetBrowserState; portrait: boolean }) => {
  const { packs } = browser;
  const [sheetOpen, setSheetOpen] = React.useState(false);
  return (
    <Screen className={cls({ landscape: !portrait })} role='region' aria-label='Packs'>
      {portrait && packs.cardOpen ? (
        <PackCard browser={browser} phone onBack={packs.closeCard} />
      ) : (
        <Column>
          <SearchBar
            $search={packs.$search}
            placeholder={PACK_SEARCH_HINT}
            choices={packs.choices}
            sheetOpen={sheetOpen}
            onFilters={() => setSheetOpen(true)}
          />
          <GenreChips packs={packs} />
          <ActivePackFilters packs={packs} />
          <PackGrid packs={packs} phone />
          {portrait && <PackPlayer browser={browser} />}
        </Column>
      )}
      {!portrait && <PackCard browser={browser} phone />}
      {sheetOpen && <PackFilterSheet packs={packs} onClose={() => setSheetOpen(false)} />}
    </Screen>
  );
};
