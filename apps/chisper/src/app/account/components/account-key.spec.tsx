import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import toast from 'react-hot-toast';
import { flush } from '../../../test-utils/flush';
import { jsonResponse } from '../../../test-utils/query-client';
import { PRIVACY_PATH } from '../../common/components';
import { editTokenIds, setEditToken } from '../../presets/services/edit-tokens';
import { AccountProvider, SIGNED_IN_KEY, useAccount } from '../modules/account';
import { accountsHere } from '../services/availability';
import { AccountKey } from './account-key';

jest.mock('react-hot-toast', () => {
  const actual = jest.requireActual('react-hot-toast');
  return {
    __esModule: true,
    ...actual,
    default: Object.assign(jest.fn(), { ...actual.default, success: jest.fn(), error: jest.fn() }),
  };
});

jest.mock('../services/availability', () => ({
  ...jest.requireActual('../services/availability'),
  accountsHere: jest.fn(() => true),
  googleHere: jest.fn(() => true),
}));

const fetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
const answers = (...list: Array<[number, unknown]>) =>
  list.forEach(([status, body]) => fetchMock.mockResolvedValueOnce(jsonResponse(status, body)));

const USER = { email: 'ada@example.com', name: 'Ada Lovelace', method: 'google' as const };

let account: ReturnType<typeof useAccount>;
const Grab = () => {
  account = useAccount();
  return null;
};

const setup = async (user: typeof USER | null = USER) => {
  if (user) {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([200, user]);
  }
  const events = userEvent.setup();
  render(
    <AccountProvider initial={undefined}>
      <Grab />
      <AccountKey />
    </AccountProvider>
  );
  await act(flush);
  return events;
};

const accountKey = () => screen.getByRole('button', { name: 'Account, signed in as ada@example.com' });

beforeEach(() => {
  fetchMock.mockReset();
  Object.assign(globalThis, { fetch: fetchMock });
  jest.mocked(accountsHere).mockReturnValue(true);
});

describe('the key of the account', () => {
  it('is none where there are no accounts (a deploy preview), nor outside its provider', async () => {
    jest.mocked(accountsHere).mockReturnValue(false);
    await setup(null);
    expect(screen.queryByRole('button')).toBeNull();
    const { container } = render(<AccountKey />);
    expect(container).toBeEmptyDOMElement();
  });

  it('opens the sign-in signed out', async () => {
    const user = await setup(null);
    const key = screen.getByRole('button', { name: 'Sign in' });
    expect(key).toHaveAttribute('aria-haspopup', 'dialog');
    expect(key).toHaveAttribute('aria-expanded', 'false');
    await user.click(key);
    expect(account[0].$signInOpen.value).toBe(true);
    expect(key).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the initial of the user and opens the window of the account: who, how', async () => {
    const user = await setup();
    expect(accountKey()).toHaveTextContent('A');
    await user.click(accountKey());
    expect(accountKey()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Signed in with Google')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('ada@example.com')).toBeInTheDocument();
    const policy = screen.getByRole('link', { name: 'Privacy Policy' });
    expect(policy).toHaveAttribute('href', PRIVACY_PATH);
    expect(policy).toHaveAttribute('target', '_blank');
  });

  it('an account of an email has its address alone', async () => {
    const user = await setup({ ...USER, name: null, method: 'email' } as unknown as typeof USER);
    expect(accountKey()).toHaveTextContent('A');
    await user.click(accountKey());
    expect(screen.getByText('Signed in with email')).toBeInTheDocument();
    expect(screen.queryByText('Ada Lovelace')).toBeNull();
  });

  it('signs out', async () => {
    const user = await setup();
    await user.click(accountKey());
    answers([200, { ok: true }]);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith('Signed out');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/auth/sign-out');
  });

  it('tells a sign-out that didn’t reach the server, signed in still', async () => {
    const user = await setup();
    await user.click(accountKey());
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(accountKey()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
  });

  it('deletes the account once asked: its presets no more of this browser', async () => {
    setEditToken('p1', 'token');
    setEditToken('p2', 'token');
    const user = await setup();
    await user.click(accountKey());
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(screen.getByText('Delete your account?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This deletes your account and every preset you saved signed in to it, for good: links to them stop working for everyone. It can’t be undone.'
      )
    ).toBeInTheDocument();
    // Cancel goes back
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    answers([200, { ok: true, presets: ['p1'], clips: [] }]);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith('Account deleted');
    expect(editTokenIds()).toEqual(['p2']);
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
  });

  it('tells a deletion that failed: Try again', async () => {
    const user = await setup();
    await user.click(accountKey());
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    answers([500, { code: 'FAILED' }]);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The account wasn’t deleted. Check your connection and try again.'
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(account[0].$user.value).toEqual(USER);
  });

  it('asks for a fresh sign-in before a deletion, and opens it', async () => {
    const user = await setup();
    await user.click(accountKey());
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    answers([400, { code: 'SESSION_EXPIRED' }]);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Sign in again first')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Deleting the account takes a sign-in from the last 24 hours. Sign in again, then delete it from here.'
      )
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(account[0].$signInOpen.value).toBe(true);
    expect(accountKey()).toHaveAttribute('aria-expanded', 'false');
  });

  it('a session gone meanwhile: signed out', async () => {
    const user = await setup();
    await user.click(accountKey());
    await user.click(screen.getByRole('button', { name: 'Delete account' }));
    answers([401, { code: 'UNAUTHORIZED' }]);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument());
  });
});
