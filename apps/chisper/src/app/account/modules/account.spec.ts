import { recordAnalytics } from '../../../test-utils/analytics';
import { flush } from '../../../test-utils/flush';
import { initModel } from '../../../test-utils/models';
import { jsonResponse } from '../../../test-utils/query-client';
import { editTokenIds, setEditToken } from '../../presets/services/edit-tokens';
import { $clipsGone, getClipEditToken, setClipEditToken } from '../../synth/track/services/clip-edit-tokens';
import { AccountError } from '../services/api';
import { account, SIGNED_IN_KEY } from './account';

// fetch answers in order of the calls (an Error: no answer)
const fetchMock = jest.fn<Promise<Response>, [string, RequestInit?]>();
const answers = (...list: Array<[number, unknown] | Error>) =>
  list.forEach((item) =>
    item instanceof Error
      ? fetchMock.mockRejectedValueOnce(item)
      : fetchMock.mockResolvedValueOnce(jsonResponse(item[0], item[1]))
  );
const calls = () =>
  fetchMock.mock.calls.map(([path, init]) => ({
    path,
    method: init?.method ?? 'GET',
    headers: init?.headers,
    body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
  }));

const USER = { email: 'ada@example.com', name: null, method: 'email' as const };

const setup = () => initModel(account(), 'account', undefined);

beforeEach(() => {
  fetchMock.mockReset();
  Object.assign(globalThis, { fetch: fetchMock });
});

describe('the account', () => {
  it('asks for no session where there was never a sign-in (no request at all)', async () => {
    const [{ $user, available }] = setup();
    await flush();
    expect(available).toBe(true);
    expect($user.value).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for the user of the session after a sign-in in this browser', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([200, USER]);
    const [{ $user }] = setup();
    await flush();
    expect($user.value).toEqual(USER);
    expect(calls()).toEqual([{ path: '/api/me', method: 'GET', headers: {}, body: undefined }]);
  });

  it('forgets a session the server no longer has', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([401, { code: 'UNAUTHORIZED' }]);
    const { errors } = recordAnalytics();
    const [{ $user }] = setup();
    await flush();
    expect($user.value).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(errors).toEqual([]);
  });

  it('keeps the key as it is when the server gives no answer (the next page asks again)', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers(new TypeError('Failed to fetch'));
    const [{ $user }] = setup();
    await flush();
    expect($user.value).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe('true');
  });

  it('sends a code with the token of Turnstile in its header, the address alone in the body', async () => {
    const [, { sendCode }] = setup();
    answers([200, { ok: true }]);
    await sendCode('ada@example.com', 'captcha-token');
    expect(calls()).toEqual([
      {
        path: '/api/auth/email-otp/send-verification-otp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-captcha-response': 'captcha-token' },
        body: { email: 'ada@example.com' },
      },
    ]);
  });

  it('gives the code of an error and its wait (TOO_SOON), no answer as NETWORK', async () => {
    const [, { sendCode }] = setup();
    answers([429, { code: 'TOO_SOON', retryAfter: 42 }], new TypeError('Failed to fetch'));
    await expect(sendCode('ada@example.com', 't')).rejects.toMatchObject({
      code: 'TOO_SOON',
      status: 429,
      retryAfter: 42,
    });
    await expect(sendCode('ada@example.com', 't')).rejects.toEqual(new AccountError('NETWORK', null));
  });

  it('signs in with a code (the token of Turnstile in its header): the user of the new session, kept for the next pages, sign_in counted', async () => {
    const { features } = recordAnalytics();
    const [{ $user }, { verifyCode }] = setup();
    answers([200, { ok: true }], [200, USER]);
    await expect(verifyCode('ada@example.com', '123456', 'captcha-token')).resolves.toEqual(USER);
    expect(calls().map(({ path, body }) => [path, body])).toEqual([
      ['/api/auth/sign-in/email-otp', { email: 'ada@example.com', otp: '123456' }],
      ['/api/me', undefined],
    ]);
    expect(calls()[0].headers).toEqual({
      'Content-Type': 'application/json',
      'x-captcha-response': 'captcha-token',
    });
    expect($user.value).toEqual(USER);
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe('true');
    expect(features()).toEqual(['sign_in:email_ok']);
  });

  it('is signed in by a code taken whose user didn’t come after it (the code is used up): the address of the code', async () => {
    const { features } = recordAnalytics();
    const [{ $user }, { verifyCode }] = setup();
    answers([200, { ok: true }], new TypeError('Failed to fetch'));
    await expect(verifyCode(' Ada@Example.com', '123456', 't')).resolves.toEqual(USER);
    expect($user.value).toEqual(USER);
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe('true');
    expect(features()).toEqual(['sign_in:email_ok']);
    // the next page asks for it
    answers([200, USER]);
    const [{ $user: next }] = setup();
    await flush();
    expect(next.value).toEqual(USER);
  });

  it('is no sign-in when the code was taken but no session came of it (a cookie refused), reported', async () => {
    const { fingerprints, errors } = recordAnalytics();
    const [{ $user }, { verifyCode }] = setup();
    answers([200, { ok: true }], [401, { code: 'UNAUTHORIZED' }]);
    await expect(verifyCode('ada@example.com', '123456', 't')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect($user.value).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(fingerprints()).toEqual(['account:no_session:email']);
    expect(JSON.stringify(errors)).not.toContain('ada@example.com');
  });

  it('is no sign-in when Google’s window said so but no session came of it, reported', async () => {
    const { fingerprints, features } = recordAnalytics();
    const [{ $user }, { googleSignedIn }] = setup();
    answers([401, { code: 'UNAUTHORIZED' }]);
    await expect(googleSignedIn()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect($user.value).toBeNull();
    expect(fingerprints()).toEqual(['account:no_session:google']);
    expect(features()).toEqual([]);
  });

  it('signs in with Google once its window said so, counted as Google', async () => {
    const { features } = recordAnalytics();
    const [{ $user }, { googleSignedIn }] = setup();
    answers([200, { ...USER, name: 'Ada', method: 'google' }]);
    await googleSignedIn();
    expect($user.value?.method).toBe('google');
    expect(features()).toEqual(['sign_in:google_ok']);
  });

  it('a wrong code is no sign-in, and no report', async () => {
    const { features, errors } = recordAnalytics();
    const [{ $user }, { verifyCode }] = setup();
    answers([400, { code: 'INVALID_OTP' }]);
    await expect(verifyCode('ada@example.com', '000000', 't')).rejects.toMatchObject({ code: 'INVALID_OTP' });
    expect($user.value).toBeNull();
    expect(features()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('reports an answer it tells but shouldn’t get (an email not sent), by its route and code', async () => {
    const { errors, fingerprints } = recordAnalytics();
    const [, { sendCode }] = setup();
    answers([502, { code: 'EMAIL_NOT_SENT', message: 'The email was not sent' }]);
    await expect(sendCode('ada@example.com', 't')).rejects.toMatchObject({ code: 'EMAIL_NOT_SENT' });
    expect(fingerprints()).toEqual(['load:api:POST /api/auth/email-otp/send-verification-otp:502']);
    expect(errors[0].properties['code']).toBe('EMAIL_NOT_SENT');
    expect(JSON.stringify(errors)).not.toContain('ada@example.com');
  });

  it('reports the codes of the day all gone (the quota of the mail service), by its route and code', async () => {
    const { fingerprints, errors } = recordAnalytics();
    const [, { sendCode }] = setup();
    answers([429, { code: 'EMAILS_PAUSED', message: 'Sign-in emails are paused until tomorrow' }]);
    await expect(sendCode('ada@example.com', 't')).rejects.toMatchObject({ code: 'EMAILS_PAUSED' });
    expect(fingerprints()).toEqual(['load:api:POST /api/auth/email-otp/send-verification-otp:429']);
    expect(errors[0].properties['code']).toBe('EMAILS_PAUSED');
  });

  it('signs out: the session and the flag gone, sign_out counted', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([200, USER]);
    const { features } = recordAnalytics();
    const [{ $user }, { signOut }] = setup();
    await flush();
    answers([200, { ok: true }]);
    await signOut();
    expect(calls()[1]).toMatchObject({ path: '/api/auth/sign-out', method: 'POST' });
    expect($user.value).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(features()).toEqual(['sign_out']);
  });

  it('signs out a session the server no longer has too; one it can’t reach stays', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([200, USER]);
    const [{ $user }, { signOut }] = setup();
    await flush();
    answers(new TypeError('Failed to fetch'));
    await expect(signOut()).rejects.toMatchObject({ code: 'NETWORK' });
    expect($user.value).toEqual(USER);
    answers([401, { code: 'UNAUTHORIZED' }]);
    await signOut();
    expect($user.value).toBeNull();
  });

  it('deletes the account: the edit keys of its presets and clips forgotten, the others kept', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    setEditToken('mine', 'token-1');
    setEditToken('anonymous', 'token-2');
    setClipEditToken('my-clip', 'token-3');
    setClipEditToken('anonymous-clip', 'token-4');
    const gone: (readonly string[])[] = [];
    const subscription = $clipsGone.subscribe((ids) => gone.push(ids));
    answers([200, USER]);
    const { features } = recordAnalytics();
    const [{ $user }, { deleteAccount }] = setup();
    await flush();
    answers([200, { ok: true, presets: ['mine', 'gone-elsewhere'], clips: ['my-clip'] }]);
    await deleteAccount();
    subscription.unsubscribe();
    expect(calls()[1]).toMatchObject({ path: '/api/auth/delete-user', method: 'POST' });
    expect(editTokenIds()).toEqual(['anonymous']);
    expect(getClipEditToken('my-clip')).toBeUndefined();
    expect(getClipEditToken('anonymous-clip')).toBe('token-4');
    // the track saves its clip anew
    expect(gone).toEqual([['my-clip']]);
    expect($user.value).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(features()).toEqual(['delete_account']);
  });

  it('keeps the account when the deletion needs a fresh sign-in', async () => {
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([200, USER]);
    const [{ $user }, { deleteAccount }] = setup();
    await flush();
    answers([400, { code: 'SESSION_EXPIRED' }]);
    await expect(deleteAccount()).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect($user.value).toEqual(USER);
  });

  it('follows another tab that signs in or out', async () => {
    const [{ $user }] = setup();
    await flush();
    localStorage.setItem(SIGNED_IN_KEY, 'true');
    answers([200, USER]);
    window.dispatchEvent(new StorageEvent('storage', { key: SIGNED_IN_KEY }));
    await flush();
    expect($user.value).toEqual(USER);
    localStorage.removeItem(SIGNED_IN_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: SIGNED_IN_KEY }));
    await flush();
    expect($user.value).toBeNull();
    // (another key: nothing asked)
    window.dispatchEvent(new StorageEvent('storage', { key: 'midiMap' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('opens and closes the dialog of the sign-in', () => {
    const [{ $signInOpen }, { openSignIn, closeSignIn }] = setup();
    openSignIn();
    expect($signInOpen.value).toBe(true);
    closeSignIn();
    expect($signInOpen.value).toBe(false);
  });
});
