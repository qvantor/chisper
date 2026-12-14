import React from 'react';
import { PackBrowserState } from '../../hooks/use-pack-browser';
import { toggled } from '../../hooks/use-preset-browser';
import { Chip, Chips, Column, Entry, GroupHead, TextKey } from '../preset-filters';

// the genres in the column left of the packs, as the categories of the presets: All packs, the genres with packs, the
// subgenres with packs of the one chosen under it; how many packs each has. The genre chosen again takes its
// subgenre off (All packs takes the genre off), a subgenre chosen again too
export const GenreColumn = ({ packs }: { packs: PackBrowserState }) => {
  const { genre, subgenre } = packs.filter;
  const { chooseGenre } = packs;
  return (
    <Column role='group' aria-label='Genres'>
      <Entry
        label='All packs'
        count={packs.count}
        pressed={genre === undefined}
        onClick={() => chooseGenre(undefined)}
      />
      {packs.genres.map(({ slug, label, count, subgenres }) => (
        <React.Fragment key={slug}>
          <Entry
            label={label}
            count={count}
            pressed={genre === slug}
            lit={genre === slug && subgenre === undefined}
            onClick={() => chooseGenre(slug)}
          />
          {slug === genre && subgenres.length > 0 && (
            <Column role='group' aria-label='Subgenres'>
              {subgenres.map((sub) => (
                <Entry
                  key={sub.slug}
                  label={sub.label}
                  count={sub.count}
                  pressed={subgenre === sub.slug}
                  sub
                  onClick={() =>
                    packs.changeFilter({ subgenre: subgenre === sub.slug ? undefined : sub.slug })
                  }
                />
              ))}
            </Column>
          )}
        </React.Fragment>
      ))}
    </Column>
  );
};

// chips of a group, any of them chosen (each a toggle)
const ToggleChips = <T extends string>({
  label,
  options,
  chosen,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  chosen: T[];
  onChange: (chosen: T[]) => void;
}) => (
  <Chips role='group' aria-label={label}>
    {options.map(({ value, label: name }) => (
      <Chip
        key={value}
        aria-pressed={chosen.includes(value)}
        onClick={() =>
          onChange(
            toggled(
              options.map((option) => option.value),
              chosen,
              value
            )
          )
        }
      >
        {name}
      </Chip>
    ))}
  </Chips>
);

// the tempos of the packs (any of those chosen), the roles of their presets (all of those chosen): only those some
// pack has (none yet: no group)
export const TempoChips = ({ packs }: { packs: PackBrowserState }) => (
  <ToggleChips
    label='Tempo'
    options={packs.tempos}
    chosen={packs.filter.tempos}
    onChange={(tempos) => packs.changeFilter({ tempos })}
  />
);

export const RoleChips = ({ packs }: { packs: PackBrowserState }) => (
  <ToggleChips
    label='Contains'
    options={packs.roles.map(({ slug, label }) => ({ value: slug, label }))}
    chosen={packs.filter.roles}
    onChange={(roles) => packs.changeFilter({ roles })}
  />
);

// the filters of the packs: Tempo and Contains, Clear all of them (none of them while no pack has a tempo or a role)
export const PackFilterGroups = ({ packs }: { packs: PackBrowserState }) => (
  <>
    {packs.tempos.length > 0 && (
      <>
        <GroupHead>
          Tempo
          <TextKey disabled={!packs.filtered} onClick={packs.clearFilters}>
            Clear all
          </TextKey>
        </GroupHead>
        <TempoChips packs={packs} />
      </>
    )}
    {packs.roles.length > 0 && (
      <>
        <GroupHead>
          Contains
          {packs.tempos.length === 0 && (
            <TextKey disabled={!packs.filtered} onClick={packs.clearFilters}>
              Clear all
            </TextKey>
          )}
        </GroupHead>
        <RoleChips packs={packs} />
      </>
    )}
  </>
);
