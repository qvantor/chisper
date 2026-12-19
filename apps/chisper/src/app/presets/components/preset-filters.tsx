import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { Tooltip } from 'antd';
import { keepFocus, text10, theme } from '@chisper/ui-kit';
import {
  categoryOf,
  FEATURE_LOOKS,
  PRESET_CATEGORIES,
  PRESET_ORIGINS,
  PRESET_TAGS,
  PresetCategory,
  PresetCounts,
  PresetFeature,
  PresetOrigin,
  PresetTag,
} from '@chisper/preset-schema';
import { screenLitStyle, ScreenRow, ScreenRowName, ScreenRowNote } from '../../common/components';
import { FilterChange, FilterChoice, filterKeys } from '../hooks/use-preset-browser';
import { FEATURE_ICONS } from './feature-icons';

const { colors } = theme;

// a value of a list on the screen (a tag, the category of a preset saved): an outlined key, square as the keys of the
// synth, lit in its blue while chosen
export const Chip = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text10};
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: ${theme.borderRadius.s};
  background: transparent;
  color: ${colors.primaryDarkHighContrast};
  font-weight: 600;
  letter-spacing: 0.5px;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    color 120ms,
    border-color 120ms,
    background 120ms;

  svg {
    width: 12px;
    height: 12px;
  }

  @media (hover: hover) {
    &:hover:not(:disabled) {
      color: ${colors.white};
    }
  }

  &[aria-pressed='true'] {
    border-color: ${colors.secondAccent};
    background: ${hexToRgba(colors.secondAccent, 0.16)};
    color: ${colors.secondAccent};
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
  }
`;

// chips in a row of the screen, on lines under it where they don't fit
export const ChipRow = styled.div`
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 5px 6px;

  & + & {
    padding-top: 0;
  }
`;

export const RowLabel = styled.span`
  ${text10};
  flex: none;
  align-self: center;
  width: 64px;
  color: ${hexToRgba(colors.primaryDarkHighContrast, 0.8)};
  font-weight: 600;
  letter-spacing: 1px;
  text-transform: uppercase;
`;

// the title of a group of the screen (CATEGORIES, CHARACTER), a key on its right (Clear all)
export const GroupHead = styled.div`
  ${text10};
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 18px;
  padding: 0 4px;
  color: ${colors.primaryDarkHighContrast};
  font-weight: 700;
  letter-spacing: 1.5px;
  text-transform: uppercase;
`;

// a key of text on the screen (Clear all): white, in the blue of the screen while it has nothing to do
export const TextKey = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text10};
  flex: none;
  padding: 2px 0;
  border: none;
  background: none;
  color: ${colors.white};
  font-weight: 600;
  letter-spacing: 0.3px;
  text-transform: none;
  cursor: pointer;

  &:hover:not(:disabled) {
    color: ${colors.secondAccent};
  }

  &:disabled {
    color: ${hexToRgba(colors.primaryDarkHighContrast, 0.6)};
    cursor: default;
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
  }
`;

// chips of a list of which one at most is chosen (a click again takes it off)
export const SlugChips = <S extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { slug: S; label: string }[];
  value: S | undefined;
  onChange: (slug: S | undefined) => void;
}) => (
  <>
    {options.map(({ slug, label }) => (
      <Chip
        key={slug}
        aria-pressed={value === slug}
        onClick={() => onChange(value === slug ? undefined : slug)}
      >
        {label}
      </Chip>
    ))}
  </>
);

// the tags of a list, each with what it means: chosen ones lit; `max` chosen, the others off
export const TagChips = ({
  tags,
  onToggle,
  max,
}: {
  tags: readonly PresetTag[];
  onToggle: (tag: PresetTag) => void;
  max?: number;
}) => (
  <>
    {PRESET_TAGS.map(({ slug, label, hint }) => {
      const on = tags.includes(slug);
      return (
        <Tooltip key={slug} title={hint}>
          <Chip
            aria-pressed={on}
            disabled={!on && max !== undefined && tags.length >= max}
            onClick={() => onToggle(slug)}
          >
            {label}
          </Chip>
        </Tooltip>
      );
    })}
  </>
);

// what a preset does as the filters and the card list it: its clip, how it plays, then AI
export const FILTER_FEATURES: readonly PresetFeature[] = ['clip', 'tempo-sync', 'mono', 'glide', 'ai'];

// the origins of the presets: any, those of the synth, those of its users
export const ORIGIN_LOOKS: Record<PresetOrigin, { label: string; hint: string }> = {
  factory: { label: 'Factory', hint: 'The presets of Chisper' },
  community: { label: 'Community', hint: 'The presets of its users' },
};
export const ORIGIN_CHOICES: { value: PresetOrigin | undefined; label: string; hint?: string }[] = [
  { value: undefined, label: 'Any' },
  ...PRESET_ORIGINS.map((origin) => ({ value: origin, ...ORIGIN_LOOKS[origin] })),
];

interface FilterProps {
  filter: FilterChoice;
  onChange: FilterChange;
}

// a group of chips of the filters
export const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 4px;
`;

// the tags of the filter: the character of a sound
export const CharacterChips = ({ filter, onChange }: FilterProps) => (
  <Chips role='group' aria-label='Character'>
    <TagChips tags={filter.tags} onToggle={filterKeys(filter, onChange).tag} />
  </Chips>
);

// what the presets of the filter do, each with what it means
export const FeatureChips = ({ filter, onChange }: FilterProps) => {
  const { feature: onFeature } = filterKeys(filter, onChange);
  return (
    <Chips role='group' aria-label='Features'>
      {FILTER_FEATURES.map((feature) => {
        const { label, hint, filterHint } = FEATURE_LOOKS[feature];
        const FeatureIcon = FEATURE_ICONS[feature];
        return (
          <Tooltip key={feature} title={hint ?? filterHint}>
            <Chip aria-pressed={filter.features.includes(feature)} onClick={() => onFeature(feature)}>
              <FeatureIcon />
              {label}
            </Chip>
          </Tooltip>
        );
      })}
    </Chips>
  );
};

// whose the presets of the filter are: anyone's, the synth's, its users'
export const OriginChips = ({ filter, onChange }: FilterProps) => {
  const { origin: onOrigin } = filterKeys(filter, onChange);
  return (
    <Chips role='group' aria-label='Origin'>
      {ORIGIN_CHOICES.map(({ value, label, hint }) => (
        <Tooltip key={label} title={hint}>
          <Chip aria-pressed={filter.origin === value} onClick={() => onOrigin(value)}>
            {label}
          </Chip>
        </Tooltip>
      ))}
    </Chips>
  );
};

// the categories as the browser shows them: All, those with presets (none: hidden, but the one chosen), the
// subcategories of the one chosen with presets; how many each has (undefined: not known yet). A category is the whole of
// it: the one chosen again takes its subcategory off (All takes the category off), a subcategory chosen again too
export const useCategories = (counts: PresetCounts | null, filter: FilterChoice, onChange: FilterChange) => {
  const { category, subcategory } = filter;
  const shown = PRESET_CATEGORIES.filter(
    ({ slug }) => counts === null || (counts.categories[slug]?.count ?? 0) > 0 || slug === category
  ).map(({ slug, label }) => ({
    slug,
    label,
    count: counts ? (counts.categories[slug]?.count ?? 0) : undefined,
  }));
  const chosen = category ? categoryOf(category) : undefined;
  const subCounts = (category && counts?.categories[category]?.subcategories) || {};
  const subcategories = (
    chosen?.subcategories.filter(
      ({ slug }) => counts === null || (subCounts[slug] ?? 0) > 0 || slug === subcategory
    ) ?? []
  ).map(({ slug, label }) => ({ slug, label, count: counts ? (subCounts[slug] ?? 0) : undefined }));
  return {
    total: counts?.total,
    shown,
    chosen,
    subcategories,
    onCategory: (slug: PresetCategory | undefined) => {
      if (slug === category && subcategory === undefined) return;
      onChange(
        { category: slug, subcategory: undefined },
        slug && slug !== category ? 'category' : undefined
      );
    },
    onSubcategory: (slug: string) =>
      slug === subcategory
        ? onChange({ subcategory: undefined })
        : onChange({ subcategory: slug }, 'category'),
  };
};

// a category, All or a subcategory (indented under its category): its name, how many presets it has; lit in blue
// where it is the choice (its line on its left), a category whose subcategory is chosen its name alone, as a folder on
// the way to the file chosen
const Row = styled(ScreenRow)`
  min-height: 27px;
  font: inherit;

  &.sub {
    min-height: 24px;
    padding-left: 22px;
  }

  &.lit,
  &.lit:hover {
    ${screenLitStyle};
  }

  & > svg {
    flex: none;
    font-size: 13px;
    color: ${colors.primaryDarkHighContrast};
  }

  &[aria-pressed='true'] > svg {
    color: ${colors.secondAccent};
  }
`;

const Name = styled(ScreenRowName)`
  transition: color 120ms;

  .sub > & {
    font-weight: 400;
    color: ${hexToRgba(colors.white, 0.85)};
  }

  [aria-pressed='true'] > & {
    color: ${colors.secondAccent};
  }
`;

interface EntryProps {
  label: string;
  // how many presets it has (none: not known yet)
  count?: number;
  // its filter is on: a category whose subcategory is chosen too
  pressed: boolean;
  // it is the choice (none: its filter is on)
  lit?: boolean;
  sub?: boolean;
  // before its name (a lock of Private)
  icon?: React.ReactNode;
  onClick: () => void;
}

// a row of the column, its name and its count (a space between them: its name "Pad 5")
export const Entry = ({ label, count, pressed, lit = pressed, sub = false, icon, onClick }: EntryProps) => (
  <Row aria-pressed={pressed} className={cls({ lit, sub })} onClick={onClick}>
    {icon}
    <Name>{label}</Name>
    {count !== undefined && (
      <>
        {' '}
        <ScreenRowNote>{count}</ScreenRowNote>
      </>
    )}
  </Row>
);

export const Column = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 1px;
`;

interface CategoryProps {
  // null: not known yet (every category shown, no counts)
  counts: PresetCounts | null;
  filter: FilterChoice;
  onChange: FilterChange;
}

// the categories in the column left of the list, as the folders of the browser of the wavetables: All, the categories,
// the subcategories of the one chosen under it
export const CategoryColumn = ({ counts, filter, onChange }: CategoryProps) => {
  const { total, shown, subcategories, onCategory, onSubcategory } = useCategories(counts, filter, onChange);
  const { category, subcategory } = filter;
  return (
    <Column role='group' aria-label='Categories'>
      <Entry
        label='All'
        count={total}
        pressed={category === undefined}
        onClick={() => onCategory(undefined)}
      />
      {shown.map(({ slug, label, count }) => (
        <React.Fragment key={slug}>
          <Entry
            label={label}
            count={count}
            pressed={category === slug}
            lit={category === slug && subcategory === undefined}
            onClick={() => onCategory(slug)}
          />
          {slug === category && subcategories.length > 0 && (
            <Column role='group' aria-label='Subcategories'>
              {subcategories.map((sub) => (
                <Entry
                  key={sub.slug}
                  label={sub.label}
                  count={sub.count}
                  pressed={subcategory === sub.slug}
                  sub
                  onClick={() => onSubcategory(sub.slug)}
                />
              ))}
            </Column>
          )}
        </React.Fragment>
      ))}
    </Column>
  );
};
