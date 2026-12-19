import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { AiOutlineGlobal, AiOutlineLock, AiOutlineUser } from 'react-icons/ai';
import { keepFocus, text10, text12, theme } from '@chisper/ui-kit';
import { useSignIn } from '../../account/hooks/use-signed-in';
import { Key, radioKeys, SCREEN_LINE } from '../../common/components';

const { colors } = theme;

// who sees a preset or a clip of an account: its owner alone (private) or everyone (public)
export type Visibility = 'private' | 'public';

export const visibilityOf = (isPrivate: boolean): Visibility => (isPrivate ? 'private' : 'public');

const Label = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
`;

export const VisibilityLabel = ({ visibility }: { visibility: Visibility }) =>
  visibility === 'private' ? (
    <Label>
      <AiOutlineLock aria-hidden />
      PRIVATE
    </Label>
  ) : (
    <Label>
      <AiOutlineGlobal aria-hidden />
      PUBLIC
    </Label>
  );

// the label over a block of a screen (WHO SEES IT, LINK): small capitals in the blue of the screen
export const BlockLabel = styled.span`
  ${text10};
  line-height: 14px;
  color: ${colors.primaryDarkHighContrast};
  font-weight: 700;
  letter-spacing: 1.2px;
  text-transform: uppercase;
`;

// the two choices side by side, as wide as their row
const TileRow = styled.div`
  display: flex;
  gap: 6px;
`;

// a choice with what it means under its title: outlined, lit in the blue of the synth while chosen
const Tile = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 11px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 120ms,
    background 120ms;

  &[aria-checked='true'] {
    border-color: ${colors.secondAccent};
    background: ${hexToRgba(colors.secondAccent, 0.14)};
  }

  &:disabled {
    cursor: default;
    opacity: 0.6;
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
    outline-offset: 1px;
  }
`;

const TileTitle = styled.span`
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: ${colors.white};

  [aria-checked='true'] > & {
    color: ${colors.secondAccent};
  }

  svg {
    flex: none;
    font-size: 14px;
  }
`;

const TileLine = styled.span`
  ${text12};
  line-height: 16px;
  color: ${hexToRgba(colors.white, 0.72)};
`;

const TileChoice = radioKeys(TileRow, Tile);

// a block of a screen: WHO SEES IT, the two choices, a note under them; a hairline under it
const Block = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 11px;
  border-bottom: ${SCREEN_LINE};
`;

export const TileNote = styled.span`
  ${text12};
  line-height: 16px;
  color: ${colors.primaryDarkHighContrast};
`;

// WHO SEES IT of a dialog: Private and Public as tiles, each with what it means (`lines`), a note under them (`note`:
// a line, or a block of its own); `publicIcon` the icon of Public (a link of a clip)
export const VisibilityTiles = ({
  value,
  onChange,
  lines,
  note,
  publicIcon = <AiOutlineGlobal aria-hidden />,
  disabled,
}: {
  value: Visibility;
  onChange: (value: Visibility) => void;
  lines: Record<Visibility, string>;
  note?: React.ReactNode;
  publicIcon?: React.ReactNode;
  disabled?: boolean;
}) => (
  <Block>
    <BlockLabel aria-hidden>Who sees it</BlockLabel>
    <TileChoice<Visibility>
      aria-label='Who sees it'
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        {
          value: 'private',
          name: 'Private',
          label: (
            <>
              <TileTitle>
                <AiOutlineLock aria-hidden />
                Private
              </TileTitle>
              <TileLine>{lines.private}</TileLine>
            </>
          ),
        },
        {
          value: 'public',
          name: 'Public',
          label: (
            <>
              <TileTitle>
                {publicIcon}
                Public
              </TileTitle>
              <TileLine>{lines.public}</TileLine>
            </>
          ),
        },
      ]}
    />
    {typeof note === 'string' ? <TileNote>{note}</TileNote> : note}
  </Block>
);

// the two halves of a key, outlined together, the one chosen lit in blue
const SwitchPlate = styled.div`
  display: flex;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  overflow: hidden;
`;

const SwitchHalf = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text10};
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  border: none;
  background: transparent;
  color: ${colors.white};
  font-weight: 700;
  letter-spacing: 1px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    background 120ms,
    color 120ms;

  & + & {
    border-left: 1px solid ${colors.primaryDarkMediumContrast};
  }

  .large > & {
    height: 44px;
    font-size: 12px;
  }

  svg {
    font-size: 13px;
  }

  &[aria-checked='true'] {
    background: ${hexToRgba(colors.secondAccent, 0.18)};
    color: ${colors.secondAccent};
  }

  &:disabled {
    cursor: default;
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
    outline-offset: -2px;
  }
`;

const SwitchChoice = radioKeys(SwitchPlate, SwitchHalf);

const SWITCH_OPTIONS = [
  {
    value: 'private' as const,
    name: 'Private',
    label: (
      <>
        <AiOutlineLock aria-hidden />
        PRIVATE
      </>
    ),
  },
  {
    value: 'public' as const,
    name: 'Public',
    label: (
      <>
        <AiOutlineGlobal aria-hidden />
        PUBLIC
      </>
    ),
  },
];

const SwitchRoot = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;

  p {
    ${text12};
    margin: 0;
    line-height: 17px;
    color: ${hexToRgba(colors.white, 0.72)};
  }
`;

// WHO SEES IT of a card: PRIVATE | PUBLIC on one key, what it means under it (`large`: of a phone)
export const VisibilitySwitch = ({
  value,
  onChange,
  explain,
  large = false,
}: {
  value: Visibility;
  onChange: (value: Visibility) => void;
  explain: React.ReactNode;
  large?: boolean;
}) => (
  <SwitchRoot>
    <BlockLabel aria-hidden>Who sees it</BlockLabel>
    <div className={large ? 'large' : undefined}>
      <SwitchChoice<Visibility>
        aria-label='Who sees it'
        value={value}
        onChange={onChange}
        options={SWITCH_OPTIONS}
      />
    </div>
    <p>{explain}</p>
  </SwitchRoot>
);

// a light card over the dark screen of a dialog: what a guest saves, what an account would keep
const Card = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid ${hexToRgba(colors.primaryLowContrast, 0.7)};
  border-radius: 3px;
  background: ${colors.white};
`;

const CardBody = styled.div`
  display: flex;
  gap: 10px;
  padding: 10px 12px;

  & > svg {
    flex: none;
    margin-top: 1px;
    font-size: 18px;
    color: ${colors.fifthAccent};
  }
`;

const CardText = styled.div`
  display: flex;
  flex-direction: column;
  gap: 3px;
`;

const CardTitle = styled.strong`
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: ${colors.primaryDark};
`;

const CardLine = styled.span`
  ${text12};
  line-height: 17px;
  color: ${hexToRgba(colors.primaryDarkMediumContrast, 0.78)};
`;

const CardInvite = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 8px 8px 12px;
  border-top: 1px solid ${hexToRgba(colors.primaryLowContrast, 0.5)};
  background: ${hexToRgba(colors.primary, 0.5)};

  & > svg {
    flex: none;
    font-size: 18px;
    color: ${colors.primaryDarkMediumContrast};
  }

  & > span {
    ${text12};
    flex: 1;
    line-height: 17px;
    color: ${colors.primaryDarkMediumContrast};
  }
`;

// what a guest saves: public and deleted after a while (`title`, `text`, its `icon`), what an account would keep
// (`invite`) with its key of the sign-in (where accounts are)
export const GuestBlock = ({
  icon,
  title,
  text,
  invite,
}: {
  icon: React.ReactNode;
  title: string;
  text: React.ReactNode;
  invite: React.ReactNode;
}) => {
  const signIn = useSignIn();
  return (
    <Card data-testid='guest-block'>
      <CardBody>
        {icon}
        <CardText>
          <CardTitle>{title}</CardTitle>
          <CardLine>{text}</CardLine>
        </CardText>
      </CardBody>
      {signIn && (
        <CardInvite>
          <AiOutlineUser aria-hidden />
          <span>{invite}</span>
          <Key className='filled' onClick={signIn}>
            Sign in
          </Key>
        </CardInvite>
      )}
    </Card>
  );
};
