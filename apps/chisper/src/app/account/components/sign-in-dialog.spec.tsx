import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import toast from 'react-hot-toast';
import { useIsMobile } from '@chisper/ui-kit';
import { recordAnalytics } from '../../../test-utils/analytics';
import { jsonResponse } from '../../../test-utils/query-client';
import { PRIVACY_PATH } from '../../common/components';
import { focusTakesKeys, isTextInput } from '../../synth/common/modules/keyboard-controller';
import { SIGNED_IN_TOAST } from '../hooks/use-signed-in';
import { AccountProvider, SIGNED_IN_KEY, useAccount } from '../modules/account';
import { googleHere } from '../services/availability';
import { AUTH_CHANNEL } from '../services/google-window';
import { SignInDialog } from './sign-in-dialog';

jest.mock('react-hot-toast', () => {
  const actual = jest.requireActual('react-hot-toast');
  return {
    __esModule: true,
    ...actual,
    default: Object.assign(jest.fn(), { ...actual.default, success: jest.fn() }),
  };
});

jest.mock('@chisper/ui-kit', () => ({
  ...jest.requireActual('@chisper/ui-kit'),
  useIsMobile: jest.fn(() => false),
}));

jest.mock('../services/availability', () => ({
  ...jest.requireActual('../services/availability'),
  accountsHere: jest.fn(() => true),
  googleHere: jest.fn(() => true),
}));

const fetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
const answers = (...list: Array<[number, unknown]>) =>
  list.forEach(([status, body]) => fetchMock.mockResolvedValueOnce(jsonResponse(status, body)));
const paths = () => fetchMock.mock.calls.map(([path]) => path);

const USER = { email: 'ada@example.com', name: null, method: 'email' as const };

// the channel the page of Google's end tells on
class ChannelStub {
  static all: ChannelStub[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;
  constructor(readonly name: string) {
    ChannelStub.all.push(this);
  }
  postMessage() {
    // (the synth only listens)
  }
  close() {
    this.closed = true;
  }
}
const tell = (data: unknown) =>
  act(() =>
    ChannelStub.all
      .filter(({ name, closed }) => name === AUTH_CHANNEL && !closed)
      .forEach((channel) => channel.onmessage?.({ data } as MessageEvent))
  );

let account: ReturnType<typeof useAccount>;
const Grab = () => {
  account = useAccount();
  return null;
};

const setup = () => {
  const user = userEvent.setup();
  render(
    <AccountProvider initial={undefined}>
      <Grab />
      <SignInDialog />
    </AccountProvider>
  );
  act(() => account[1].openSignIn());
  return user;
};

const dialog = () => screen.getByRole('dialog');
const emailField = () => screen.getByLabelText('Email');
const continueKey = () => screen.getByRole('button', { name: /continue with email|checking|sending|retry/i });

// an address, the check of Turnstile passed, Continue
const sendTo = async (user: ReturnType<typeof userEvent.setup>, email = 'ada@example.com') => {
  await user.type(emailField(), email);
  await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
  await user.click(continueKey());
};

const typeCode = async (user: ReturnType<typeof userEvent.setup>, code: string) => {
  await user.type(screen.getByLabelText('Code'), code);
};

// a token of Turnstile (one a send, one a check)
const passCaptcha = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Pass captcha' }));

beforeEach(() => {
  fetchMock.mockReset();
  Object.assign(globalThis, { fetch: fetchMock, BroadcastChannel: ChannelStub });
  ChannelStub.all = [];
  jest.mocked(googleHere).mockReturnValue(true);
  jest.mocked(useIsMobile).mockReturnValue(false);
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'BroadcastChannel');
  jest.restoreAllMocks();
});

describe('the sign-in', () => {
  it('starts with Google, then the address, the policy a new tab away', async () => {
    setup();
    expect(within(dialog()).getByText('Sign in', { selector: '.ant-modal-title' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sign in to Chisper' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(emailField()).toHaveAttribute('autocomplete', 'email');
    await waitFor(() => expect(emailField()).toHaveFocus());
    const policy = screen.getByRole('link', { name: 'Privacy Policy' });
    expect(policy).toHaveAttribute('href', PRIVACY_PATH);
    expect(policy).toHaveAttribute('target', '_blank');
    // no token of Turnstile yet
    expect(continueKey()).toHaveTextContent('Checking...');
    expect(continueKey()).toBeDisabled();
  });

  it('links to the site of Google where its sign-in doesn’t redirect, no way out of an error by it', async () => {
    jest.mocked(googleHere).mockReturnValue(false);
    const user = setup();
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
    expect(screen.getByText(/To sign in with Google, go to/)).toBeInTheDocument();
    const site = screen.getByRole('link', { name: 'chisper.qvantor.org' });
    // the same page there (jsdom's is http://localhost/), in a new tab
    expect(site).toHaveAttribute('href', 'https://chisper.qvantor.org/');
    expect(site).toHaveAttribute('target', '_blank');
    expect(site).toHaveAttribute('rel', 'noopener');
    expect(screen.getByText('or')).toBeInTheDocument();
    answers([429, { code: 'TOO_MANY_EMAILS' }]);
    await sendTo(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many sign-in emails today. Try again tomorrow.'
    );
  });

  it('checks the address before it spends the token', async () => {
    const user = setup();
    await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
    await user.click(continueKey());
    expect(screen.getByText('Enter your email.')).toBeInTheDocument();
    expect(emailField()).toHaveAttribute('aria-invalid', 'true');
    await user.type(emailField(), 'ada@example');
    await user.click(continueKey());
    expect(screen.getByText('That doesn’t look like an email address.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('signs in with a code: sent, typed, checked as its sixth digit comes, the dialog closed', async () => {
    const user = setup();
    answers([200, { ok: true }]);
    await sendTo(user, '  ada@example.com ');
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByText('ada@example.com', { selector: 'strong' })).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({ email: 'ada@example.com' }));
    const field = screen.getByLabelText('Code');
    expect(field).toHaveAttribute('inputmode', 'numeric');
    expect(field).toHaveAttribute('autocomplete', 'one-time-code');
    expect(field).toHaveFocus();
    expect(screen.getByText(/Resend in 1:00|Resend in 0:59/)).toBeInTheDocument();
    answers([200, { ok: true }], [200, USER]);
    await typeCode(user, '12a3 456');
    // a check takes a token of its own: it waits for it
    expect(screen.getByRole('button', { name: 'Checking...' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await passCaptcha(user);
    await waitFor(() => expect(account[0].$user.value).toEqual(USER));
    expect(paths()).toEqual([
      '/api/auth/email-otp/send-verification-otp',
      '/api/auth/sign-in/email-otp',
      '/api/me',
    ]);
    expect(fetchMock.mock.calls[1][1]?.body).toBe(
      JSON.stringify({ email: 'ada@example.com', otp: '123456' })
    );
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ 'x-captcha-response': 'captcha-token' });
    expect(toast.success).toHaveBeenCalledWith('Signed in as ada@example.com', {
      id: SIGNED_IN_TOAST,
      duration: 3000,
    });
    expect(account[0].$signInOpen.value).toBe(false);
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe('true');
  });

  it('takes the digits of a pasted line: the subject of the email, its code at the end', async () => {
    const user = setup();
    answers([200, { ok: true }]);
    await sendTo(user);
    await screen.findByRole('heading', { name: 'Check your email' });
    await passCaptcha(user);
    answers([200, { ok: true }], [200, USER]);
    await user.click(screen.getByLabelText('Code'));
    await user.paste('Your Chisper code: 482913');
    await waitFor(() => expect(account[0].$user.value).toEqual(USER));
    expect(fetchMock.mock.calls[1][1]?.body).toBe(
      JSON.stringify({ email: 'ada@example.com', otp: '482913' })
    );
  });

  it.each([
    [502, 'EMAIL_NOT_SENT', 'The email didn’t go out. Try again in a minute, or continue with Google.'],
    [429, 'TOO_MANY_EMAILS', 'Too many sign-in emails today. Try again tomorrow, or continue with Google.'],
    [
      429,
      'TOO_MANY_REQUESTS',
      'Too many sign-in emails from this network. Try again later, or continue with Google.',
    ],
    [
      429,
      'EMAILS_PAUSED',
      'Sign-in emails are paused for today. Try again tomorrow, or continue with Google.',
    ],
    [500, 'FAILED', 'The email didn’t go out. Try again in a minute, or continue with Google.'],
  ])('tells a send that failed (%s %s), with a new token for the next one', async (status, code, text) => {
    const { features } = recordAnalytics();
    const user = setup();
    answers([status, { code }]);
    await sendTo(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(continueKey()).toHaveTextContent('Checking...');
    expect(features()).toEqual(['sign_in:email_failed']);
  });

  it('tells a check of Turnstile that failed: Retry asks it again', async () => {
    const user = setup();
    answers([403, { code: 'VERIFICATION_FAILED' }]);
    await sendTo(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The robot check failed. Retry, or continue with Google.'
    );
    expect(continueKey()).toHaveTextContent('Retry');
    await user.click(continueKey());
    expect(screen.queryByRole('alert')).toBeNull();
    // the widget failing alone too
    await user.click(screen.getByRole('button', { name: 'Fail captcha' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The robot check failed.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tells a check of a code Turnstile refused: Sign in asks for a new token and checks it again', async () => {
    const user = setup();
    answers([200, { ok: true }]);
    await sendTo(user);
    await screen.findByLabelText('Code');
    answers([403, { code: 'VERIFICATION_FAILED' }]);
    await passCaptcha(user);
    await typeCode(user, '123456');
    expect(await screen.findByRole('alert')).toHaveTextContent('The robot check failed. Retry');
    answers([200, { ok: true }], [200, USER]);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Checking...' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await passCaptcha(user);
    await waitFor(() => expect(account[0].$user.value).toEqual(USER));
    expect(fetchMock.mock.calls[2][1]?.body).toBe(
      JSON.stringify({ email: 'ada@example.com', otp: '123456' })
    );
  });

  it('tells no connection', async () => {
    const user = setup();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await sendTo(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No connection to the server. Check your internet and try again.'
    );
  });

  it('goes on to the code where one went a moment ago (TOO_SOON), its wait counted', async () => {
    const user = setup();
    answers([429, { code: 'TOO_SOON', retryAfter: 42 }]);
    await sendTo(user);
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByText(/Resend in 0:4[12]/)).toBeInTheDocument();
  });

  it('tells a short code and a wrong one; the third wrong one ends the code: Send a new code, after its wait', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-16T12:00:00Z') });
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const send = () => screen.getByRole('button', { name: /send a new code/i });
    try {
      setup();
      answers([200, { ok: true }]);
      await sendTo(user);
      await screen.findByLabelText('Code');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(screen.getByRole('alert')).toHaveTextContent('Enter all 6 digits.');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      for (const tries of [1, 2]) {
        answers([400, { code: 'INVALID_OTP' }]);
        await passCaptcha(user);
        await typeCode(user, '000000');
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'That code doesn’t match. Check the latest email.'
        );
        expect(fetchMock).toHaveBeenCalledTimes(1 + tries);
        await user.clear(screen.getByLabelText('Code'));
      }
      answers([400, { code: 'INVALID_OTP' }]);
      await passCaptcha(user);
      await typeCode(user, '111111');
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Too many wrong tries, this code no longer works. Send a new one.'
      );
      expect(screen.getByLabelText('Code')).toBeDisabled();
      // (the token of Turnstile for the next email)
      await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
      // a code a moment ago: another one would send nothing yet
      expect(send()).toHaveTextContent('Send a new code in 1:00');
      expect(send()).toBeDisabled();
      act(() => jest.advanceTimersByTime(60_000));
      answers([200, { ok: true }]);
      await user.click(screen.getByRole('button', { name: 'Send a new code' }));
      expect(await screen.findByRole('status')).toHaveTextContent(
        'New code sent. Only the latest one works.'
      );
      expect(screen.getByLabelText('Code')).toBeEnabled();
      expect(screen.getByLabelText('Code')).toHaveValue('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a code that ended as it is when another one went too soon (TOO_SOON): nothing was sent', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-16T12:00:00Z') });
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    try {
      setup();
      answers([200, { ok: true }]);
      await sendTo(user);
      await screen.findByLabelText('Code');
      answers([400, { code: 'TOO_MANY_ATTEMPTS' }]);
      await passCaptcha(user);
      await typeCode(user, '123456');
      expect(await screen.findByRole('alert')).toHaveTextContent('this code no longer works');
      act(() => jest.advanceTimersByTime(60_000));
      await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
      // (the server counts its minute otherwise: another tab sent one)
      answers([429, { code: 'TOO_SOON', retryAfter: 20 }]);
      await user.click(screen.getByRole('button', { name: 'Send a new code' }));
      expect(await screen.findByRole('button', { name: /Send a new code in 0:[12]\d/ })).toBeDisabled();
      expect(screen.queryByText('New code sent. Only the latest one works.')).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('this code no longer works');
      expect(screen.getByLabelText('Code')).toBeDisabled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells a code that expired', async () => {
    const user = setup();
    answers([200, { ok: true }]);
    await sendTo(user);
    answers([400, { code: 'OTP_EXPIRED' }]);
    await passCaptcha(user);
    await typeCode(user, '123456');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This code has expired: a code works for 10 minutes. Send a new one.'
    );
    // (sent a moment ago here: its wait first)
    expect(screen.getByRole('button', { name: /Send a new code in (1:00|0:5\d)/ })).toBeDisabled();
  });

  it.each([
    ['TOO_MANY_EMAILS', 'Too many codes for this email. Try again later, or continue with Google.'],
    ['EMAILS_PAUSED', 'Sign-in emails are paused for today. Try again tomorrow, or continue with Google.'],
  ])('resends a code once its wait is over; %s: Google is the way on', async (code, text) => {
    jest.useFakeTimers({ now: new Date('2026-12-16T12:00:00Z') });
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    render(
      <AccountProvider initial={undefined}>
        <Grab />
        <SignInDialog />
      </AccountProvider>
    );
    act(() => account[1].openSignIn());
    try {
      answers([200, { ok: true }]);
      await sendTo(user);
      await screen.findByText('Resend in 1:00');
      act(() => jest.advanceTimersByTime(30_000));
      expect(screen.getByText('Resend in 0:30')).toBeInTheDocument();
      act(() => jest.advanceTimersByTime(30_000));
      await user.click(screen.getByRole('button', { name: 'Pass captcha' }));
      answers([429, { code }]);
      await user.click(screen.getByRole('button', { name: 'Resend code' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('its fields take the keys: no notes of the QWERTY, no Space of the track', async () => {
    const user = setup();
    const keyOn = (target: Element) => {
      const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space' });
      Object.defineProperty(event, 'target', { value: target });
      return event;
    };
    expect(isTextInput(emailField())).toBe(true);
    expect(focusTakesKeys(keyOn(emailField()))).toBe(true);
    answers([200, { ok: true }]);
    await sendTo(user);
    const code = await screen.findByLabelText('Code');
    expect(isTextInput(code)).toBe(true);
    expect(focusTakesKeys(keyOn(code))).toBe(true);
  });

  it('goes back to another address', async () => {
    const user = setup();
    answers([200, { ok: true }]);
    await sendTo(user);
    await user.click(await screen.findByRole('button', { name: 'Use another email' }));
    expect(emailField()).toHaveValue('ada@example.com');
  });

  describe('with Google', () => {
    const googleWindow = () => {
      const opened = { close: jest.fn() } as unknown as Window;
      const open = jest.spyOn(window, 'open').mockReturnValue(opened);
      return { opened, open };
    };

    it('opens its window on the click and signs in when it says so', async () => {
      const { features } = recordAnalytics();
      const { open } = googleWindow();
      const user = setup();
      await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
      expect(open).toHaveBeenCalledWith('/auth/google', 'chisper-google', expect.stringContaining('popup'));
      expect(screen.getByRole('heading', { name: 'Waiting for Google…' })).toBeInTheDocument();
      expect(
        screen.getByText('Finish signing in in the Google window. The synth keeps playing here.')
      ).toBeInTheDocument();
      // (another message on the channel: nothing)
      await tell({ type: 'other', result: 'ok' });
      expect(fetchMock).not.toHaveBeenCalled();
      answers([200, { ...USER, method: 'google', name: 'Ada' }]);
      await tell({ type: AUTH_CHANNEL, result: 'ok' });
      await waitFor(() => expect(account[0].$user.value?.method).toBe('google'));
      expect(toast.success).toHaveBeenCalledWith('Signed in as ada@example.com', {
        id: SIGNED_IN_TOAST,
        duration: 3000,
      });
      expect(account[0].$signInOpen.value).toBe(false);
      expect(features()).toEqual(['sign_in:google_ok']);
    });

    it('tells a blocked window, a refusal and a failure; Try Google again, or the email', async () => {
      const { features } = recordAnalytics();
      const open = jest.spyOn(window, 'open').mockReturnValue(null);
      const user = setup();
      await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
      expect(screen.getByRole('heading', { name: 'The Google window was blocked' })).toBeInTheDocument();
      expect(
        screen.getByText('Your browser stopped the pop-up. Try again: it opens on this click.')
      ).toBeInTheDocument();
      open.mockReturnValue({ close: jest.fn() } as unknown as Window);
      await user.click(screen.getByRole('button', { name: 'Try Google again' }));
      await tell({ type: AUTH_CHANNEL, result: 'denied' });
      expect(screen.getByRole('heading', { name: 'Google sign-in canceled' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Try Google again' }));
      await tell({ type: AUTH_CHANNEL, result: 'failed' });
      expect(screen.getByRole('heading', { name: 'Google sign-in didn’t work' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Sign in with email instead' }));
      expect(emailField()).toBeInTheDocument();
      // (a first use is an event)
      expect(features()).toEqual(['sign_in:google_failed', 'sign_in:google_canceled']);
    });

    it('closes its window on Cancel and when the dialog closes', async () => {
      const { features } = recordAnalytics();
      const { opened } = googleWindow();
      const user = setup();
      await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(opened.close).toHaveBeenCalledTimes(1);
      expect(emailField()).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
      act(() => account[1].closeSignIn());
      await waitFor(() => expect(opened.close).toHaveBeenCalledTimes(2));
      // a message after it: nothing
      await tell({ type: AUTH_CHANNEL, result: 'ok' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(features()).toEqual(['sign_in:google_canceled']);
    });

    it('finds the session back on a return to the tab (a phone’s tab of Google tells nothing)', async () => {
      jest.mocked(useIsMobile).mockReturnValue(true);
      googleWindow();
      const user = setup();
      expect(document.querySelector('.ant-modal.phone')).not.toBeNull();
      await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
      expect(screen.getByText('Finish in the Google tab, then come back.')).toBeInTheDocument();
      answers([401, { code: 'UNAUTHORIZED' }]);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(screen.getByRole('heading', { name: 'Waiting for Google…' })).toBeInTheDocument();
      answers([200, USER], [200, USER]);
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(account[0].$user.value).toEqual(USER));
      expect(paths()).toEqual(['/api/me', '/api/me', '/api/me']);
      // its wait over: no request at the next returns to the tab, its channel closed
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(paths()).toHaveLength(3);
      expect(ChannelStub.all.every(({ closed }) => closed)).toBe(true);
    });

    it('takes no session of before for Google’s (Sign in again): its window alone tells', async () => {
      googleWindow();
      const user = setup();
      act(() => account[0].$user.next(USER));
      await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByRole('heading', { name: 'Waiting for Google…' })).toBeInTheDocument();
      answers([200, { ...USER, method: 'google', name: 'Ada' }]);
      await tell({ type: AUTH_CHANNEL, result: 'ok' });
      await waitFor(() => expect(account[0].$user.value?.method).toBe('google'));
    });
  });
});
