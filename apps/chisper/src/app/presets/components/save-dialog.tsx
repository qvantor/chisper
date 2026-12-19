import React from 'react';
import { styled } from 'styled-components';
import { Checkbox, Input, Tooltip } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { AiOutlineGlobal, AiOutlineSave } from 'react-icons/ai';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Turnstile, TurnstileInstance } from '@marsidev/react-turnstile';
import toast from 'react-hot-toast';
import { distinctUntilChanged, map } from 'rxjs';
import { text12, textBold12, theme } from '@chisper/ui-kit';
import { useBehaviorSubject, useObservable } from '@chisper/rxjs-react';
import {
  categoryPath,
  Clip,
  CLIP_NOT_FOUND,
  guessPresetInfo,
  nameKey,
  normalizePreset,
  PRESET_DEFAULTS,
  PRESET_NAME_MAX_LENGTH,
  PresetClip,
  PresetData,
  presetFeatures,
  PresetInfo,
  SavePresetRequest,
  SavePresetResponse,
  tagLabel,
  UpdatePresetRequest,
} from '@chisper/preset-schema';
import { getSnapshot } from '../../app';
import {
  Bar,
  Dialog,
  DialogIntro,
  DialogScreen,
  Key,
  ScreenHead,
  screenCheckStyle,
  Spacer,
  TipWrap,
} from '../../common/components';
import { useTrack } from '../../synth/track/modules/track';
import { usePersistClip } from '../../synth/track/components/use-clip-saving';
import { forgetClips } from '../../synth/track/services/clip-edit-tokens';
import { CurrentPreset, usePresets, WrittenPreset } from '../modules/presets';
import { useNameAvailable, useTypedName } from '../hooks/use-name-check';
import {
  ApiRequestError,
  getEditToken,
  presetUrl,
  PRIVATE_PRESET_SHARED,
  savePreset,
  sharePreset,
  TURNSTILE_SITE_KEY,
  updatePreset,
} from '../services';
import { DrawnTablesNote } from '../../synth/wave-table-editor/edited-tables';
import { patchListedSave } from './info-dialog';
import { draftOf, EMPTY_DRAFT, InfoDraft, InfoFields, infoOfDraft } from './info-fields';
import { GuestBlock, Visibility, VisibilityTiles } from './visibility';

// https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/
const captchaErrorMessage = (code: string) => {
  if (code.startsWith('110200'))
    return `Captcha is not allowed on ${window.location.hostname}, add it to the widget hostnames in Cloudflare.`;
  if (code.startsWith('1101') || code.startsWith('400020'))
    return 'Captcha site key is invalid, check NX_PUBLIC_TURNSTILE_SITE_KEY.';
  return `Captcha check failed (error ${code}).`;
};

const { colors } = theme;

// the field of the name (or the link) on the screen, as All over the parts of a .mid; red under a taken name
const Field = styled(ScreenHead)`
  gap: 2px;
  padding: 2px 3px 2px 0;

  &.error {
    border-bottom-color: ${colors.red};
  }
`;

// the clip of the track: its box on the line of its name, what Save does to it under it
const ClipRow = styled.div`
  ${screenCheckStyle};
  margin: 3px;
`;

const ClipName = styled.span`
  ${textBold12};
  line-height: 16px;
  color: ${colors.white};
  overflow-wrap: anywhere;
`;

const Details = styled.div`
  ${text12};
  line-height: 16px;
  color: ${colors.primaryDarkHighContrast};
`;

// a note without the clip row (the preset loses its clip): under the field
const Note = styled(Details)`
  padding: 6px 11px;
`;

const ErrorText = styled.div`
  ${text12};
  padding: 0 2px;
  color: ${colors.red};
`;

interface SavedResult {
  id: string;
  message: string;
  // its link opens for the account alone
  isPrivate: boolean;
}

// the clip of the track as the dialog names it; null: no notes (a preset isn't saved with it)
const clipLabel = ({ notes, name }: Clip) =>
  notes.length === 0 ? null : name ? `“${name}”` : 'the clip of the track';

// the sound of the synth as a preset (params out of the schema: the defaults, the guess goes by the name alone)
const soundOf = (): PresetData => {
  try {
    return normalizePreset(getSnapshot());
  } catch {
    return PRESET_DEFAULTS;
  }
};

// what a save sends: the sound, the clip it opens with (null: none)
const writtenOf = (data: unknown, clip: PresetClip | null): WrittenPreset => ({
  data: normalizePreset(data),
  clip,
});

// the category the dialog offers for a name and the sound (the user may take it off)
const guessedCategory = (name: string, data: PresetData) => guessPresetInfo(name, data).category;

// an info in a line: its category (and subcategory), its tags
const infoSummary = ({ category, subcategory, tags }: PresetInfo) => {
  const parts = [...(category ? [categoryPath(category, subcategory)] : []), ...tags.map(tagLabel)];
  return parts.length ? parts.join(' · ') : 'none';
};

// what a save tells: a new preset, or the one of the sound saved before (`clipKept`: it keeps its clip), the account's
// as it is (`askedPrivate`: who the save asked to see it; Mine makes it so)
const savedMessage = (result: SavePresetResponse, clipKept: boolean, askedPrivate: boolean) => {
  if (!result.existed) return `“${result.name}” has been saved.`;
  const kept = `${clipKept ? ' Its clip is unchanged.' : ''} Its category and tags stay as they were: ${infoSummary(result.info)}.`;
  if (!result.own) return `This sound is already saved as “${result.name}”.${kept}`;
  const isPrivate = result.private === true;
  const visibility =
    isPrivate === askedPrivate
      ? ''
      : ` Make it ${askedPrivate ? 'private' : 'public'} in Mine to change who sees it.`;
  return `This sound is already your ${isPrivate ? 'private' : 'public'} preset “${result.name}”.${visibility}${kept}`;
};

interface Props {
  open: boolean;
  onClose: () => void;
}

// who sees a new preset of an account: what each choice means
const VISIBILITY_LINES: Record<Visibility, string> = {
  private: 'Only you can open it: in Mine, and by its link when you are signed in.',
  public: 'In the browser for everyone. Its link plays for anyone.',
};

// what the name of a new preset of an account has to differ from (`overwrite`: of a dialog that can overwrite the
// current preset too)
const nameNote = (visibility: Visibility, overwrite: boolean) =>
  (visibility === 'private'
    ? 'Its name only has to differ from your other presets.'
    : 'Its name has to differ from every public preset.') +
  (overwrite ? ' Save as new makes it, Save keeps who sees the preset it overwrites.' : '');

export const SaveDialog = ({ open, onClose }: Props) => {
  const [{ $current, $currentInfo, $signedIn, $own, $ownLoading }, { setSaved, wantOwn }] = usePresets();
  const signedIn = useBehaviorSubject($signedIn);
  const ownLoading = useBehaviorSubject($ownLoading);
  const [{ $clip, $id: $clipId, $dirty: $clipDirty }] = useTrack();
  // (the dialog stays mounted while closed: not rendered again by every edit of the notes)
  const $clipLabel = React.useMemo(() => $clip.pipe(map(clipLabel), distinctUntilChanged()), [$clip]);
  const label = useObservable($clipLabel, clipLabel($clip.value));
  const clipId = useBehaviorSubject($clipId);
  const clipDirty = useBehaviorSubject($clipDirty);
  const clipSaving = usePersistClip();
  const [name, setName] = React.useState('');
  const [token, setToken] = React.useState<string | null>(null);
  const [captchaError, setCaptchaError] = React.useState<string | null>(null);
  const [saved, setSavedResult] = React.useState<SavedResult | null>(null);
  // the current preset was created from this browser (its edit token) or is the account's (`isPrivate` who sees it),
  // so it can be overwritten
  const [editable, setEditable] = React.useState<
    (CurrentPreset & { editToken?: string; isPrivate: boolean }) | null
  >(null);
  // who sees a new preset of an account (a guest's is public)
  const [visibility, setVisibility] = React.useState<Visibility>('public');
  // the preset is saved with the clip of the track: it opens with it
  const [withClip, setWithClip] = React.useState(false);
  // its category, tags and description: of the current preset when they are known (an overwrite keeps them; the
  // description only of a preset of this browser: another's is the words of its author), else none but a category
  // guessed by its name and sound until one is chosen
  const [draft, setDraft] = React.useState<InfoDraft>(EMPTY_DRAFT);
  // (refs: the guess of the open runs with the info known in the same render)
  const infoKnown = React.useRef(false);
  const categoryChosen = React.useRef(false);
  const sound = React.useRef<PresetData>(PRESET_DEFAULTS);
  const turnstile = React.useRef<TurnstileInstance | undefined>(undefined);
  const queryClient = useQueryClient();
  // the dialog set up as it opened (false: closed, or the presets of the account still loading: which of them it may
  // overwrite by its session)
  const [ready, setReady] = React.useState(false);

  // (once an opening: a load that fails isn't asked again until the next one)
  React.useEffect(() => {
    if (open) wantOwn();
  }, [open, wantOwn]);

  React.useEffect(() => {
    if (!open) {
      setReady(false);
      return;
    }
    if (ready || ($signedIn.value && $own.value === null && $ownLoading.value)) return;
    setReady(true);
    const current = $current.value;
    const editToken = current && getEditToken(current.id);
    // (of an account signed in alone)
    const own = current ? $own.value?.find(({ id }) => id === current.id) : undefined;
    const known = $currentInfo.value;
    setName(current?.name ?? '');
    setSavedResult(null);
    setCaptchaError(null);
    setVisibility('public');
    setEditable(
      current && (editToken || own)
        ? { ...current, ...(editToken && { editToken }), isPrivate: own?.private ?? false }
        : null
    );
    // as the preset was: with a clip when it has one
    setWithClip(current?.clipId !== undefined);
    sound.current = soundOf();
    infoKnown.current = known !== null;
    // (a category of the preset stays; none known or none at all: guessed)
    const start = known
      ? { ...draftOf(known), ...(editToken || own ? {} : { description: '' }) }
      : EMPTY_DRAFT;
    categoryChosen.current = start.category !== null;
    setDraft(
      start.category ? start : { ...start, category: guessedCategory(current?.name ?? '', sound.current) }
    );
    // (`ownLoading`: set up once they are here)
  }, [open, ready, ownLoading, $current, $currentInfo, $signedIn, $own, $ownLoading]);

  // the guess follows the name until a category is chosen
  React.useEffect(() => {
    if (!open || categoryChosen.current) return;
    const category = guessedCategory(name, sound.current);
    setDraft((draft) => (draft.category === category ? draft : { ...draft, category, subcategory: null }));
  }, [open, name]);

  const changeDraft = (next: InfoDraft) => {
    if (next.category !== draft.category || next.subcategory !== draft.subcategory)
      categoryChosen.current = true;
    setDraft(next);
  };
  // null: the description isn't one to send (a link): no save
  const info = infoOfDraft(draft);

  const attach = withClip && label !== null;
  // a new preset of an account private
  const newPrivate = signedIn && visibility === 'private';

  // names are unique, check while typing so the captcha isn't spent on a taken name
  const typed = useTypedName(name);
  const validName = typed.valid;
  const isOwnName = editable !== null && typed.key === nameKey(editable.name);
  const checking = open && !saved && validName && !isOwnName;
  // Save keeps who sees the preset it overwrites: its name is checked where that one is (a private one among the presets
  // of the account alone), apart where the new one is elsewhere
  const overwritePrivate = editable?.isPrivate ?? false;
  const apart = editable !== null && overwritePrivate !== newPrivate;
  // (a new preset; the one overwritten)
  const available = useNameAvailable(typed, newPrivate, checking);
  const overwriteAvailable = useNameAvailable(typed, overwritePrivate, checking && apart);
  const nameTaken = !isOwnName && available === false;
  const overwriteTaken = apart ? !isOwnName && overwriteAvailable === false : nameTaken;
  const anyTaken = nameTaken || overwriteTaken;

  // `clip`: the one it was sent with (the server has it no more: the track saves its clip anew at the next Save)
  const onSaveError = (e: unknown, { clip }: { clip: PresetClip | null }) => {
    if (clip && e instanceof ApiRequestError && e.status === 400 && e.message === CLIP_NOT_FOUND) {
      forgetClips([clip.id]);
      toast.error('Its clip is gone from the server. Save again to save it anew');
      return;
    }
    toast.error(e instanceof Error ? e.message : 'Saving failed');
    if (e instanceof ApiRequestError && e.status === 409)
      queryClient.invalidateQueries({ queryKey: ['presets', 'name-available'] });
  };

  const { mutate, isPending } = useMutation({
    // `clip`: the one it opens with as sent
    mutationFn: ({ body }: { body: SavePresetRequest; clip: PresetClip | null }) => savePreset(body),
    onSuccess: (result, { body, clip }) => {
      // the sound saved before keeps its clip and its info
      const clipKept = !!body.clipId && result.clipId !== body.clipId;
      setSavedResult({
        id: result.id,
        message: savedMessage(result, clipKept, body.private === true),
        isPrivate: result.private === true,
      });
      // (a sound saved before is as it was: its clip, its info; the answer of the server tells it)
      if (result.existed) return setSaved(result);
      const written = writtenOf(body.data, clip);
      setSaved({ ...result, written, dataFeatures: presetFeatures(written.data) });
    },
    onError: onSaveError,
    // the token is single use
    onSettled: () => {
      setToken(null);
      setCaptchaError(null);
      turnstile.current?.reset();
    },
  });

  // `before`: the info it had (null: not known), the counts of the categories again where it moved; `clip`: the one
  // it opens with as sent
  const overwriteMutation = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: UpdatePresetRequest;
      before: PresetInfo | null;
      clip: PresetClip | null;
    }) => updatePreset(id, body),
    onSuccess: (result, { body, before, clip }) => {
      setSavedResult({
        id: result.id,
        message: `“${result.name}” has been updated.`,
        isPrivate: editable?.isPrivate ?? false,
      });
      // (what its sound does as the server works it out; who sees it as it did: an overwrite keeps it)
      const written = writtenOf(body.data, clip);
      const saved = {
        ...result,
        ...(editable?.isPrivate && { private: true }),
        written,
        dataFeatures: presetFeatures(written.data),
      };
      setSaved(saved);
      // its rows in the lists of the browser and its card: an Edit info of one starts from what it has now
      patchListedSave(queryClient, saved, before);
    },
    onError: onSaveError,
  });

  const busy = isPending || overwriteMutation.isPending || clipSaving.busy;
  const canSave = validName && !nameTaken && !isOwnName && token !== null && info !== null;
  const canOverwrite = validName && !overwriteTaken && editable !== null && info !== null;
  // the preset sent with the clip it opens with (null: none): the clip of the track, saved first unless it is so
  // already; its save failed (a toast told why): the preset isn't sent
  // (a new clip takes the visibility of the preset)
  const sendWithClip = async (isPrivate: boolean, send: (clip: PresetClip | null) => void) => {
    if (!attach) return send(null);
    const saved = await clipSaving.persist('save', { isPrivate });
    if (saved) send({ id: saved.id, clip: saved.clip });
  };
  const save = () => {
    if (!canSave || busy) return;
    sendWithClip(newPrivate, (clip) =>
      mutate({
        body: {
          name,
          data: getSnapshot(),
          turnstileToken: token,
          clipId: clip?.id ?? null,
          info: info ?? undefined,
          ...(newPrivate && { private: true }),
        },
        clip,
      })
    );
  };
  // (an info not known, not changed: the one of the preset stays)
  const overwrite = () => {
    if (!canOverwrite || busy) return;
    const { id, editToken, isPrivate } = editable;
    const sent =
      infoKnown.current || categoryChosen.current || draft.tags.length > 0 || draft.description.trim()
        ? info
        : undefined;
    const before = $currentInfo.value;
    sendWithClip(isPrivate, (clip) =>
      overwriteMutation.mutate({
        id,
        body: {
          name,
          data: getSnapshot(),
          ...(editToken && { editToken }),
          clipId: clip?.id ?? null,
          info: sent,
        },
        before,
        clip,
      })
    );
  };
  // the preset (of this browser) opens with a clip: what Save does to it
  const hadClip = editable?.clipId !== undefined;

  // the key of a save: its icon on the main one (Save), a spinner in its place while it saves
  const saveIcon = (main: boolean, loading: boolean) =>
    loading ? <LoadingOutlined /> : main ? <AiOutlineSave /> : null;
  const newMain = !editable;
  const newLoading = isPending || (!editable && clipSaving.busy);

  return (
    <Dialog title='Save preset' open={open} onCancel={onClose} width={520} destroyOnHidden>
      {!ready && ownLoading ? (
        <>
          <DialogIntro>
            <LoadingOutlined /> Loading your presets…
          </DialogIntro>
          <Bar>
            <Spacer />
            <Key onClick={onClose}>Cancel</Key>
          </Bar>
        </>
      ) : saved ? (
        <>
          <DialogIntro>{saved.message}</DialogIntro>
          <DialogScreen>
            <Field>
              <Input variant='borderless' value={presetUrl(saved.id)} readOnly aria-label='Preset link' />
              <Key onClick={() => sharePreset(saved.id, saved.isPrivate ? PRIVATE_PRESET_SHARED : undefined)}>
                Copy link
              </Key>
            </Field>
          </DialogScreen>
          <Bar>
            <Spacer />
            <Key onClick={onClose}>Done</Key>
          </Bar>
        </>
      ) : (
        <>
          <DialogIntro>
            {editable
              ? `Save overwrites “${editable.name}”, its links will play the updated sound. Save as new keeps it unchanged.`
              : signedIn
                ? 'A new preset will be saved to your profile and kept for good. You can change who sees it later in Mine.'
                : 'A new preset will be created. You can overwrite it later from this browser.'}
          </DialogIntro>
          <DrawnTablesNote />
          {!signedIn && !editable && (
            <GuestBlock
              icon={<AiOutlineGlobal aria-hidden />}
              title='Public, deleted after 90 days'
              text='Anyone can find it in the browser and open its link. Unless it finds listeners, it is deleted 90 days after you last save or open it.'
              invite='Sign in to save it to your profile: kept for good, private or public.'
            />
          )}
          <DialogScreen>
            <Field className={anyTaken ? 'error' : undefined}>
              <Input
                variant='borderless'
                autoFocus
                placeholder='Preset name'
                maxLength={PRESET_NAME_MAX_LENGTH}
                showCount
                value={name}
                onChange={(e) => setName(e.target.value)}
                onPressEnter={editable ? overwrite : save}
                status={anyTaken ? 'error' : undefined}
              />
            </Field>
            {signedIn && (
              <VisibilityTiles
                value={visibility}
                onChange={setVisibility}
                lines={VISIBILITY_LINES}
                note={nameNote(visibility, editable !== null)}
              />
            )}
            {label !== null && (
              <ClipRow>
                <Checkbox checked={withClip} onChange={(e) => setWithClip(e.target.checked)}>
                  <ClipName>Default clip: {label}</ClipName>
                </Checkbox>
                {attach && (clipId === null || clipDirty) && (
                  <Details>
                    The clip is saved too, the preset opens with it.{' '}
                    {signedIn
                      ? `${(editable ? editable.isPrivate : newPrivate) ? 'Private' : 'Public'} as the preset is.`
                      : 'It is public and kept as long as the preset.'}
                  </Details>
                )}
                {hadClip && !attach && <Details>Save leaves the preset without a clip.</Details>}
                {hadClip && attach && clipId !== editable?.clipId && (
                  <Details>Save replaces the clip the preset opens with.</Details>
                )}
              </ClipRow>
            )}
            {label === null && hadClip && <Note>Save leaves the preset without a clip.</Note>}
            <InfoFields draft={draft} onChange={changeDraft} />
          </DialogScreen>
          {anyTaken && <ErrorText>Name is already taken</ErrorText>}
          {captchaError && <ErrorText>{captchaError}</ErrorText>}
          {clipSaving.captcha}
          <Turnstile
            ref={turnstile}
            siteKey={TURNSTILE_SITE_KEY}
            // shown only when the visitor has to interact (managed widget), invisible widgets never show up
            options={{ appearance: 'interaction-only' }}
            onSuccess={(value) => {
              setCaptchaError(null);
              setToken(value);
            }}
            onExpire={() => setToken(null)}
            onError={(code) => {
              setToken(null);
              setCaptchaError(captchaErrorMessage(String(code)));
            }}
            onUnsupported={() => setCaptchaError('Captcha is not supported by this browser.')}
          />
          <Bar>
            <Spacer />
            <Key onClick={onClose}>Cancel</Key>
            {captchaError ? (
              <Key
                onClick={() => {
                  setCaptchaError(null);
                  turnstile.current?.reset();
                }}
              >
                Retry
              </Key>
            ) : (
              <Tooltip title={isOwnName ? 'Choose a new name' : undefined}>
                <TipWrap>
                  <Key onClick={save} disabled={!canSave || overwriteMutation.isPending}>
                    {saveIcon(newMain, newLoading)}
                    {token
                      ? editable
                        ? 'Save as new'
                        : signedIn
                          ? `Save ${visibility}`
                          : 'Save'
                      : 'Checking...'}
                  </Key>
                </TipWrap>
              </Tooltip>
            )}
            {editable && (
              <Key onClick={overwrite} disabled={!canOverwrite || isPending}>
                {saveIcon(true, overwriteMutation.isPending || clipSaving.busy)}
                Save
              </Key>
            )}
          </Bar>
        </>
      )}
    </Dialog>
  );
};
