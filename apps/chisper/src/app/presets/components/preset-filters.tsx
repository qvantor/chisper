import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { Tooltip } from 'antd';
import { keepFocus, text10, text12, theme } from '@chisper/ui-kit';
import {
  categoryOf,
  FEATURE_LOOKS,
  PRESET_CATEGORIES,
  PRESET_FEATURES,
  PRESET_ORIGINS,
  PRESET_TAGS,
  PresetCategory,
  PresetCounts,
  PresetFeature,
  PresetFilter,
  PresetOrigin,
  PresetTag,
  TAG_SLUGS,
} from '@chisper/preset-schema';
import {
  SCREEN_LINE,
  screenLitStyle,
  ScreenRow,
  ScreenRowName,
  ScreenRowNote,
  screenScrollStyle,
} from '../../common/components';
import { FEATURE_ICONS } from './feature-icons';
import { NARROW } from './preset-keys';

const { colors } = theme;

// a value of a list on the screen (a tag, the category of a preset saved): an outlined key, square as the keys of the
// synth, lit in its blue while chosen
const Chip = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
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
  transition:
    color 120ms,
    border-color 120ms,
    background 120ms;

  svg {
    width: 12px;
    height: 12px;
  }

  &:hover:not(:disabled) {
    color: ${colors.white};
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

// the rows of the filters over the list: on a short screen they scroll by themselves, the list keeps its rows
const Rows = styled.div`
  ${screenScrollStyle};
  flex: 0 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-bottom: ${SCREEN_LINE};
`;

// a list with `value` in it once (or out of it), in the order of `all`: the same choices are one query
export const toggled = <T,>(all: readonly T[], list: readonly T[], value: T) =>
  all.filter((item) => (item === value) !== list.includes(item));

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

// the filter of the lists as the browser has it (the search apart)
export interface FilterChoice extends Omit<PresetFilter, 'q'> {
  tags: PresetTag[];
  features: PresetFeature[];
}

// a choice of the filter and its use (none: a choice taken off)
export type FilterChange = (patch: Partial<FilterChoice>, used?: 'category' | 'tag' | 'filter') => void;

// the categories on the left of the list, as the folders of the browser of the wavetables: a column scrolled by itself
// (on a phone a row over the list, scrolled sideways)
const Column = styled.div`
  ${screenScrollStyle};
  flex: none;
  width: 156px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 3px;
  border-right: ${SCREEN_LINE};

  ${NARROW} {
    width: auto;
    flex-direction: row;
    align-items: center;
    overflow: auto hidden;
    scrollbar-width: none;
    border-right: none;
    border-bottom: ${SCREEN_LINE};
  }
`;

// a category, All or a subcategory (indented under its category): its name, how many presets it has; lit in blue
// where it is the choice (its line on its left, under it on a phone), a category whose subcategory is chosen its name
// alone, as a folder on the way to the file chosen
const Row = styled(ScreenRow)`
  font: inherit;

  &.sub {
    padding-left: 20px;
  }

  &.lit,
  &.lit:hover {
    ${screenLitStyle};
  }

  ${NARROW} {
    width: auto;

    &.sub {
      padding-left: 8px;
    }

    &.lit,
    &.lit:hover {
      box-shadow: inset 0 -2px 0 ${colors.secondAccent};
    }
  }
`;

const Name = styled(ScreenRowName)`
  transition: color 120ms;

  .sub > & {
    ${text12};
    line-height: 22px;
    font-weight: 400;
    color: ${hexToRgba(colors.white, 0.85)};
  }

  [aria-pressed='true'] > & {
    color: ${colors.secondAccent};
  }
`;

// the hairline between All and the categories, on the line of the one under the strip over the list (upright on a
// phone)
const Divider = styled.div`
  flex: none;
  margin: 4px 5px 2px;
  border-top: ${SCREEN_LINE};

  ${NARROW} {
    align-self: stretch;
    margin: 5px 2px;
    border-top: none;
    border-left: ${SCREEN_LINE};
  }
`;

// the subcategories of the category chosen, under it (after it on a phone, on a shade of their own)
const Subcategories = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 1px;

  ${NARROW} {
    flex-direction: row;
    border-radius: 2px;
    background: ${hexToRgba(colors.white, 0.04)};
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
  onClick: () => void;
}

// a row of the column, its name and its count (a space between them: its name "Pad 5")
const Entry = ({ label, count, pressed, lit = pressed, sub = false, onClick }: EntryProps) => (
  <Row aria-pressed={pressed} className={cls({ lit, sub })} onClick={onClick}>
    <Name>{label}</Name>
    {count !== undefined && (
      <>
        {' '}
        <ScreenRowNote>{count}</ScreenRowNote>
      </>
    )}
  </Row>
);

interface CategoryBarProps {
  // null: not known yet (every category shown, no counts)
  counts: PresetCounts | null;
  filter: FilterChoice;
  onChange: FilterChange;
}

// All, the categories with their presets (none: hidden), the subcategories of the one chosen under it. A category is
// the whole of it: the one chosen again takes its subcategory off (All takes the category off), a subcategory chosen
// again too
export const CategoryBar = ({ counts, filter: { category, subcategory }, onChange }: CategoryBarProps) => {
  const onCategory = (slug: PresetCategory | undefined) => {
    if (slug === category && subcategory === undefined) return;
    onChange({ category: slug, subcategory: undefined }, slug && slug !== category ? 'category' : undefined);
  };
  const onSubcategory = (slug: string) =>
    slug === subcategory ? onChange({ subcategory: undefined }) : onChange({ subcategory: slug }, 'category');
  const shown = PRESET_CATEGORIES.filter(
    ({ slug }) => counts === null || (counts.categories[slug]?.count ?? 0) > 0 || slug === category
  );
  const chosen = category ? categoryOf(category) : undefined;
  const subCounts = (category && counts?.categories[category]?.subcategories) || {};
  const subcategories =
    chosen?.subcategories.filter(
      ({ slug }) => counts === null || (subCounts[slug] ?? 0) > 0 || slug === subcategory
    ) ?? [];
  return (
    <Column role='group' aria-label='Categories'>
      <Entry
        label='All'
        count={counts?.total}
        pressed={category === undefined}
        onClick={() => onCategory(undefined)}
      />
      <Divider aria-hidden />
      {shown.map(({ slug, label }) => (
        <React.Fragment key={slug}>
          <Entry
            label={label}
            count={counts ? (counts.categories[slug]?.count ?? 0) : undefined}
            pressed={category === slug}
            lit={category === slug && subcategory === undefined}
            onClick={() => onCategory(slug)}
          />
          {slug === category && subcategories.length > 0 && (
            <Subcategories role='group' aria-label='Subcategories'>
              {subcategories.map((sub) => (
                <Entry
                  key={sub.slug}
                  label={sub.label}
                  count={counts ? (subCounts[sub.slug] ?? 0) : undefined}
                  pressed={subcategory === sub.slug}
                  sub
                  onClick={() => onSubcategory(sub.slug)}
                />
              ))}
            </Subcategories>
          )}
        </React.Fragment>
      ))}
    </Column>
  );
};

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

const ORIGIN_LOOKS: Record<PresetOrigin, { label: string; hint: string }> = {
  factory: { label: 'Factory', hint: 'The presets of Chisper' },
  community: { label: 'Community', hint: 'The presets of its users' },
};

// the filters of the lists under the search: the tags, what the presets do, whose they are
export const FilterPanel = ({ filter, onChange }: { filter: FilterChoice; onChange: FilterChange }) => {
  const onTag = (tag: PresetTag) =>
    onChange({ tags: toggled(TAG_SLUGS, filter.tags, tag) }, filter.tags.includes(tag) ? undefined : 'tag');
  const onFeature = (feature: PresetFeature) =>
    onChange(
      { features: toggled(PRESET_FEATURES, filter.features, feature) },
      filter.features.includes(feature) ? undefined : 'filter'
    );
  const onOrigin = (origin: PresetOrigin | undefined) => onChange({ origin }, origin && 'filter');
  return (
    <Rows>
      <ChipRow role='group' aria-label='Tags'>
        <RowLabel>Tags</RowLabel>
        <TagChips tags={filter.tags} onToggle={onTag} />
      </ChipRow>
      <ChipRow role='group' aria-label='Features'>
        <RowLabel>Does</RowLabel>
        {PRESET_FEATURES.map((feature) => {
          const { label, hint } = FEATURE_LOOKS[feature];
          const FeatureIcon = FEATURE_ICONS[feature];
          return (
            <Tooltip key={feature} title={hint}>
              <Chip aria-pressed={filter.features.includes(feature)} onClick={() => onFeature(feature)}>
                <FeatureIcon />
                {label}
              </Chip>
            </Tooltip>
          );
        })}
      </ChipRow>
      <ChipRow role='group' aria-label='Origin'>
        <RowLabel>By</RowLabel>
        <Chip aria-pressed={filter.origin === undefined} onClick={() => onOrigin(undefined)}>
          Anyone
        </Chip>
        {PRESET_ORIGINS.map((origin) => (
          <Tooltip key={origin} title={ORIGIN_LOOKS[origin].hint}>
            <Chip aria-pressed={filter.origin === origin} onClick={() => onOrigin(origin)}>
              {ORIGIN_LOOKS[origin].label}
            </Chip>
          </Tooltip>
        ))}
      </ChipRow>
    </Rows>
  );
};
