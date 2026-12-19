import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { Input, Tooltip } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { AiOutlineDelete, AiOutlineSave, AiOutlineWarning } from 'react-icons/ai';
import { InfiniteData, QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  nameKey,
  OwnPresetItem,
  Preset,
  PRESET_NAME_MAX_LENGTH,
  PresetInfo,
  PresetListItem,
  PresetsPage,
  UpdatePresetInfoRequest,
} from '@chisper/preset-schema';
import { text12, theme } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { featureUsed } from '../../common/services/analytics';
import {
  Bar,
  Dialog,
  DialogIntro,
  DialogScreen,
  Key,
  SCREEN_LINE,
  ScreenHead,
  Spacer,
  TipWrap,
} from '../../common/components';
import { SavedPreset, savedFeatures, savedRow, usePresets, withRow } from '../modules/presets';
import { useNameAvailable, useTypedName } from '../hooks/use-name-check';
import { infoOf } from '../hooks/use-preset-browser';
import { getEditToken, updatePresetInfo } from '../services';
import { counted, shortDate } from './browser-parts';
import { draftOf, EMPTY_DRAFT, InfoDraft, InfoFields, infoOfDraft } from './info-fields';
import type { OwnActions } from './own-dialogs';
import { isDeletable, privateCost, refreshPresetLists, UNDELETABLE } from './own-dialogs';
import { Visibility, visibilityOf, VisibilityTiles } from './visibility';

const { colors } = theme;

// a preset whose info is edited: a row of a list, or the one opened (its info as it is known)
export type EditedPreset = Pick<PresetListItem, 'id' | 'name'> & PresetInfo;

// a preset changed (Edit info, an overwrite) in its rows of the lists of the browser loaded (asked for again, the CDN
// would give them as they were a while)
const patchRows = (
  queryClient: QueryClient,
  id: string,
  change: (item: PresetListItem) => PresetListItem
) => {
  const patch = (items?: PresetListItem[]) => items && withRow(items, id, change);
  queryClient.setQueriesData<PresetListItem[]>({ queryKey: ['presets', 'top'] }, patch);
  queryClient.setQueriesData<PresetListItem[]>({ queryKey: ['presets', 'ids'] }, patch);
  queryClient.setQueriesData<InfiniteData<PresetsPage>>(
    { queryKey: ['presets', 'list'] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({ ...page, items: withRow(page.items, id, change) })),
      }
  );
};

// the counts of the categories again where a preset moved from `before` (null: not known)
const recount = (queryClient: QueryClient, info: PresetInfo, before: PresetInfo | null) => {
  if (before?.category !== info.category || before?.subcategory !== info.subcategory)
    queryClient.invalidateQueries({ queryKey: ['presets', 'counts'] });
};

// the new info of a preset (Edit info) in its rows
export const patchListedInfo = (
  queryClient: QueryClient,
  id: string,
  info: PresetInfo,
  before: PresetInfo | null
) => {
  patchRows(queryClient, id, (item) => ({ ...item, ...info }));
  recount(queryClient, info, before);
};

// a preset overwritten (its name, info, clip and what its data does) in its rows and in the answer the card has of it
export const patchListedSave = (
  queryClient: QueryClient,
  saved: SavedPreset & { info: PresetInfo },
  before: PresetInfo | null
) => {
  patchRows(queryClient, saved.id, (item) => savedRow(item, saved));
  queryClient.setQueriesData<Preset>(
    { queryKey: ['presets', 'preset', saved.id] },
    (preset) =>
      preset && {
        ...preset,
        name: saved.name,
        info: saved.info,
        features: savedFeatures(preset.features, saved),
      }
  );
  recount(queryClient, saved.info, before);
};

interface Props {
  // the preset whose info is edited (null: closed)
  preset: EditedPreset | null;
  onClose: () => void;
  // what Mine does with own presets of an account (Delete)
  own?: OwnActions;
}

const Field = styled(ScreenHead)`
  padding: 2px 3px 2px 0;

  &.error {
    border-bottom-color: ${colors.red};
  }
`;

// what its name has to differ from, red where it can't be saved
const Rule = styled.div`
  ${text12};
  flex: none;
  padding: 6px 11px;
  line-height: 16px;
  border-bottom: ${SCREEN_LINE};
  color: ${colors.primaryDarkHighContrast};

  &.error {
    color: ${colors.red};
  }
`;

// what WHO SEES IT means for it, in a box; orange where Private costs listeners or a pack
const VisibilityNote = styled.div`
  ${text12};
  display: flex;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  line-height: 17px;
  color: ${hexToRgba(colors.white, 0.72)};

  &.warning {
    border-color: ${hexToRgba(colors.fifthAccent, 0.45)};
    background: ${hexToRgba(colors.fifthAccent, 0.08)};
    color: ${hexToRgba(colors.white, 0.85)};
  }

  svg {
    flex: none;
    margin-top: 1px;
    font-size: 15px;
    color: ${colors.fifthAccent};
  }
`;

// when it was saved, its listeners, its clip: the last row of the screen
const Footer = styled.div`
  ${text12};
  flex: none;
  display: flex;
  align-items: center;
  min-height: 30px;
  padding: 0 11px;
  border-top: ${SCREEN_LINE};
  color: ${colors.primaryDarkHighContrast};
`;

const OWN_VISIBILITY_LINES: Record<Visibility, string> = {
  private: 'Only you can open it.',
  public: 'In the browser for everyone.',
};

// what WHO SEES IT says of an own preset
const visibilityNotes = (preset: OwnPresetItem): Record<Visibility, string> => {
  const listened = preset.uniqueUsers > 0;
  const pack = preset.pack ? `, it is in the pack “${preset.pack.name}”` : '';
  return {
    private:
      'Only you can open it: in Mine, and by its link while you are signed in. Its link shows “not found” to anyone else.',
    public:
      listened || pack
        ? `In the browser for everyone: ${counted(preset.uniqueUsers, 'person', 'people')} listened to it${pack}.`
        : 'In the browser for everyone. Its link plays for anyone.',
  };
};

// what making a public preset private costs (null: nothing)
const privateWarning = (preset: OwnPresetItem) => {
  const cost = privateCost([preset]);
  if (!cost) return null;
  const pack = preset.pack ? ` and the pack “${preset.pack.name}”` : '';
  return `${cost} Private, it leaves the browser, the Favorites and Recent of others${pack}, as a deleted preset does. Public again, it comes back as it was.`;
};

// Edit info of an own preset of the account signed in: its name, category, tags, description and who sees it; Delete
const OwnInfoDialog = ({
  preset,
  own,
  onClose,
}: {
  preset: OwnPresetItem;
  own?: OwnActions;
  onClose: () => void;
}) => {
  const [, { setInfo, changeOwn }] = usePresets();
  const queryClient = useQueryClient();
  const [draft, setDraft] = React.useState<InfoDraft>(() => draftOf(preset));
  const [name, setName] = React.useState(preset.name);
  const [visibility, setVisibility] = React.useState<Visibility>(visibilityOf(preset.private));
  const isPrivate = visibility === 'private';

  const info = infoOfDraft(draft);
  const typed = useTypedName(name);
  const { valid } = typed;
  const renamed = typed.key !== nameKey(preset.name);
  // (its own name is free for it, but not public where a public preset has it: the server tells, of a name kept too
  // where it is made public)
  const checked = renamed || (preset.private && !isPrivate);
  const available = useNameAvailable(typed, isPrivate, valid && checked, preset.id);
  const taken = checked && available === false;
  const error = !valid
    ? 'A name is needed.'
    : taken
      ? isPrivate
        ? 'Taken by one of your presets.'
        : 'Taken by a public preset. A private one only has to differ from your presets.'
      : null;
  const rule =
    error ??
    (isPrivate
      ? 'Its name only has to differ from your other presets.'
      : 'Its name has to differ from every public preset.');

  const { mutate, isPending } = useMutation({
    mutationFn: (body: UpdatePresetInfoRequest) => updatePresetInfo(preset.id, body),
    onSuccess: (answer) => {
      if (answer.private !== preset.private)
        featureUsed('preset', answer.private ? 'make_private' : 'make_public');
      setInfo(answer.id, answer.info);
      changeOwn(answer.id, { ...answer.info, name: answer.name, private: answer.private }, answer.clips);
      patchListedInfo(queryClient, answer.id, answer.info, preset);
      if (answer.name !== preset.name || answer.private !== preset.private) refreshPresetLists(queryClient);
      toast.success(`The info of “${answer.name}” has been saved`);
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Saving failed'),
  });
  const canSave = info !== null && valid && !taken && !isPending;
  const save = () => {
    if (!canSave) return;
    mutate({
      info,
      ...(name.trim() !== preset.name && { name: name.trim() }),
      ...(isPrivate !== preset.private && { private: isPrivate }),
    });
  };
  const warning = !preset.private && isPrivate ? privateWarning(preset) : null;
  const footer = [
    `Saved ${shortDate(preset.savedAt)}`,
    ...(preset.private ? [] : [counted(preset.uniqueUsers, 'listener', 'listeners')]),
    ...(preset.features.includes('clip') ? ['Opens with a clip'] : []),
  ].join(' · ');

  return (
    <Dialog title='Edit info' open onCancel={onClose} width={520} destroyOnHidden>
      <DialogIntro>
        What “{preset.name}” is, what it is called and who sees it. Its sound stays: Save in the synth
        overwrites it.
      </DialogIntro>
      <DialogScreen>
        <Field className={error ? 'error' : undefined}>
          <Input
            variant='borderless'
            placeholder='Preset name'
            aria-label='Preset name'
            maxLength={PRESET_NAME_MAX_LENGTH}
            showCount
            value={name}
            onChange={(e) => setName(e.target.value)}
            status={error ? 'error' : undefined}
          />
        </Field>
        <Rule className={error ? 'error' : undefined} role={error ? 'alert' : undefined}>
          {rule}
        </Rule>
        <VisibilityTiles
          value={visibility}
          onChange={setVisibility}
          lines={OWN_VISIBILITY_LINES}
          note={
            warning ? (
              <VisibilityNote className='warning' role='note'>
                <AiOutlineWarning aria-hidden />
                <span>{warning}</span>
              </VisibilityNote>
            ) : (
              <VisibilityNote role='status'>{visibilityNotes(preset)[visibility]}</VisibilityNote>
            )
          }
        />
        <InfoFields draft={draft} onChange={setDraft} />
        <Footer>{footer}</Footer>
      </DialogScreen>
      <Bar>
        {own && (
          <Tooltip title={isDeletable(preset) ? undefined : UNDELETABLE}>
            <TipWrap>
              <Key disabled={!isDeletable(preset)} onClick={() => own.remove([preset], onClose)}>
                <AiOutlineDelete />
                Delete
              </Key>
            </TipWrap>
          </Tooltip>
        )}
        <Spacer />
        <Key onClick={onClose}>Cancel</Key>
        <Key className='confirm' onClick={save} disabled={!canSave}>
          {isPending ? <LoadingOutlined /> : <AiOutlineSave />}
          Save
        </Key>
      </Bar>
    </Dialog>
  );
};

// Edit info of a preset saved from this browser: its category, tags and description, its sound and name as they are
// (the dirty state of the synth doesn't see it); of an own preset of the account signed in its name and who sees it too
export const InfoDialog = ({ preset, onClose, own }: Props) => {
  const [{ $own }] = usePresets();
  // (of an account signed in alone)
  const ownList = useBehaviorSubject($own);
  const owned = preset ? ownList?.find(({ id }) => id === preset.id) : undefined;
  return preset && owned ? (
    // (the info as the browser knows it last)
    <OwnInfoDialog key={owned.id} preset={{ ...owned, ...infoOf(preset) }} own={own} onClose={onClose} />
  ) : (
    <TokenInfoDialog preset={preset} onClose={onClose} />
  );
};

const TokenInfoDialog = ({ preset, onClose }: Props) => {
  const [, { setInfo }] = usePresets();
  const queryClient = useQueryClient();
  const [draft, setDraft] = React.useState<InfoDraft>(EMPTY_DRAFT);

  React.useEffect(() => {
    if (preset) setDraft(draftOf(preset));
  }, [preset]);

  const info = infoOfDraft(draft);
  const { mutate, isPending } = useMutation({
    // (none: a preset an account took from this browser, its own presets not loaded yet: by the session)
    mutationFn: ({ id, info }: { id: string; info: PresetInfo }) => {
      const editToken = getEditToken(id);
      return updatePresetInfo(id, { ...(editToken && { editToken }), info });
    },
    onSuccess: ({ id, info }) => {
      setInfo(id, info);
      patchListedInfo(queryClient, id, info, preset);
      toast.success(`The info of “${preset?.name}” has been saved`);
      onClose();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Saving failed'),
  });
  const save = () => {
    if (preset && info && !isPending) mutate({ id: preset.id, info });
  };

  return (
    <Dialog title='Edit info' open={preset !== null} onCancel={onClose} width={480} destroyOnHidden>
      <DialogIntro>
        What “{preset?.name}” is and sounds like: its category, tags and description. Its sound and name stay.
      </DialogIntro>
      <DialogScreen>
        <InfoFields draft={draft} onChange={setDraft} />
      </DialogScreen>
      <Bar>
        <Spacer />
        <Key onClick={onClose}>Cancel</Key>
        <Key onClick={save} disabled={!info || isPending}>
          {isPending ? <LoadingOutlined /> : <AiOutlineSave />}
          Save
        </Key>
      </Bar>
    </Dialog>
  );
};
