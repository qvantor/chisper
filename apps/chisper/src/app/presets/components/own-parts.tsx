import React from 'react';
import { css, styled } from 'styled-components';
import cls from 'classnames';
import { Tooltip } from 'antd';
import hexToRgba from 'hex-to-rgba';
import {
  AiOutlineCheck,
  AiOutlineClose,
  AiOutlineGlobal,
  AiOutlineInfoCircle,
  AiOutlineLock,
  AiOutlineUser,
} from 'react-icons/ai';
import { keepFocus, text10, text12, textBold12, theme } from '@chisper/ui-kit';
import { ClaimResponse, OwnPresetItem } from '@chisper/preset-schema';
import { useSignIn } from '../../account/hooks/use-signed-in';
import { DANGER, Key, ScreenKey, TipWrap } from '../../common/components';
import { MineSort, PresetBrowserState, VisibilityFilter } from '../hooks/use-preset-browser';
import { claimedParts, counted, only } from './browser-parts';
import { UNDELETABLE } from './own-dialogs';
import { chipLabel } from './phone-parts';
import { Chip, Column, Entry } from './preset-filters';

const { colors } = theme;

const DAY_MS = 24 * 60 * 60 * 1000;

// a deadline this near is told in orange
export const SOON_DAYS = 14;

// when the cleanup deletes a preset of a guest: in how many days (`soon` under SOON_DAYS), or kept (it has listeners);
// null: not known (a row without it)
export const deadlineOf = (expires: string | null | undefined, now = Date.now()) => {
  if (expires === undefined) return null;
  if (expires === null) return { kept: true, days: 0, soon: false };
  const days = Math.max(0, Math.ceil((Date.parse(expires) - now) / DAY_MS));
  return { kept: false, days, soon: days < SOON_DAYS };
};

export const daysLabel = (days: number) => counted(days, 'day', 'days');

// a deadline near in orange, a preset kept in green (`deadlineClass`)
export const deadlineColors = css`
  &.soon {
    color: ${colors.fifthAccent};
  }

  &.kept {
    color: ${colors.accent};
  }
`;

export const deadlineClass = ({ soon, kept }: { soon: boolean; kept: boolean }) => cls({ soon, kept });

const Deadline = styled.span`
  ${text12};
  white-space: nowrap;
  color: ${hexToRgba(colors.white, 0.8)};
  ${deadlineColors};

  &.soon {
    font-weight: 600;
  }
`;

// the column Deleted of a row of a guest: in N days, or kept
export const DeadlineCell = ({ expires, className }: { expires?: string | null; className?: string }) => {
  const deadline = deadlineOf(expires);
  if (!deadline) return <Deadline className={className} />;
  return (
    <Deadline className={cls(className, deadlineClass(deadline))}>
      {deadline.kept ? 'Kept: has listeners' : `in ${daysLabel(deadline.days)}`}
    </Deadline>
  );
};

// who sees an own preset on its row, a key that changes it: a pill, green while public
const VisibilityPill = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text10};
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid ${hexToRgba(colors.primaryDarkHighContrast, 0.6)};
  border-radius: 11px;
  background: ${hexToRgba(colors.white, 0.04)};
  color: ${hexToRgba(colors.white, 0.78)};
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color 120ms,
    background 120ms;

  &.public {
    border-color: ${hexToRgba(colors.accent, 0.5)};
    background: ${hexToRgba(colors.accent, 0.1)};
    color: ${colors.accent};
  }

  &:hover {
    border-color: ${colors.secondAccent};
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
  }

  svg {
    flex: none;
    font-size: 12px;
  }
`;

// what a key of who sees an own preset on its row tells (a click changes it)
export const visibilityKeyLabel = (isPrivate: boolean) =>
  isPrivate ? 'Private, make it public' : 'Public, make it private';

// who sees an own preset on its row: a key that changes it (`onChange`: the setVisibility of OwnActions)
export const VisibilityChip = ({
  item,
  onChange,
}: {
  item: OwnPresetItem;
  onChange: (items: OwnPresetItem[], isPrivate: boolean) => void;
}) => (
  <VisibilityPill
    className={item.private ? undefined : 'public'}
    aria-label={visibilityKeyLabel(item.private)}
    onClick={only(() => onChange([item], !item.private))}
  >
    {item.private ? <AiOutlineLock aria-hidden /> : <AiOutlineGlobal aria-hidden />}
    {item.private ? 'Private' : 'Public'}
  </VisibilityPill>
);

// the filter of Mine of an account in the column of the categories: who sees its presets, how many of each
export const VisibilityRows = ({ browser }: { browser: PresetBrowserState }) => (
  <Column role='group' aria-label='Who sees it'>
    <Entry
      label='All'
      count={browser.visibilityCounts.all}
      pressed={browser.visibilityFilter === 'all'}
      onClick={() => browser.setVisibilityFilter('all')}
    />
    <Entry
      label='Private'
      icon={<AiOutlineLock aria-hidden />}
      count={browser.visibilityCounts.private}
      pressed={browser.visibilityFilter === 'private'}
      onClick={() => browser.setVisibilityFilter('private')}
    />
    <Entry
      label='Public'
      icon={<AiOutlineGlobal aria-hidden />}
      count={browser.visibilityCounts.public}
      pressed={browser.visibilityFilter === 'public'}
      onClick={() => browser.setVisibilityFilter('public')}
    />
  </Column>
);

// the filter of Mine of an account on a phone (the chips of a line of its own): Public, Private, a press again
// takes it off
export const VisibilityToggleChips = ({ browser }: { browser: PresetBrowserState }) =>
  (['public', 'private'] as const).map((value) => (
    <Chip
      key={value}
      aria-pressed={browser.visibilityFilter === value}
      onClick={() => browser.setVisibilityFilter(browser.visibilityFilter === value ? 'all' : value)}
    >
      {chipLabel(value === 'public' ? 'Public' : 'Private', browser.visibilityCounts[value])}
    </Chip>
  ));

export const MINE_SORTS: { value: MineSort; label: string; name: string }[] = [
  { value: 'new', label: 'NEW', name: 'New' },
  { value: 'name', label: 'NAME', name: 'Name' },
  { value: 'listeners', label: 'LISTENERS', name: 'Listeners' },
];

// over the list: a plate of the dark of the keys of the synth, its keys on it
const BulkRoot = styled.div`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  margin: 10px 10px 0;
  padding: 0 4px 0 12px;
  border-radius: 3px;
  background: ${colors.primaryDarkMediumContrast};
  color: ${colors.white};

  .danger {
    color: ${DANGER};
  }
`;

const BulkCount = styled.span`
  flex: 1;
`;

// the presets chosen in Mine: how many, what to do with them all, × that lets them go
export const BulkBar = ({ browser }: { browser: PresetBrowserState }) => {
  const items = browser.checkedItems;
  if (items.length === 0) return null;
  const clear = () => browser.checkAll(false);
  return (
    <BulkRoot role='toolbar' aria-label='Selected presets'>
      <BulkCount role='status'>{counted(items.length, 'preset', 'presets')} selected</BulkCount>
      <Key disabled={!browser.canMakePrivate} onClick={() => browser.own.setVisibility(items, true)}>
        Make private
      </Key>
      <Key disabled={!browser.canMakePublic} onClick={() => browser.own.setVisibility(items, false)}>
        Make public
      </Key>
      <Tooltip title={browser.canDelete ? undefined : UNDELETABLE}>
        <TipWrap>
          <Key
            className='danger'
            disabled={!browser.canDelete}
            onClick={() => browser.own.remove(items, clear)}
          >
            Delete
          </Key>
        </TipWrap>
      </Tooltip>
      <Key className='square' aria-label='Clear the selection' onClick={clear}>
        <AiOutlineClose />
      </Key>
    </BulkRoot>
  );
};

// the count of Mine of an account: 8 presets · 3 private · 5 public
export const mineCount = ({ all, private: hidden, public: shown }: Record<VisibilityFilter, number>) =>
  `${counted(all, 'preset', 'presets')} · ${hidden} private · ${shown} public`;

// the title of the list of Mine of a guest
export const ListHeading = styled.div`
  ${text10};
  flex: none;
  padding: 4px 13px 6px;
  color: ${colors.primaryDarkHighContrast};
  font-weight: 700;
  letter-spacing: 1.2px;
  text-transform: uppercase;
`;

export const GUEST_MINE_HEADING = 'Saved from this browser';

// Mine of a guest: a box in the blue of the synth over the list
const Invite = styled.div`
  ${text12};
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 16px;
  margin: 12px;
  padding: 18px 18px 16px;
  border: 1px solid ${hexToRgba(colors.secondAccent, 0.4)};
  border-radius: 3px;
  background: ${hexToRgba(colors.secondAccent, 0.08)};
  line-height: 17px;
  color: ${hexToRgba(colors.white, 0.72)};

  &.compact {
    flex-direction: column;
    gap: 8px;
    margin: 8px;
    padding: 12px 14px;
    line-height: 18px;
  }
`;

const Avatar = styled.span`
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: ${hexToRgba(colors.secondAccent, 0.18)};
  color: ${colors.secondAccent};
  font-size: 20px;
`;

const InviteBody = styled.div`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
`;

const InviteTitle = styled.h2`
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  color: ${colors.white};

  svg {
    flex: none;
    color: ${colors.secondAccent};
    font-size: 18px;
  }
`;

const Gains = styled.ul`
  ${textBold12};
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
  color: ${colors.white};

  li {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  svg {
    color: ${colors.accent};
    font-size: 13px;
  }
`;

const SignInSide = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: ${colors.primaryDarkHighContrast};

  .compact & {
    flex-direction: row;
    gap: 14px;
    font-size: 12px;
  }

  .filled {
    height: 32px;
    padding: 0 18px;
  }
`;

const HOW = 'Email code or Google';

// Mine of a guest: what an account keeps, its sign-in (where accounts are); `compact` of a phone
export const MineInvite = ({ compact = false }: { compact?: boolean }) => {
  const signIn = useSignIn();
  if (!signIn) return null;
  const key = (
    <SignInSide>
      <Key className='filled blue' onClick={signIn}>
        Sign in
      </Key>
      <span>{HOW}</span>
    </SignInSide>
  );
  if (compact)
    return (
      <Invite className='compact' data-testid='mine-invite'>
        <InviteTitle>
          <AiOutlineUser aria-hidden />
          Keep your presets in your profile
        </InviteTitle>
        <span>
          Without an account a preset is public and only this browser can edit it. Unless it finds listeners,
          it is deleted 90 days after you last save or open it.
        </span>
        {key}
      </Invite>
    );
  return (
    <Invite data-testid='mine-invite'>
      <Avatar aria-hidden>
        <AiOutlineUser />
      </Avatar>
      <InviteBody>
        <InviteTitle>Keep your presets in your profile</InviteTitle>
        <span>
          Without an account a preset is public and only this browser can edit it: another browser, or this
          one cleared, loses it. Unless it finds listeners, it is deleted 90 days after you last save or open
          it. Sign in, and the presets and favorites of this browser move to your profile.
        </span>
        <Gains>
          {['Kept for good', 'Private or public', 'On every device'].map((gain) => (
            <li key={gain}>
              <AiOutlineCheck aria-hidden />
              {gain}
            </li>
          ))}
        </Gains>
      </InviteBody>
      {key}
    </Invite>
  );
};

// what the first sign-in took into the account, over Mine until its ×
const Note = styled.div`
  ${text12};
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 10px 0;
  padding: 4px 4px 4px 12px;
  min-height: 34px;
  border: 1px solid ${hexToRgba(colors.secondAccent, 0.35)};
  border-radius: 3px;
  background: ${hexToRgba(colors.secondAccent, 0.1)};
  line-height: 16px;
  color: ${hexToRgba(colors.white, 0.85)};

  & > svg {
    flex: none;
    font-size: 15px;
    color: ${colors.secondAccent};
  }

  & > span {
    flex: 1;
  }
`;

// "Added at your first sign-in: 2 presets saved in this browser and 5 favorites."
export const claimNoteText = (claimed: ClaimResponse) =>
  `Added at your first sign-in: ${claimedParts(claimed)}.`;

export const ClaimNote = ({ claimed, onDismiss }: { claimed: ClaimResponse; onDismiss: () => void }) => (
  <Note role='status' data-testid='claim-note'>
    <AiOutlineInfoCircle aria-hidden />
    <span>{claimNoteText(claimed)}</span>
    <ScreenKey className='square' aria-label='Dismiss' onClick={onDismiss}>
      <AiOutlineClose />
    </ScreenKey>
  </Note>
);
