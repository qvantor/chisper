import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { AiOutlineFire } from 'react-icons/ai';
import { text10, text12, textBold12, theme } from '@chisper/ui-kit';
import { screenItemStyle, screenLitStyle, screenScrollStyle, SCREEN_LINE } from '../../common/components';
import { PresetBrowserState } from '../hooks/use-preset-browser';
import {
  ClipKey,
  FavoriteStar,
  ListEnd,
  programOf,
  RowProps,
  rowProps,
  tagsOf,
  typeOf,
  useListScroll,
} from './browser-parts';
import { FeatureMark, MARKED } from './feature-icons';

const { colors } = theme;

// the columns of the table: its number, the Play of its clip, its name, its type, its character, what it does, its
// listeners, its star; a narrow window drops the character, then the type: room for the name
const Table = styled.div`
  --columns: 30px 24px minmax(0, 1fr) 140px 140px 72px 52px 26px;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  container-type: inline-size;

  @container (max-width: 720px) {
    .character {
      display: none;
    }
  }

  @container (max-width: 560px) {
    .type {
      display: none;
    }
  }
`;

const columns = `
  display: grid;
  grid-template-columns: var(--columns);
  align-items: center;
  column-gap: 6px;

  @container (max-width: 720px) {
    grid-template-columns: 30px 24px minmax(0, 1fr) 140px 72px 52px 26px;
  }

  @container (max-width: 560px) {
    grid-template-columns: 30px 24px minmax(0, 1fr) 72px 52px 26px;
  }
`;

const Head = styled.div`
  ${text10};
  ${columns};
  flex: none;
  height: 26px;
  padding: 0 11px 0 11px;
  border-bottom: ${SCREEN_LINE};
  color: ${colors.primaryDarkHighContrast};
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 1.2px;
  text-transform: uppercase;

  & > span {
    display: flex;
    min-width: 0;
  }
`;

const Rows = styled.div`
  ${screenScrollStyle};
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 3px;
`;

// a row of a preset (a click opens it): its number in the list, the Play of its clip before its name; the selected
// one lit in blue, as a lit key of the synth
const Row = styled.div`
  ${screenItemStyle};
  ${columns};
  flex: none;
  height: 28px;
  padding-block: 0;
  cursor: pointer;

  &[aria-current='true'],
  &[aria-current='true']:hover {
    ${screenLitStyle};
  }

  & > * {
    min-width: 0;
  }
`;

const Program = styled.span`
  ${text10};
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.5px;
  color: ${hexToRgba(colors.primaryDarkHighContrast, 0.7)};

  [aria-current='true'] > & {
    color: ${colors.secondAccent};
  }
`;

// the Play of its clip: as small as the icons of what it does, white while its row is hovered
const Play = styled.span`
  display: flex;

  svg {
    width: 13px;
    height: 13px;
  }

  [data-preset]:hover > & button:not([aria-pressed='true']):not(:disabled) {
    color: ${colors.white};
  }
`;

// its name, a badge of a preset of the synth after it
const Title = styled.span`
  display: flex;
  align-items: center;
  gap: 6px;
`;

const Name = styled.span`
  ${textBold12};
  min-width: 0;
  line-height: 22px;
  color: ${colors.white};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  [aria-current='true'] & {
    color: ${colors.secondAccent};
  }
`;

export const Badge = styled.span`
  ${text10};
  flex: none;
  padding: 0 4px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 2px;
  color: ${colors.primaryDarkHighContrast};
  font-weight: 600;
  font-size: 9px;
  line-height: 13px;
  letter-spacing: 1px;
  text-transform: uppercase;
`;

// its type and its character, cut short where they don't fit
const Text = styled.span`
  ${text12};
  color: ${hexToRgba(colors.white, 0.8)};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.character {
    color: ${colors.primaryDarkHighContrast};
  }
`;

// a column each: the icons of the rows one under the other
const Marks = styled.span`
  display: grid;
  grid-template-columns: repeat(${MARKED.length}, 14px);
  align-items: center;
  justify-items: center;
  column-gap: 4px;

  & > span {
    display: flex;
  }
`;

// its listeners, the counts of the rows one under the other
const Popularity = styled.span`
  ${text12};
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
  font-variant-numeric: tabular-nums;
  color: ${colors.primaryDarkHighContrast};
`;

const ListenersIcon = styled(AiOutlineFire)`
  margin-left: auto;
`;

// a row of the table
const PresetRow = React.memo((props: RowProps) => {
  const { item, index, selected, actions } = props;
  return (
    <Row
      role='row'
      data-preset={item.id}
      aria-current={selected || undefined}
      onClick={() => actions.select(item)}
    >
      <Program aria-hidden>{programOf(index)}</Program>
      <Play>
        <ClipKey {...props} />
      </Play>
      <Title role='cell'>
        <Name>{item.name}</Name>
        {item.factory && <Badge>Factory</Badge>}
      </Title>
      <Text role='cell' className='type'>
        {typeOf(item)}
      </Text>
      <Text role='cell' className='character'>
        {tagsOf(item)}
      </Text>
      <Marks role='cell'>
        {MARKED.map((feature) => (
          <span key={feature}>{item.features.includes(feature) && <FeatureMark feature={feature} />}</span>
        ))}
      </Marks>
      <Popularity role='cell'>{item.uniqueUsers > 0 && item.uniqueUsers}</Popularity>
      <FavoriteStar {...props} />
    </Row>
  );
});

// the presets of the list in a table: the Play of a clip, their names (a badge of those of the synth), what they are,
// what they do, their listeners, a star
export const PresetList = ({ browser }: { browser: PresetBrowserState }) => {
  const { items } = browser;
  const { root, sentinel } = useListScroll(browser);
  return (
    <Table role='table' aria-label='Presets'>
      <Head role='row'>
        <span role='columnheader'>#</span>
        <span role='columnheader' aria-label='Clip' />
        <span role='columnheader'>Name</span>
        <span role='columnheader' className='type'>
          Type
        </span>
        <span role='columnheader' className='character'>
          Character
        </span>
        <span role='columnheader'>Features</span>
        <span role='columnheader' aria-label='Listeners'>
          <ListenersIcon />
        </span>
        <span role='columnheader' aria-label='Favorite' />
      </Head>
      <Rows ref={root} data-testid='preset-list' role='rowgroup'>
        {items.map((item, index) => (
          <PresetRow key={item.id} {...rowProps(browser, item, index)} />
        ))}
        <ListEnd browser={browser} sentinel={sentinel} />
      </Rows>
    </Table>
  );
};
