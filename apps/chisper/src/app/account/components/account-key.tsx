import React from 'react';
import { Tooltip } from 'antd';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { AccountContext, useAccount } from '../modules/account';
import { AccountPopover } from './account-popover';
import { HeaderKey } from './parts';

// The key of the account, right of the settings: a figure to sign in (its dialog), or the initial of the user, its
// green dot, and the window of the account under it

const PersonIcon = () => (
  <svg
    width='16'
    height='16'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
    aria-hidden='true'
  >
    <circle cx='12' cy='8' r='4' />
    <path d='M4 21c0-4 3.6-7 8-7s8 3 8 7' />
  </svg>
);

interface Props {
  // the header of a phone: a smaller initial
  compact?: boolean;
}

const AccountKeyOf = ({ compact }: Props) => {
  const [{ $user, $signInOpen, available }, { openSignIn }] = useAccount();
  const user = useBehaviorSubject($user);
  const signingIn = useBehaviorSubject($signInOpen);
  if (!available) return null;
  if (user) return <AccountPopover user={user} compact={compact} />;
  return (
    <Tooltip title='Sign in'>
      <HeaderKey
        icon={<PersonIcon />}
        active={signingIn}
        aria-label='Sign in'
        aria-haspopup='dialog'
        aria-expanded={signingIn}
        onClick={openSignIn}
      />
    </Tooltip>
  );
};

// (none outside the provider of the account: a header of a spec)
export const AccountKey = (props: Props) =>
  React.useContext(AccountContext) ? <AccountKeyOf {...props} /> : null;
