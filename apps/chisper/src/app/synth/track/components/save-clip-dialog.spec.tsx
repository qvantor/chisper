import { fireEvent, render, screen, within } from '@testing-library/react';
import { CLIP_BAR } from '@chisper/preset-schema';
import { AccountContext } from '../../../account/modules/account';
import { fakeAccount, fakeTrack } from '../../../../test-utils/models';
import { TrackContext } from '../modules/track';
import { SaveClipDialog } from './save-clip-dialog';

const user = { email: 'a@b.c', name: null, method: 'email' as const };

// the window over a track of a clip of 2 bars, 2 notes and a line of MACRO 1, of an account or a guest
const renderDialog = (signedIn: boolean) => {
  const track = fakeTrack();
  track[0].$clip.next({
    bpm: 120,
    length: 2 * CLIP_BAR,
    notes: [
      [0, 480, 60, 100],
      [480, 480, 62, 100],
    ],
    name: 'Riff',
    auto: { macro1: { points: [[0, 0]] } },
  });
  const account = fakeAccount(signedIn ? user : null);
  const onAnswer = jest.fn();
  render(
    <AccountContext.Provider value={account}>
      <TrackContext.Provider value={track}>
        <SaveClipDialog open onAnswer={onAnswer} />
      </TrackContext.Provider>
    </AccountContext.Provider>
  );
  return { onAnswer, account, dialog: within(screen.getByRole('dialog', { name: 'Save clip' })) };
};

describe('SaveClipDialog', () => {
  it('names the clip, tells a guest its link is public and deleted after 180 days', () => {
    const { onAnswer, account, dialog } = renderDialog(false);
    expect(dialog.getByText('2 bars · 2 notes · a line of MACRO 1')).toBeInTheDocument();
    expect(dialog.getByLabelText('Clip name')).toHaveValue('Riff');
    expect(dialog.getByText('Public link, deleted after 180 days')).toBeInTheDocument();
    expect(dialog.queryByRole('radiogroup', { name: 'Who sees it' })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Sign in' }));
    expect(account[1].openSignIn).toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText('Clip name'), { target: { value: ' Bass ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(onAnswer).toHaveBeenCalledWith({ name: 'Bass', isPrivate: false });
  });

  it('lets an account choose who sees it, public by default', () => {
    const { onAnswer, dialog } = renderDialog(true);
    expect(dialog.queryByTestId('guest-block')).not.toBeInTheDocument();
    expect(dialog.getByRole('radio', { name: 'Public' })).toHaveAttribute('aria-checked', 'true');
    expect(dialog.getByText('Anyone with its link can open it.')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('radio', { name: 'Private' }));
    expect(dialog.getByText('Only you can open it. Its link opens only for you.')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(onAnswer).toHaveBeenCalledWith({ name: 'Riff', isPrivate: true });
  });

  it('saves nothing when cancelled', () => {
    const { onAnswer, dialog } = renderDialog(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onAnswer).toHaveBeenCalledWith(null);
  });
});
