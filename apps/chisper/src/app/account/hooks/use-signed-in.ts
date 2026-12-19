import React from 'react';
import { BehaviorSubject } from 'rxjs';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { AccountContext } from '../modules/account';
import type { AccountUser } from '../services/api';

// (no account model: none signed in, the specs of a part alone)
const NO_USER = new BehaviorSubject<AccountUser | null>(null);

// the toast of a sign-in ("Signed in as …"): the toast of a first sign-in takes its place
export const SIGNED_IN_TOAST = 'signed-in';

// the account signed in here (null: none)
export const useAccountUser = () => {
  const account = React.useContext(AccountContext);
  return useBehaviorSubject(account?.[0].$user ?? NO_USER);
};

// an account is signed in here
export const useSignedIn = () => useAccountUser() !== null;

// the account in the key of a query the server answers by the session (null: a guest): another account signed in
// since never gets its answer from the cache (the key stays here: nothing of a query key is reported)
export const useAccountKey = () => useAccountUser()?.email ?? null;

// what opens the sign-in where accounts are (null: none here)
export const useSignIn = () => {
  const account = React.useContext(AccountContext);
  return account && account[0].available ? account[1].openSignIn : null;
};
