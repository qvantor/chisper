import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { AiOutlineClose } from 'react-icons/ai';
import { MdTune } from 'react-icons/md';
import { keepFocus, textBold12, theme } from '@chisper/ui-kit';
import { PrimitiveBS } from '@chisper/rxjs-react';
import { SCREEN_LINE, screenStyle } from '../../common/components';
import { SearchField } from './browser-parts';
import { Chip, TextKey } from './preset-filters';

const { colors } = theme;

// the parts of the browser of a phone, its presets and its packs: the dark screen (in landscape a list and a card
// beside it), a column of it, the search and the key of the filters, a row of chips
export const Screen = styled.div`
  ${screenStyle};
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;

  &.landscape {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 300px);

    & > * + * {
      border-left: ${SCREEN_LINE};
    }
  }
`;

export const Column = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

const SearchRow = styled.div`
  flex: none;
  display: flex;
  align-items: stretch;
  height: 46px;
  border-bottom: ${SCREEN_LINE};

  .ant-input-affix-wrapper {
    align-self: center;
    font-size: 15px;
  }

  .ant-input-prefix {
    color: ${colors.primaryDarkHighContrast};
    font-size: 16px;
  }
`;

const FiltersKey = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border: none;
  border-left: ${SCREEN_LINE};
  background: none;
  color: ${colors.primaryDarkHighContrast};
  letter-spacing: 1px;
  -webkit-tap-highlight-color: transparent;

  svg {
    font-size: 16px;
  }

  &[aria-pressed='true'] {
    color: ${colors.white};
  }
`;

const Count = styled.span`
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: ${colors.secondAccent};
  color: ${colors.white};
  font-size: 11px;
  line-height: 18px;
  text-align: center;
`;

// the search and the key of the filters (how many are on in its badge), which opens their sheet
export const SearchBar = ({
  $search,
  placeholder,
  choices,
  sheetOpen,
  onFilters,
}: {
  $search: PrimitiveBS<string>;
  placeholder: string;
  choices: number;
  sheetOpen: boolean;
  onFilters: () => void;
}) => (
  <SearchRow>
    <SearchField $search={$search} placeholder={placeholder} />
    <FiltersKey aria-label='Filters' aria-expanded={sheetOpen} aria-pressed={choices > 0} onClick={onFilters}>
      <MdTune />
      FILTERS
      {choices > 0 && <Count>{choices}</Count>}
    </FiltersKey>
  </SearchRow>
);

// a row of chips scrolled sideways
export const ChipLine = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 46px;
  padding: 0 10px;
  overflow: auto hidden;
  scrollbar-width: none;
  border-bottom: ${SCREEN_LINE};

  &::-webkit-scrollbar {
    display: none;
  }

  & > button {
    height: 32px;
    padding: 0 12px;
    font-size: 13px;
  }

  & > button > small {
    font-size: 11px;
    font-weight: 400;
    opacity: 0.75;
  }

  &.subs {
    height: 40px;
    background: #0e151c;
  }

  &.subs > button {
    height: 28px;
    font-size: 12px;
  }

  &.active {
    height: 38px;
  }

  &.active > button:not(${TextKey}) {
    height: 26px;
    padding: 0 8px;
    border-color: transparent;
    background: ${hexToRgba(colors.secondAccent, 0.22)};
    color: ${colors.white};
    font-size: 12px;
  }

  &.active > ${TextKey} {
    font-size: 12px;
  }
`;

// the name of a chip and how many it has (none: its name alone)
export const chipLabel = (name: string, count?: number) => (
  <>
    {name}
    {count !== undefined && (
      <>
        {' '}
        <small>{count}</small>
      </>
    )}
  </>
);

// the filters on, each a chip with its × (taken off), Clear all
export const ActiveChips = ({
  chips,
  onClear,
}: {
  chips: { key: string; label: string; onRemove: () => void }[];
  onClear: () => void;
}) => (
  <ChipLine className='active' role='group' aria-label='Active filters'>
    {chips.map(({ key, label, onRemove }) => (
      <Chip key={key} aria-label={`Remove ${label}`} onClick={onRemove}>
        {label}
        <AiOutlineClose />
      </Chip>
    ))}
    <TextKey onClick={onClear}>Clear all</TextKey>
  </ChipLine>
);
