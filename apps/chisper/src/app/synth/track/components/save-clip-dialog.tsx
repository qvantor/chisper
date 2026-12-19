import React from 'react';
import { styled } from 'styled-components';
import { Input } from 'antd';
import { AiOutlineLink, AiOutlineSave } from 'react-icons/ai';
import { CLIP_NAME_MAX_LENGTH, MACROS } from '@chisper/preset-schema';
import { text12, theme } from '@chisper/ui-kit';
import { useSignedIn } from '../../../account/hooks/use-signed-in';
import { Bar, Dialog, DialogIntro, DialogScreen, Key, ScreenHead, Spacer } from '../../../common/components';
import { counted } from '../../../presets/components/browser-parts';
import { barsOf } from '../../../presets/components/clip-notes';
import { GuestBlock, Visibility, VisibilityTiles } from '../../../presets/components/visibility';
import { useTrack } from '../modules/track';

const { colors } = theme;

// what the Save clip window chose for a new link: its name, who sees it
export interface ClipChoice {
  name: string;
  isPrivate: boolean;
}

const Field = styled(ScreenHead)`
  padding: 2px 3px 2px 0;
`;

const Summary = styled.div`
  ${text12};
  padding: 8px 11px;
  line-height: 16px;
  color: ${colors.primaryDarkHighContrast};
`;

// 4 bars · 26 notes · a line of MACRO 1
const summaryOf = (bars: number, notes: number, lines: number[]) =>
  [
    counted(bars, 'bar', 'bars'),
    counted(notes, 'note', 'notes'),
    ...(lines.length === 1 ? [`a line of MACRO ${lines[0]}`] : []),
    ...(lines.length > 1 ? [`lines of MACRO ${lines.join(', ')}`] : []),
  ].join(' · ');

const VISIBILITY_LINES: Record<Visibility, string> = {
  private: 'Only you can open it. Its link opens only for you.',
  public: 'Anyone with its link can open it.',
};

// the first save of a clip (a new link): its name and, signed in, who sees it (a guest's is public and deleted after
// 180 days); later saves update the same link without it
export const SaveClipDialog = ({
  open,
  onAnswer,
}: {
  open: boolean;
  onAnswer: (choice: ClipChoice | null) => void;
}) => {
  const [{ $clip }] = useTrack();
  const signedIn = useSignedIn();
  const [name, setName] = React.useState('');
  const [visibility, setVisibility] = React.useState<Visibility>('public');

  React.useEffect(() => {
    if (!open) return;
    setName($clip.value.name ?? '');
    setVisibility('public');
  }, [open, $clip]);

  const clip = $clip.value;
  const lines = MACROS.flatMap((id, k) => ((clip.auto?.[id]?.points.length ?? 0) > 0 ? [k + 1] : []));
  const save = () => onAnswer({ name: name.trim(), isPrivate: signedIn && visibility === 'private' });

  return (
    <Dialog title='Save clip' open={open} onCancel={() => onAnswer(null)} width={460} destroyOnHidden>
      <DialogIntro>
        {signedIn
          ? 'Save gives the clip a link and keeps it in your profile. Later saves update the same link.'
          : 'Save gives the clip a link, Share copies it. Later saves update the same link.'}
      </DialogIntro>
      {!signedIn && (
        <GuestBlock
          icon={<AiOutlineLink aria-hidden />}
          title='Public link, deleted after 180 days'
          text='Anyone with the link can open the clip. It is deleted 180 days after you last save or open it, unless a preset opens with it.'
          invite='Sign in to keep your clips in your profile, private or public.'
        />
      )}
      <DialogScreen>
        <Field>
          <Input
            variant='borderless'
            autoFocus
            placeholder='Clip name'
            aria-label='Clip name'
            maxLength={CLIP_NAME_MAX_LENGTH}
            showCount
            value={name}
            onChange={(e) => setName(e.target.value)}
            onPressEnter={save}
          />
        </Field>
        {signedIn && (
          <VisibilityTiles
            value={visibility}
            onChange={setVisibility}
            lines={VISIBILITY_LINES}
            publicIcon={<AiOutlineLink aria-hidden />}
          />
        )}
        <Summary>{summaryOf(barsOf(clip.length), clip.notes.length, lines)}</Summary>
      </DialogScreen>
      <Bar>
        <Spacer />
        <Key onClick={() => onAnswer(null)}>Cancel</Key>
        <Key onClick={save}>
          <AiOutlineSave />
          Save
        </Key>
      </Bar>
    </Dialog>
  );
};
