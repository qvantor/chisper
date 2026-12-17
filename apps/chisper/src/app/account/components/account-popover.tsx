import React from 'react';
import cls from 'classnames';
import toast from 'react-hot-toast';
import { Tooltip } from 'antd';
import { styled } from 'styled-components';
import { theme, useIsMobile } from '@chisper/ui-kit';
import { GroupLabel, PopoverGroup, PopoverNote, SectionPopover } from '../../common/components';
import { useAccount } from '../modules/account';
import { AccountError, AccountUser } from '../services/api';
import { Avatar, ERROR_RED, HeaderKey, PrivacyLink } from './parts';

const { colors } = theme;

// the red of a danger key under the pointer, darker
const DANGER_HOVER = '#a93226';

// The window of the account under its key: who and how, Sign out, the policy, the deletion of the account (asked
// first; a sign-in of the last day, else Sign in again)

const SignOutIcon = () => (
  <svg
    width='14'
    height='14'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
    aria-hidden='true'
  >
    <path d='M14 4h5v16h-5' />
    <path d='M10 8l-4 4 4 4M6 12h10' />
  </svg>
);

const Who = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
`;

const Names = styled.div`
  display: flex;
  flex-direction: column;
  min-width: 0;
  user-select: text;
`;

const Name = styled.span`
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: ${colors.primaryDark};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const Email = styled.span`
  font-size: 12px;
  line-height: 16px;
  color: ${colors.primaryDarkMediumContrast};
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// a key of the window: outlined, uppercase (44 px high on a phone)
const ActionKey = styled.button.attrs({ type: 'button' })`
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 12px;
  border: 1px solid ${colors.primaryHighContrast};
  border-radius: 3px;
  background: transparent;
  color: ${colors.primaryDarkMediumContrast};
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 1.2px;
  text-transform: uppercase;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: ${colors.white};
  }

  // its own hover: the white one of a plain key outweighs .danger (a pseudo-class more), white on white
  &.danger {
    border-color: ${ERROR_RED};
    background: ${ERROR_RED};
    color: ${colors.white};

    &:hover:not(:disabled) {
      border-color: ${DANGER_HOVER};
      background: ${DANGER_HOVER};
    }
  }

  &:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .phone & {
    height: 44px;
  }
`;

const Keys = styled.div`
  display: flex;
  gap: 6px;

  ${ActionKey} {
    flex: 1 1 0;
  }
`;

const Row = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
`;

const DeleteLink = styled.button.attrs({ type: 'button' })`
  padding: 0;
  border: none;
  background: none;
  color: ${ERROR_RED};
  font: inherit;
  font-weight: 600;
  cursor: pointer;

  .phone & {
    min-height: 44px;
  }
`;

const Question = styled.div`
  font-size: 14px;
  line-height: 18px;
  font-weight: 600;
  color: ${colors.primaryDark};
`;

const Failure = styled(PopoverNote)`
  color: ${ERROR_RED};
`;

type Mode = 'account' | 'confirm' | 'reauth';

interface PanelProps {
  user: AccountUser;
  onClose: () => void;
}

const AccountPanel = ({ user, onClose }: PanelProps) => {
  const [, { signOut, deleteAccount, openSignIn, sessionGone }] = useAccount();
  const [mode, setMode] = React.useState<Mode>('account');
  const [busy, setBusy] = React.useState(false);
  const [deleteFailed, setDeleteFailed] = React.useState(false);

  const leave = async () => {
    setBusy(true);
    try {
      await signOut();
      onClose();
      toast('Signed out');
    } catch {
      setBusy(false);
      toast.error('Signing out didn’t work. Check your connection and try again.');
    }
  };

  const remove = async () => {
    setBusy(true);
    setDeleteFailed(false);
    try {
      await deleteAccount();
      onClose();
      toast('Account deleted');
    } catch (error) {
      setBusy(false);
      const code = error instanceof AccountError ? error.code : null;
      if (code === 'SESSION_EXPIRED') return setMode('reauth');
      // signed out meanwhile (elsewhere, over 30 days): no account here any more
      if (code === 'UNAUTHORIZED') return sessionGone();
      setDeleteFailed(true);
    }
  };

  if (mode === 'confirm')
    return (
      <PopoverGroup>
        <Question>Delete your account?</Question>
        <PopoverNote>
          This deletes your account and every preset you saved signed in to it, for good: links to them stop
          working for everyone. It can’t be undone.
        </PopoverNote>
        {deleteFailed && (
          <Failure role='alert'>The account wasn’t deleted. Check your connection and try again.</Failure>
        )}
        <Keys>
          <ActionKey onClick={() => setMode('account')} disabled={busy}>
            Cancel
          </ActionKey>
          <ActionKey className='danger' onClick={remove} disabled={busy}>
            {busy ? 'Deleting...' : deleteFailed ? 'Try again' : 'Delete'}
          </ActionKey>
        </Keys>
      </PopoverGroup>
    );

  if (mode === 'reauth')
    return (
      <PopoverGroup>
        <Question>Sign in again first</Question>
        <PopoverNote>
          Deleting the account takes a sign-in from the last 24 hours. Sign in again, then delete it from
          here.
        </PopoverNote>
        <Keys>
          <ActionKey onClick={() => setMode('account')}>Cancel</ActionKey>
          <ActionKey
            onClick={() => {
              onClose();
              openSignIn();
            }}
          >
            Sign in again
          </ActionKey>
        </Keys>
      </PopoverGroup>
    );

  return (
    <>
      <PopoverGroup>
        <GroupLabel>{user.method === 'google' ? 'Signed in with Google' : 'Signed in with email'}</GroupLabel>
        <Who>
          <Avatar user={user} size='large' />
          <Names>
            {user.name && <Name>{user.name}</Name>}
            <Email>{user.email}</Email>
          </Names>
        </Who>
        <ActionKey onClick={leave} disabled={busy}>
          <SignOutIcon />
          Sign out
        </ActionKey>
      </PopoverGroup>
      <PopoverGroup>
        <Row>
          <PrivacyLink>Privacy Policy</PrivacyLink>
          <DeleteLink onClick={() => setMode('confirm')}>Delete account</DeleteLink>
        </Row>
      </PopoverGroup>
    </>
  );
};

interface Props {
  user: AccountUser;
  // the header of a phone: a smaller initial
  compact?: boolean;
}

// the key of a user, its initial, and the window it opens
export const AccountPopover = ({ user, compact }: Props) => {
  const [open, setOpen] = React.useState(false);
  const phone = useIsMobile();
  return (
    <SectionPopover
      title='Account'
      width={260}
      content={
        <div className={cls({ phone })}>
          <AccountPanel user={user} onClose={() => setOpen(false)} />
        </div>
      }
      open={open}
      onOpenChange={setOpen}
    >
      <Tooltip title={open ? undefined : `Signed in as ${user.email}`}>
        <HeaderKey
          icon={<Avatar user={user} size={compact ? 'compact' : undefined} />}
          active={open}
          aria-label={`Account, signed in as ${user.email}`}
          aria-haspopup='dialog'
          aria-expanded={open}
        />
      </Tooltip>
    </SectionPopover>
  );
};
