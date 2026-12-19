import React from 'react';
import toast from 'react-hot-toast';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import type { ClaimResponse } from '@chisper/preset-schema';
import { SIGNED_IN_TOAST, useAccountUser, useSignIn } from '../../account/hooks/use-signed-in';
import { Key, ToastAsk } from '../../common/components';
import { useTrack } from '../../synth/track/modules/track';
import { LinkMissing, usePresets } from '../modules/presets';
import { claimedParts } from './browser-parts';

export const LINK_MISSING_TOAST = 'link-missing';
// (the toast of the sign-in it comes after: in its place)
export const CLAIMED_TOAST = SIGNED_IN_TOAST;

// what a link opens that isn't there for this browser: never whether it is private or gone
export const linkMissingText = (what: LinkMissing) =>
  `The ${what} from the link isn’t here: it was deleted, or its author made it private.`;

// "3 presets saved in this browser and 12 favorites are now in your profile, on every device."
export const claimedText = (claimed: ClaimResponse) => {
  const { presets, clips, favorites } = claimed;
  const many =
    [presets + clips, favorites].filter((n) => n > 0).length > 1 || presets + clips + favorites > 1;
  return `${claimedParts(claimed)} ${many ? 'are' : 'is'} now in your profile, on every device.`;
};

// the toasts of the presets: a preset or a clip of a link not there (a guest may sign in to open one of its own), what
// a first sign-in took into the account
export const PresetToasts = () => {
  const [{ $linkMissing, $claimed, $signedIn }, { openMine }] = usePresets();
  const [{ $linkMissing: $clipMissing }] = useTrack();
  const signedIn = useBehaviorSubject($signedIn);
  const clipMissing = useBehaviorSubject($clipMissing);
  // (none where accounts are not: a deploy preview, a site of no keys)
  const openSignIn = useSignIn();

  const showMissing = React.useCallback(
    (what: LinkMissing) => {
      const text = linkMissingText(what);
      if (signedIn || !openSignIn) {
        toast.error(text, { id: LINK_MISSING_TOAST });
        return;
      }
      const close = () => toast.dismiss(LINK_MISSING_TOAST);
      toast.error(
        <ToastAsk
          text={
            <>
              {text}
              {'\n'}Is it yours? Sign in to open it.
            </>
          }
        >
          <Key
            onClick={() => {
              close();
              openSignIn();
            }}
          >
            Sign in
          </Key>
          <Key onClick={close}>OK</Key>
        </ToastAsk>,
        { id: LINK_MISSING_TOAST, duration: Infinity }
      );
    },
    [signedIn, openSignIn]
  );

  React.useEffect(() => {
    const subscription = $linkMissing.subscribe(showMissing);
    return () => subscription.unsubscribe();
  }, [$linkMissing, showMissing]);

  // (as the clip of a link is found missing: a sign-in or a sign-out since tells it not again)
  const showMissingNow = React.useRef(showMissing);
  React.useLayoutEffect(() => {
    showMissingNow.current = showMissing;
  }, [showMissing]);
  React.useEffect(() => {
    if (clipMissing !== null) showMissingNow.current('clip');
  }, [clipMissing]);

  // (the address of the account as the claim is told: its toast tells it in place of the one of the sign-in)
  const user = useAccountUser();
  const email = React.useRef(user?.email);
  React.useLayoutEffect(() => {
    email.current = user?.email;
  }, [user]);

  React.useEffect(() => {
    const subscription = $claimed.subscribe((claimed) => {
      const close = () => toast.dismiss(CLAIMED_TOAST);
      const text = claimedText(claimed);
      toast.success(
        <ToastAsk text={email.current ? `Signed in as ${email.current}\n${text}` : text}>
          <Key
            onClick={() => {
              close();
              openMine();
            }}
          >
            Open Mine
          </Key>
          <Key onClick={close}>OK</Key>
        </ToastAsk>,
        { id: CLAIMED_TOAST, duration: Infinity }
      );
    });
    return () => subscription.unsubscribe();
  }, [$claimed, openMine]);

  return null;
};
