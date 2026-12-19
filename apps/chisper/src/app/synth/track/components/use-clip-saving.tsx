import React from 'react';
import { styled } from 'styled-components';
import toast from 'react-hot-toast';
import { Turnstile } from '@marsidev/react-turnstile';
import { Clip, CLIP_NAME_REFUSED, clipHash, clipNameAllowed } from '@chisper/preset-schema';
import { AccountContext } from '../../../account/modules/account';
import { featureUsed } from '../../../common/services/analytics';
import {
  PRIVATE_CLIP_SHARED,
  shareClip,
  TURNSTILE_SITE_KEY,
  useCaptchaTimeout,
} from '../../../presets/services';
import { ApiRequestError } from '../../../presets/services/api';
import { useTrack } from '../modules/track';
import { forgetClips, getClipEditToken, setClipEditToken } from '../services/clip-edit-tokens';
import { saveClip, updateClip } from '../services/clips-api';
import { ClipChoice, SaveClipDialog } from './save-clip-dialog';

// save: the clip saved from this browser overwritten, another one saved anew; new: a new link whatever it is
type PersistMode = 'save' | 'new';

// a save of the roll: as `PersistMode` told by a toast; share: saved (unless it is so already), its link copied with
// the preset it plays
export type SaveKind = PersistMode | 'share';

// the clip saved: its id, what it holds (the clip sent: one that existed has its notes and lines), existed: the
// same notes were saved before (their link)
interface PersistedClip {
  id: string;
  clip: Clip;
  existed: boolean;
}

// how a new link is saved: private (an account's) or public; `ask` asks it (the Save clip window: its name too) before
// the captcha, null: not saved
interface PersistOptions {
  isPrivate?: boolean;
  ask?: () => Promise<ClipChoice | null>;
}

// a save waiting for the captcha: the token it gave (null: none)
interface Pending {
  key: number;
  resolve: (token: string | null) => void;
}

// shown only when the visitor has to interact (a managed widget): under the toolbar, right
const Captcha = styled.div`
  position: fixed;
  top: 120px;
  right: 16px;
  z-index: 4;
`;

// the clip of the track saved quietly: a new clip with a Turnstile token of its own (`captcha`, its widget made for it
// and removed once it gave one, where the caller puts it), one of this browser overwritten by its edit token, one of
// the account signed in by its session (one the server has no more, or not of this browser nor of the account, saved
// as a new one). A save gives the clip saved (null: it failed, a toast told why)
export const usePersistClip = () => {
  const [{ $clip, $id, $savedHash }, { setSaved, setName }] = useTrack();
  const account = React.useContext(AccountContext);
  const $user = account?.[0].$user;
  const [busy, setBusy] = React.useState(false);
  const [pending, setPending] = React.useState<Pending | null>(null);
  const keys = React.useRef(0);

  const persist = React.useCallback(
    async (mode: PersistMode = 'save', options: PersistOptions = {}): Promise<PersistedClip | null> => {
      let isPrivate = options.isPrivate ?? false;
      let asked = false;
      // the clip as it is: again once the captcha gave its token (an edit meanwhile is saved)
      const attempt = async (turnstileToken?: string): Promise<PersistedClip | null> => {
        const clip = $clip.value;
        const id = $id.value;
        if (mode === 'save' && id !== null && !asked) {
          if (clipHash(clip) === $savedHash.value) return { id, clip, existed: false };
          const editToken = getClipEditToken(id);
          if (editToken || $user?.value) {
            try {
              // (a 403 of a signed-in user whose clip is another's, a 404 of one gone: saved anew, nothing to report)
              await updateClip(id, clip, editToken, true);
              setSaved(id, clip);
              return { id, clip, existed: false };
            } catch (e) {
              // the server has it no more (its account deleted it), or it is not the account's: saved anew
              const status = e instanceof ApiRequestError ? e.status : 0;
              if (status !== 404 && !(status === 403 && !editToken)) throw e;
              if (editToken) forgetClips([id]);
            }
          }
        }
        // a new link: the window asks its name and who sees it first (then the captcha: the clip saved is the one named)
        if (options.ask && !asked) {
          const choice = await options.ask();
          if (!choice) return null;
          if (!clipNameAllowed(choice.name)) {
            toast.error(CLIP_NAME_REFUSED);
            return null;
          }
          asked = true;
          isPrivate = choice.isPrivate;
          if (choice.name !== ($clip.value.name ?? '')) setName(choice.name);
        }
        if (!turnstileToken) {
          const token = await new Promise<string | null>((resolve) =>
            setPending({ key: (keys.current += 1), resolve })
          );
          return token === null ? null : attempt(token);
        }
        const result = await saveClip(clip, turnstileToken, isPrivate);
        // (private as the window chose it; one saved with a preset is told by the save of the preset)
        if (asked && isPrivate) featureUsed('track', 'save_private');
        if (result.editToken) setClipEditToken(result.id, result.editToken);
        // (as the server has it: the notes saved before of the account made private or public as asked where they could
        // be, another's public ones as they are)
        setSaved(result.id, clip, result.private === true);
        if (asked && isPrivate && !result.private)
          toast('These notes stay public: a public preset or a pack plays them', { id: 'clip-public' });
        return { id: result.id, clip, existed: result.existed };
      };
      // the server would refuse the name: told before the captcha
      if (!clipNameAllowed($clip.value.name)) {
        toast.error(CLIP_NAME_REFUSED);
        return null;
      }
      setBusy(true);
      try {
        return await attempt();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Saving failed');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [$clip, $id, $savedHash, $user, setSaved, setName]
  );

  // the captcha gave no token: the save failed
  const fail = React.useCallback((waiting: Pending, message: string) => {
    setPending(null);
    toast.error(message);
    waiting.resolve(null);
  }, []);

  const giveUp = React.useCallback((waiting: Pending) => fail(waiting, 'The captcha did not answer'), [fail]);
  const onBeforeInteractive = useCaptchaTimeout(pending, giveUp);

  const captcha = pending && (
    <Turnstile
      key={pending.key}
      siteKey={TURNSTILE_SITE_KEY}
      options={{ appearance: 'interaction-only' }}
      onSuccess={(token) => {
        setPending(null);
        pending.resolve(token);
      }}
      onBeforeInteractive={onBeforeInteractive}
      onError={() => fail(pending, 'The captcha failed, try again')}
      onUnsupported={() => fail(pending, 'Captcha is not supported by this browser')}
    />
  );

  return { persist, busy, captcha };
};

// the saves of the roll, told: `presetId` the preset a shared link opens with (null: the sound was changed, or none
// was chosen); the captcha fixed on the page. A save that makes a new link asks its name and who sees it first (the
// Save clip window, `dialog`); an overwrite is quiet
export const useClipSaving = (presetId: () => string | null) => {
  const [{ $clipPrivate }] = useTrack();
  const { persist, busy, captcha } = usePersistClip();
  const [asking, setAsking] = React.useState<((choice: ClipChoice | null) => void) | null>(null);
  const ask = React.useCallback(
    () => new Promise<ClipChoice | null>((resolve) => setAsking(() => resolve)),
    []
  );
  const answer = (choice: ClipChoice | null) => {
    asking?.(choice);
    setAsking(null);
  };
  const save = React.useCallback(
    async (kind: SaveKind) => {
      const saved = await persist(kind === 'share' ? 'save' : kind, { ask });
      if (!saved) return;
      if (kind === 'share')
        await shareClip(saved.id, presetId(), $clipPrivate.value ? PRIVATE_CLIP_SHARED : undefined);
      else toast.success(saved.existed ? 'The same notes are saved: their link' : 'The clip is saved');
    },
    [persist, presetId, ask, $clipPrivate]
  );
  return {
    save,
    busy,
    captcha: captcha && <Captcha>{captcha}</Captcha>,
    dialog: <SaveClipDialog open={asking !== null} onAnswer={answer} />,
  };
};
