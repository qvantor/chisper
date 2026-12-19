import { BehaviorSubject, defer, filter, fromEvent } from 'rxjs';
import { rxModel, rxModelReact } from '@chisper/rxjs-react';
import { readStored, writeStored } from '../../common/services';
import { captureNoSession, featureUsed } from '../../common/services/analytics';
import { removeEditTokens } from '../../presets/services/edit-tokens';
import { forgetClips } from '../../synth/track/services/clip-edit-tokens';
import {
  AccountError,
  AccountUser,
  deleteAccount as deleteAccountRequest,
  getMe,
  sendCode,
  SignInMethod,
  signOut as signOutRequest,
  verifyCode as verifyCodeRequest,
} from '../services/api';
import { accountsHere } from '../services/availability';

// The account of this browser: the user of its session (null: none, or not known yet), the dialog of the sign-in.
// The session is its cookie (HttpOnly): a flag in localStorage says that there was a sign-in, so a visitor who never
// signed in never asks /api/me (each call is one of the function's 125k a month); another tab that signs in or out
// changes it, this one asks again

export const SIGNED_IN_KEY = 'signedIn';

const isTrue = (value: unknown): value is true => value === true;

const signedInHere = () => readStored('localStorage', SIGNED_IN_KEY, false, isTrue);

export const account = () =>
  rxModel(() => ({
    $user: new BehaviorSubject<AccountUser | null>(null),
    $signInOpen: new BehaviorSubject(false),
    // the key of the account is shown (hosts of production, a dev server)
    available: accountsHere(),
  }))
    .actions((model) => {
      const { $user, $signInOpen } = model;
      const remember = (user: AccountUser | null) => {
        writeStored('localStorage', SIGNED_IN_KEY, user ? true : null);
        $user.next(user);
      };
      // the user of the session, asked where there was a sign-in; an answer of no session forgets it
      const refresh = async () => {
        if (!model.available || !signedInHere()) return $user.next(null);
        remember(await getMe());
      };
      // the cookie of a session was set (a code checked, Google's window said so): its user, or `known` where the
      // request of it fails (no answer, a failure; an answer of no session is none)
      const signedIn = async (method: SignInMethod, known?: AccountUser) => {
        writeStored('localStorage', SIGNED_IN_KEY, true);
        const user = await getMe().catch((error: unknown) => {
          if (known) return known;
          throw error;
        });
        remember(user);
        if (!user) {
          captureNoSession(method);
          throw new AccountError('UNAUTHORIZED', 401);
        }
        featureUsed('sign_in', `${method}_ok`);
        return user;
      };
      return {
        refresh,
        openSignIn: () => $signInOpen.next(true),
        closeSignIn: () => $signInOpen.next(false),
        sendCode,
        // the code taken is a session in the cookie and the code used up: a user that doesn't come after it (no
        // answer, a failure) is the address of the code, signed in by email, until the next page asks
        verifyCode: async (email: string, code: string, captchaToken: string) => {
          await verifyCodeRequest(email, code, captchaToken);
          return signedIn('email', { email: email.trim().toLowerCase(), name: null, method: 'email' });
        },
        googleSignedIn: () => signedIn('google'),
        // a sign-in that didn't end signed in, by its way and how (the dialog tells the user)
        signInFailed: (outcome: 'email_failed' | 'google_failed' | 'google_canceled') =>
          featureUsed('sign_in', outcome),
        // (a session the server no longer has: signed out already)
        signOut: async () => {
          try {
            await signOutRequest();
          } catch (error) {
            if (!(error instanceof AccountError && error.status === 401)) throw error;
          }
          remember(null);
          featureUsed('sign_out');
        },
        // the account and what it saved: the presets and clips of this browser among them are no more its own (a
        // clip of the track among them is saved anew)
        deleteAccount: async () => {
          const { presets, clips } = await deleteAccountRequest();
          removeEditTokens(presets);
          forgetClips(clips);
          remember(null);
          featureUsed('delete_account');
        },
        // a session the server no longer has (signed out elsewhere, over 30 days): signed out here too
        sessionGone: () => remember(null),
      };
    })
    .subscriptions((model, { refresh }) => [
      // (an error of the request: the key stays as it is, the next page asks again)
      defer(refresh).subscribe({ error: () => undefined }),
      fromEvent<StorageEvent>(window, 'storage')
        .pipe(filter(({ key }) => key === null || key === SIGNED_IN_KEY))
        .subscribe(() => {
          refresh().catch(() => undefined);
        }),
    ]);

export const {
  ModelProvider: AccountProvider,
  useModel: useAccount,
  Context: AccountContext,
} = rxModelReact('account', account);

export type AccountModule = ReturnType<typeof useAccount>;
