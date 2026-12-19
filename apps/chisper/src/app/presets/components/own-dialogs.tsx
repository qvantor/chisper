import React from 'react';
import { styled } from 'styled-components';
import { Input } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  AiOutlineCheck,
  AiOutlineDelete,
  AiOutlineExclamationCircle,
  AiOutlineEyeInvisible,
  AiOutlineGlobal,
  AiOutlineLink,
  AiOutlineLock,
  AiOutlineStar,
  AiOutlineUndo,
} from 'react-icons/ai';
import { MdOutlineInventory2 } from 'react-icons/md';
import hexToRgba from 'hex-to-rgba';
import { OwnPresetItem, PRESET_NAME_MAX_LENGTH } from '@chisper/preset-schema';
import { text12, textBold12, theme } from '@chisper/ui-kit';
import { featureUsed } from '../../common/services/analytics';
import {
  Bar,
  DANGER,
  Dialog,
  DialogScreen,
  Key,
  SCREEN_LINE,
  ScreenHead,
  Spacer,
} from '../../common/components';
import { usePresets } from '../modules/presets';
import { useNameAvailable, useTypedName } from '../hooks/use-name-check';
import { updatePresetInfo } from '../services';
import { counted } from './browser-parts';

const { colors } = theme;

// the lists of every preset, the counts and those of ids as the server has them now (a preset renamed, made private or
// public, deleted)
export const refreshPresetLists = (queryClient: QueryClient) => {
  for (const list of ['list', 'counts', 'ids', 'top'])
    queryClient.invalidateQueries({ queryKey: ['presets', list] });
};

// the presets of a choice as a dialog names them: “Name”, or N presets
const subjectOf = (items: readonly OwnPresetItem[]) =>
  items.length === 1 ? `“${items[0].name}”` : counted(items.length, 'preset', 'presets');

// why making them private costs something: their listeners, a pack (null: nothing)
export const privateCost = (items: readonly OwnPresetItem[]) => {
  const listeners = items.reduce((sum, item) => sum + item.uniqueUsers, 0);
  const them = items.length === 1 ? 'it' : 'them';
  if (listeners > 0) return `${counted(listeners, 'person', 'people')} listened to ${them}.`;
  if (items.some((item) => item.pack)) return items.length === 1 ? 'It is in a pack.' : 'Some are in a pack.';
  return null;
};

// what a dialog asks, on its light: its question, a line under it
const Head = styled.div`
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 6px 2px;
`;

const Question = styled.h2`
  margin: 0;
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  color: ${colors.primaryDark};
`;

const Line = styled.p`
  ${text12};
  margin: 0;
  line-height: 17px;
  color: ${hexToRgba(colors.primaryDarkMediumContrast, 0.78)};
`;

export const DialogQuestion = ({ title, children }: React.PropsWithChildren<{ title: React.ReactNode }>) => (
  <Head>
    <Question>{title}</Question>
    {children && <Line>{children}</Line>}
  </Head>
);

// what a change does, a line each with its icon; the last one apart (what undoes it)
const List = styled.ul`
  ${text12};
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 0;
  padding: 11px 12px;
  list-style: none;
  line-height: 16px;
  color: ${hexToRgba(colors.white, 0.85)};

  li {
    display: flex;
    gap: 9px;
  }

  svg {
    flex: none;
    margin-top: 1px;
    font-size: 14px;
    color: ${colors.primaryDarkHighContrast};
  }

  li.undo {
    padding-top: 9px;
    border-top: ${SCREEN_LINE};
  }

  li.undo svg {
    color: ${colors.accent};
  }
`;

const Field = styled(ScreenHead)`
  padding: 2px 3px 2px 0;

  &.error {
    border-bottom-color: ${colors.red};
  }
`;

const Status = styled.div`
  ${textBold12};
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 11px;
  color: ${colors.primaryDarkHighContrast};

  &.free {
    color: ${colors.accent};
  }

  &.error {
    color: ${DANGER};
  }

  svg {
    flex: none;
    font-size: 13px;
  }
`;

// Make private of presets with listeners or in a pack: what it costs, asked first
const MakePrivateDialog = ({
  items,
  busy,
  onConfirm,
  onCancel,
}: {
  items: OwnPresetItem[] | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const shown = items ?? [];
  const packs = [...new Set(shown.flatMap((item) => (item.pack ? [item.pack.name] : [])))];
  return (
    <Dialog title='Make private' open={items !== null} onCancel={onCancel} width={460} destroyOnHidden>
      <DialogQuestion title={<>Make {subjectOf(shown)} private?</>}>{privateCost(shown)}</DialogQuestion>
      <DialogScreen>
        <List>
          <li>
            <AiOutlineEyeInvisible aria-hidden />
            Leaves the browser: no one else can find it or play it.
          </li>
          <li>
            <AiOutlineLink aria-hidden />
            Its link and the link of its clip open for no one but you.
          </li>
          <li>
            <AiOutlineStar aria-hidden />
            Leaves the Favorites and Recent of others, as a deleted preset does.
          </li>
          {packs.map((pack) => (
            <li key={pack}>
              <MdOutlineInventory2 aria-hidden />
              Leaves the pack “{pack}”.
            </li>
          ))}
          <li className='undo'>
            <AiOutlineUndo aria-hidden />
            Make it public again and it comes back as it was, its listeners too.
          </li>
        </List>
      </DialogScreen>
      <Bar>
        <Spacer />
        <Key onClick={onCancel}>Cancel</Key>
        <Key className='confirm' onClick={onConfirm} disabled={busy}>
          {busy ? <LoadingOutlined /> : <AiOutlineLock />}
          Make private
        </Key>
      </Bar>
    </Dialog>
  );
};

// Make public of a preset whose name a public preset has: a new name first
const MakePublicRename = ({
  item,
  busy,
  onConfirm,
  onCancel,
}: {
  item: OwnPresetItem | null;
  busy: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) => {
  const [name, setName] = React.useState('');
  React.useEffect(() => {
    if (item) setName(item.name);
  }, [item]);
  const typed = useTypedName(name);
  const { valid } = typed;
  const available = useNameAvailable(typed, false, item !== null && valid);
  const known = available !== undefined;
  const free = available === true;
  const status = !valid
    ? 'A name is needed'
    : !known
      ? ''
      : free
        ? 'Free for a public preset'
        : 'Taken by a public preset';
  const confirm = () => {
    if (free && !busy) onConfirm(name.trim());
  };
  const error = !valid || (known && !free);
  return (
    <Dialog title='Make public' open={item !== null} onCancel={onCancel} width={460} destroyOnHidden>
      <DialogQuestion title='A new name to make it public'>
        A public preset is already called “{item?.name}”. Public names are unique; a private one only has to
        differ from your other presets.
      </DialogQuestion>
      <DialogScreen>
        <Field className={error ? 'error' : undefined}>
          <Input
            variant='borderless'
            autoFocus
            placeholder='Preset name'
            aria-label='Preset name'
            maxLength={PRESET_NAME_MAX_LENGTH}
            showCount
            value={name}
            onChange={(e) => setName(e.target.value)}
            onPressEnter={confirm}
          />
        </Field>
        <Status className={error ? 'error' : free ? 'free' : undefined} role='status'>
          {error && <AiOutlineExclamationCircle aria-hidden />}
          {!error && free && <AiOutlineCheck aria-hidden />}
          {status}
        </Status>
      </DialogScreen>
      <Bar>
        <Spacer />
        <Key onClick={onCancel}>Cancel</Key>
        <Key className='confirm' onClick={confirm} disabled={!free || busy}>
          {busy ? <LoadingOutlined /> : <AiOutlineGlobal />}
          Make public
        </Key>
      </Bar>
    </Dialog>
  );
};

// Delete of own presets: asked first
const DeleteDialog = ({
  items,
  busy,
  onConfirm,
  onCancel,
}: {
  items: OwnPresetItem[] | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) => (
  <Dialog title='Delete' open={items !== null} onCancel={onCancel} width={460} destroyOnHidden>
    <DialogQuestion title={<>Delete {subjectOf(items ?? [])}?</>}>
      Its link stops playing for everyone and it leaves the browser. Its clip goes too, unless another preset
      opens with it. A deleted preset can’t be brought back.
    </DialogQuestion>
    <Bar>
      <Spacer />
      <Key onClick={onCancel}>Cancel</Key>
      <Key className='confirm' onClick={onConfirm} disabled={busy}>
        {busy ? <LoadingOutlined /> : <AiOutlineDelete />}
        Delete
      </Key>
    </Bar>
  </Dialog>
);

// an own preset its account may delete: not one of the synth nor one a row of a pack plays (the pages of the site have
// it; the server leaves it too)
export const isDeletable = (item: OwnPresetItem) => !item.factory && item.pack === null;
// why one may not
export const UNDELETABLE = 'Of the synth or of a pack: it stays';

export interface OwnActions {
  // own presets made private (asked first where they have listeners or a pack) or public (one of a name a public
  // preset has asks for another name)
  setVisibility: (items: OwnPresetItem[], isPrivate: boolean) => void;
  // own presets deleted (asked first; those of the synth or of a pack stay, none such: nothing); `done` after
  remove: (items: OwnPresetItem[], done?: () => void) => void;
  // the dialogs they ask in
  dialogs: React.ReactNode;
}

// what Mine does with own presets of an account, and the dialogs it asks in
export const useOwnActions = (): OwnActions => {
  const [, { setVisibility: changeVisibility, deleteOwn, changeOwn }] = usePresets();
  const queryClient = useQueryClient();
  const [confirmPrivate, setConfirmPrivate] = React.useState<OwnPresetItem[] | null>(null);
  const [renaming, setRenaming] = React.useState<OwnPresetItem[]>([]);
  const [deleting, setDeleting] = React.useState<{ items: OwnPresetItem[]; done?: () => void } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const refresh = React.useCallback(() => refreshPresetLists(queryClient), [queryClient]);

  const run = React.useCallback(async <T,>(request: () => Promise<T>) => {
    setBusy(true);
    try {
      return await request();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Something went wrong, try again');
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const apply = React.useCallback(
    async (items: OwnPresetItem[], isPrivate: boolean) => {
      const answer = await run(() =>
        changeVisibility(
          items.map(({ id }) => id),
          isPrivate
        )
      );
      if (!answer) return;
      refresh();
      if (answer.duplicate.length > 0)
        toast.error(
          `${counted(answer.duplicate.length, 'preset stays', 'presets stay')} private: a public preset has the same sound`
        );
      setRenaming(items.filter(({ id }) => answer.taken.includes(id)));
    },
    [changeVisibility, refresh, run]
  );

  const setVisibility = React.useCallback(
    (items: OwnPresetItem[], isPrivate: boolean) => {
      const changing = items.filter((item) => item.private !== isPrivate);
      if (changing.length === 0) return;
      if (isPrivate && privateCost(changing) !== null) setConfirmPrivate(changing);
      else void apply(changing, isPrivate);
    },
    [apply]
  );

  const rename = async (name: string) => {
    const [item, ...rest] = renaming;
    const answer = await run(() => updatePresetInfo(item.id, { name, private: false }));
    if (!answer) return;
    featureUsed('preset', 'make_public');
    changeOwn(item.id, { name: answer.name, private: answer.private }, answer.clips);
    refresh();
    setRenaming(rest);
  };

  const remove = React.useCallback((items: OwnPresetItem[], done?: () => void) => {
    const deletable = items.filter(isDeletable);
    if (deletable.length > 0) setDeleting({ items: deletable, done });
  }, []);

  const dialogs = (
    <>
      <MakePrivateDialog
        items={confirmPrivate}
        busy={busy}
        onCancel={() => setConfirmPrivate(null)}
        onConfirm={async () => {
          if (!confirmPrivate) return;
          await apply(confirmPrivate, true);
          setConfirmPrivate(null);
        }}
      />
      <MakePublicRename
        item={renaming[0] ?? null}
        busy={busy}
        onCancel={() => setRenaming((rest) => rest.slice(1))}
        onConfirm={rename}
      />
      <DeleteDialog
        items={deleting?.items ?? null}
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          const deleted = await run(() => deleteOwn(deleting.items.map(({ id }) => id)));
          setDeleting(null);
          if (!deleted) return;
          refresh();
          const left = deleting.items.length - deleted.length;
          if (left > 0)
            toast.error(`${counted(left, 'preset stays', 'presets stay')}: in a pack, or of the synth`);
          deleting.done?.();
        }}
      />
    </>
  );

  return { setVisibility, remove, dialogs };
};
