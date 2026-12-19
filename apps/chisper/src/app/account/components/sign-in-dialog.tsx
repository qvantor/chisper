import React from 'react';
import cls from 'classnames';
import toast from 'react-hot-toast';
import { styled } from 'styled-components';
import { Turnstile, TurnstileInstance } from '@marsidev/react-turnstile';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { theme, useIsMobile } from '@chisper/ui-kit';
import { Dialog } from '../../common/components';
import { TURNSTILE_SITE_KEY } from '../../presets/services/turnstile';
import { SIGNED_IN_TOAST } from '../hooks/use-signed-in';
import { useAccount } from '../modules/account';
import { AccountError, getMe } from '../services/api';
import { GOOGLE_SITE, googleHere } from '../services/availability';
import { openGoogleWindow, waitForGoogle } from '../services/google-window';
import {
  Alert,
  Body,
  Centered,
  ERROR_RED,
  ErrorLine,
  FieldLabel,
  FOCUS_RING,
  GoogleKey,
  Heading,
  Lead,
  LinkKey,
  MainKey,
  MUTED,
  Or,
  PrivacyLink,
  QuietKey,
  SmallNote,
  Spinner,
  TextField,
} from './parts';

const { colors } = theme;

// The sign-in: a code by email (Turnstile before every email) or Google in a window of its own (where its OAuth client
// doesn't redirect, a link to its site in place of its key). Its steps: the address, the code, the wait for Google,
// what went wrong with it, the session asked for

// a code to the same address again after that long (AUTH_LIMITS.emailInterval of the function)
const RESEND_SECONDS = 60;

const CODE_LENGTH = 6;

// wrong codes before the code is no more (CODE_ATTEMPTS of the function): the next try would be refused
const CODE_ATTEMPTS = 3;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EMAIL_ID = 'sign-in-email';

const orGoogle = (google: boolean, text: string) => `${text}${google ? ', or continue with Google.' : '.'}`;

const NETWORK = 'No connection to the server. Check your internet and try again.';

type SendError = 'network' | 'failed' | 'limit' | 'captcha' | 'busy' | 'paused';

// the codes of the whole site went out for the day (the quota of the mail service)
const PAUSED = 'Sign-in emails are paused for today. Try again tomorrow';

const SEND_ERRORS: Record<Exclude<SendError, 'network'>, string> = {
  failed: 'The email didn’t go out. Try again in a minute',
  limit: 'Too many sign-in emails today. Try again tomorrow',
  captcha: 'The robot check failed. Retry',
  // an hour or a day of the network
  busy: 'Too many sign-in emails from this network. Try again later',
  paused: PAUSED,
};

const sendErrorText = (error: SendError, google: boolean) =>
  error === 'network' ? NETWORK : orGoogle(google, SEND_ERRORS[error]);

// a code that works no more (a new one is the way on)
type DeadCode = 'expired' | 'attempts';

type CodeError = 'short' | 'wrong' | 'resendLimit' | 'paused' | 'busy' | 'network' | 'failed' | 'captcha';

const codeErrorText = (error: CodeError | DeadCode, google: boolean) => {
  switch (error) {
    case 'short':
      return 'Enter all 6 digits.';
    case 'wrong':
      return 'That code doesn’t match. Check the latest email.';
    case 'expired':
      return 'This code has expired: a code works for 10 minutes. Send a new one.';
    case 'attempts':
      return 'Too many wrong tries, this code no longer works. Send a new one.';
    case 'resendLimit':
      return orGoogle(google, 'Too many codes for this email. Try again later');
    case 'paused':
      return orGoogle(google, PAUSED);
    case 'busy':
      return 'Too many tries from this network. Try again later.';
    case 'network':
      return NETWORK;
    case 'failed':
      return 'Signing in didn’t work. Try again.';
    case 'captcha':
      return 'The robot check failed. Retry.';
  }
};

type GoogleError = 'blocked' | 'failed' | 'denied';

const GOOGLE_ERRORS: Record<GoogleError, { title: string; text: (phone: boolean) => string }> = {
  blocked: {
    title: 'The Google window was blocked',
    text: (phone) =>
      phone
        ? 'Your browser stopped the Google tab. Try again: it opens on this tap.'
        : 'Your browser stopped the pop-up. Try again: it opens on this click.',
  },
  failed: {
    title: 'Google sign-in didn’t work',
    text: () => 'Something went wrong with Google. Try again, or sign in with your email.',
  },
  denied: {
    title: 'Google sign-in canceled',
    text: () => 'Google didn’t give Chisper access to your account. Try again, or sign in with your email.',
  },
};

// where a new code is (the key of a dead code, the link to resend): on its way, behind the robot check, waited for
// (one went a moment ago), behind a token of Turnstile, to send
type Resend = 'sending' | 'retry' | 'wait' | 'checking' | 'ready';

const RESEND_LINK: Record<Exclude<Resend, 'wait'>, string> = {
  sending: 'Sending...',
  retry: 'Retry',
  checking: 'Checking...',
  ready: 'Resend code',
};

const NEW_CODE_KEY: Record<Exclude<Resend, 'wait'>, string> = { ...RESEND_LINK, ready: 'Send a new code' };

type Step =
  | { kind: 'start' }
  | { kind: 'code' }
  | { kind: 'google' }
  | { kind: 'googleError'; error: GoogleError }
  | { kind: 'checking' };

const codeOf = (error: unknown) => (error instanceof AccountError ? error.code : 'FAILED');

// the token of Turnstile refused (or none): a send or a check stopped before it
const isCaptchaFailure = (code: string) => code === 'VERIFICATION_FAILED' || code === 'MISSING_RESPONSE';

// what a send that failed tells; TOO_SOON is no failure: a code went a moment ago
const sendError = (code: string): SendError => {
  if (code === 'NETWORK') return 'network';
  if (code === 'TOO_MANY_EMAILS') return 'limit';
  if (code === 'TOO_MANY_REQUESTS') return 'busy';
  if (code === 'EMAILS_PAUSED') return 'paused';
  if (isCaptchaFailure(code)) return 'captcha';
  return 'failed';
};

// the seconds until `at`, ticking while there are some (then no more)
const useSecondsLeft = (at: number) => {
  const [, tick] = React.useReducer((ticks: number) => ticks + 1, 0);
  React.useEffect(() => {
    if (at <= Date.now()) return undefined;
    const interval = setInterval(() => {
      tick();
      if (at <= Date.now()) clearInterval(interval);
    }, 250);
    return () => clearInterval(interval);
  }, [at]);
  return Math.max(0, Math.ceil((at - Date.now()) / 1000));
};

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

// the room the keyboard of a phone takes under the page: the sheet stays over it
const useKeyboardInset = (on: boolean) => {
  const [inset, setInset] = React.useState(0);
  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!on || !viewport) return undefined;
    const update = () =>
      setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [on]);
  return inset;
};

const Form = styled.form`
  display: flex;
  flex-direction: column;
  margin-top: 16px;
`;

const GoogleRow = styled.div`
  margin-top: 18px;
  display: flex;
  flex-direction: column;
`;

// where the sign-in with Google isn't (waveform.playtronica.com): the way to the site where it is, in a new tab (the
// synth plays on), on the same preset
const GoogleElsewhere = styled.p`
  margin: 18px 0 0;
  font-size: 13px;
  line-height: 18px;
  color: ${MUTED};

  .phone & {
    font-size: 14px;
    line-height: 20px;
  }

  a {
    color: ${colors.primaryDarkMediumContrast};
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
`;

const FormError = styled(ErrorLine)`
  margin-top: 10px;
`;

const SentNote = styled.div`
  margin-top: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 16px;
  color: ${MUTED};

  &::before {
    content: '';
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: ${colors.accent};
  }
`;

const Links = styled.div`
  margin-top: 14px;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  line-height: 16px;

  .phone & {
    font-size: 14px;
  }
`;

const Waiting = styled.span`
  color: ${MUTED};
  font-variant-numeric: tabular-nums;
`;

// the cells of the code over its field: the field takes the keys, the paste and the code a phone offers
const CodeBox = styled.div`
  position: relative;
  margin-top: 6px;
  display: grid;
  grid-template-columns: repeat(${CODE_LENGTH}, 1fr);
  gap: 8px;
`;

const Cell = styled.div`
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid ${colors.primaryHighContrast};
  border-radius: 3px;
  background: ${colors.white};
  color: ${colors.primaryDark};
  font-size: 22px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;

  &.at {
    border-color: ${colors.secondAccent};
    box-shadow: ${FOCUS_RING};
  }

  &.invalid {
    border-color: ${ERROR_RED};
  }

  .phone & {
    height: 56px;
  }
`;

const CodeField = styled.input`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: transparent;
  caret-color: transparent;
  font-size: 16px;
  letter-spacing: 40px;
  outline: none;
  opacity: 0.01;
`;

const CaptchaSlot = styled.div`
  display: flex;
  justify-content: center;

  &:not(:empty) {
    margin-top: 10px;
  }
`;

// the sheet of a phone: from the bottom over the width of the screen, over its keyboard, a handle on top
const Sheet = styled(Dialog)`
  &&.phone {
    position: fixed;
    top: auto;
    left: 0;
    right: 0;
    bottom: var(--keyboard-inset, 0px);
    margin: 0;
    padding: 0;
    max-width: 100vw;
  }

  &&.phone .ant-modal-container {
    max-height: calc(100dvh - var(--keyboard-inset, 0px) - 24px);
    overflow-y: auto;
    border-radius: 12px 12px 0 0;
    padding-top: 18px;
  }

  &&.phone .ant-modal-container::before {
    content: '';
    position: absolute;
    top: 6px;
    left: 50%;
    width: 36px;
    height: 4px;
    margin-left: -18px;
    border-radius: 2px;
    background: ${colors.primaryLowContrast};
  }

  &&.phone .ant-modal-close {
    top: 21px;
    width: 44px;
    height: 44px;
    margin: -10px -10px 0 0;
  }
`;

const Steps = () => {
  const [{ $user }, { sendCode, verifyCode, googleSignedIn, signInFailed, closeSignIn }] = useAccount();
  const phone = useIsMobile();
  const google = googleHere();
  const [step, setStep] = React.useState<Step>({ kind: 'start' });
  const [email, setEmail] = React.useState('');
  const [emailError, setEmailError] = React.useState<string | null>(null);
  const [startError, setStartError] = React.useState<SendError | null>(null);
  const [code, setCode] = React.useState('');
  const [codeError, setCodeError] = React.useState<CodeError | null>(null);
  const [deadCode, setDeadCode] = React.useState<DeadCode | null>(null);
  const [wrongs, setWrongs] = React.useState(0);
  const [resent, setResent] = React.useState(false);
  const [resendAt, setResendAt] = React.useState(0);
  const [busy, setBusy] = React.useState<'send' | 'check' | null>(null);
  const [token, setToken] = React.useState<string | null>(null);
  // a code typed before a token of Turnstile came (a check takes one, as a send does): checked as it comes
  const [waitingCode, setWaitingCode] = React.useState<string | null>(null);
  const [captchaFailed, setCaptchaFailed] = React.useState(false);
  const turnstile = React.useRef<TurnstileInstance | undefined>(undefined);
  const googleWait = React.useRef<{ abort: AbortController; window: Window } | null>(null);
  const emailField = React.useRef<HTMLInputElement>(null);
  const codeField = React.useRef<HTMLInputElement>(null);
  const [codeFocused, setCodeFocused] = React.useState(false);
  const secondsLeft = useSecondsLeft(resendAt);

  // (Cancel, the dialog closed: the window of Google closed, its wait over)
  const stopGoogle = React.useCallback(() => {
    googleWait.current?.abort.abort();
    googleWait.current?.window.close();
    googleWait.current = null;
  }, []);
  React.useEffect(() => stopGoogle, [stopGoogle]);

  // the field of a step it went to (the first one: once the dialog is open, SignInDialog)
  const firstStep = React.useRef(true);
  React.useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    if (step.kind === 'start') emailField.current?.focus();
    if (step.kind === 'code') codeField.current?.focus();
  }, [step.kind]);

  // a token of Turnstile is single use: a new one after every send and every check
  const newToken = () => {
    setToken(null);
    turnstile.current?.reset();
  };

  const signedIn = (address: string) => {
    toast.success(`Signed in as ${address}`, { id: SIGNED_IN_TOAST, duration: 3000 });
    closeSignIn();
  };

  // a code to the address (the first or another), `then` on its way. TOO_SOON: one went a moment ago, the wait for
  // another counted; the first send goes on to it (`sentBefore`), another one sent nothing (its code stays as it was)
  const send = async (
    address: string,
    then: () => void,
    failed: (code: string) => void,
    sentBefore: boolean
  ) => {
    if (!token || busy) return;
    setBusy('send');
    try {
      await sendCode(address, token);
      setResendAt(Date.now() + RESEND_SECONDS * 1000);
      then();
    } catch (error) {
      const code = codeOf(error);
      if (code === 'TOO_SOON') {
        const retryAfter =
          error instanceof AccountError ? (error.retryAfter ?? RESEND_SECONDS) : RESEND_SECONDS;
        setResendAt(Date.now() + retryAfter * 1000);
        if (sentBefore) then();
      } else failed(code);
    } finally {
      setBusy(null);
      newToken();
    }
  };

  // a new code on its way: what was said of the one before gone
  const freshCode = (sent: boolean) => {
    setCode('');
    setCodeError(null);
    setDeadCode(null);
    setWrongs(0);
    setResent(sent);
  };

  const submitEmail = (e: React.FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address) return setEmailError('Enter your email.');
    if (!EMAIL_PATTERN.test(address)) return setEmailError('That doesn’t look like an email address.');
    if (captchaFailed || startError === 'captcha') return retryCaptcha();
    setEmailError(null);
    setStartError(null);
    send(
      address,
      () => {
        setEmail(address);
        freshCode(false);
        setStep({ kind: 'code' });
      },
      (code) => {
        if (code === 'INVALID_EMAIL') return setEmailError('That doesn’t look like an email address.');
        const error = sendError(code);
        setStartError(error);
        if (error !== 'captcha') signInFailed('email_failed');
      },
      true
    );
  };

  const resend = () =>
    send(
      email,
      () => {
        freshCode(true);
        codeField.current?.focus();
      },
      (code) => {
        setResent(false);
        const error = sendError(code);
        setCodeError(error === 'limit' ? 'resendLimit' : error);
        if (error !== 'captcha') signInFailed('email_failed');
      },
      false
    );

  const dead = deadCode !== null;

  // (behind a token of Turnstile: a stranger who knows the address can't spend the tries of its code)
  const check = async (value: string, captchaToken = token) => {
    if (busy || dead) return;
    if (value.length < CODE_LENGTH) return setCodeError('short');
    if (!captchaToken) return setWaitingCode(value);
    setWaitingCode(null);
    setBusy('check');
    setResent(false);
    try {
      await verifyCode(email, value, captchaToken);
      signedIn(email);
    } catch (error) {
      newToken();
      const code = codeOf(error);
      setCodeError(null);
      if (isCaptchaFailure(code)) setCodeError('captcha');
      else if (code === 'INVALID_OTP') {
        const tries = wrongs + 1;
        setWrongs(tries);
        if (tries >= CODE_ATTEMPTS) setDeadCode('attempts');
        else setCodeError('wrong');
      } else if (code === 'OTP_EXPIRED') setDeadCode('expired');
      else if (code === 'TOO_MANY_ATTEMPTS') setDeadCode('attempts');
      else if (code === 'TOO_MANY_REQUESTS') setCodeError('busy');
      else setCodeError(code === 'NETWORK' ? 'network' : 'failed');
      setBusy(null);
    }
  };

  // the first digits of what was typed or pasted (the field has no maxLength: it cut a pasted line, "Your Chisper
  // code: 482913", before its digits were taken)
  const changeCode = (raw: string) => {
    const value = raw.replace(/\D/g, '').slice(0, CODE_LENGTH);
    setCode(value);
    if (codeError === 'short' || codeError === 'wrong') setCodeError(null);
    if (value.length < CODE_LENGTH) setWaitingCode(null);
    if (value.length === CODE_LENGTH && value !== code) check(value);
  };

  // opened in this click: a browser blocks a window opened after an await
  const startGoogle = () => {
    stopGoogle();
    const opened = openGoogleWindow();
    if (!opened) {
      signInFailed('google_failed');
      return setStep({ kind: 'googleError', error: 'blocked' });
    }
    const abort = new AbortController();
    googleWait.current = { abort, window: opened };
    setStep({ kind: 'google' });
    // a session found on a return to the tab is Google's, unless there was one before (Sign in again: its window
    // alone tells then)
    const hasSession = $user.value ? async () => false : () => getMe().then((user) => user !== null);
    waitForGoogle(abort.signal, hasSession).then(async (result) => {
      if (abort.signal.aborted) return;
      googleWait.current = null;
      if (result !== 'ok') {
        signInFailed(result === 'denied' ? 'google_canceled' : 'google_failed');
        return setStep({ kind: 'googleError', error: result });
      }
      setStep({ kind: 'checking' });
      try {
        const user = await googleSignedIn();
        signedIn(user.email);
      } catch {
        signInFailed('google_failed');
        setStep({ kind: 'googleError', error: 'failed' });
      }
    });
  };

  const cancelGoogle = () => {
    stopGoogle();
    signInFailed('google_canceled');
    setStep({ kind: 'start' });
  };

  const retryCaptcha = () => {
    setCaptchaFailed(false);
    setStartError(null);
    setCodeError((error) => (error === 'captcha' ? null : error));
    newToken();
  };

  const captcha = (
    <CaptchaSlot>
      <Turnstile
        ref={turnstile}
        siteKey={TURNSTILE_SITE_KEY}
        // shown only when the visitor has to interact (managed widget)
        options={{ appearance: 'interaction-only' }}
        onSuccess={(value) => {
          setCaptchaFailed(false);
          setToken(value);
          if (step.kind === 'code' && waitingCode !== null) check(waitingCode, value);
        }}
        onExpire={() => setToken(null)}
        onError={() => {
          setToken(null);
          setCaptchaFailed(true);
        }}
        onUnsupported={() => setCaptchaFailed(true)}
      />
    </CaptchaSlot>
  );

  const googleKey = google && <GoogleKey onClick={startGoogle} />;

  if (step.kind === 'start') {
    const shownError: SendError | null = captchaFailed ? 'captcha' : startError;
    const label = () => {
      if (busy === 'send') return 'Sending...';
      if (shownError === 'captcha') return 'Retry';
      if (!token) return 'Checking...';
      return 'Continue with email';
    };
    return (
      <Body>
        <Heading>Sign in to Chisper</Heading>
        <Lead>Keep your presets and favorites with your account, on every device.</Lead>
        {google ? (
          <GoogleRow>{googleKey}</GoogleRow>
        ) : (
          <GoogleElsewhere>
            To sign in with Google, go to{' '}
            <a
              href={`${GOOGLE_SITE}${window.location.pathname}${window.location.search}`}
              target='_blank'
              rel='noopener'
            >
              chisper.qvantor.org
            </a>
            .
          </GoogleElsewhere>
        )}
        <Or>or</Or>
        <Form onSubmit={submitEmail} noValidate>
          <FieldLabel htmlFor={EMAIL_ID}>Email</FieldLabel>
          <TextField
            ref={emailField}
            id={EMAIL_ID}
            type='email'
            name='email'
            autoComplete='email'
            inputMode='email'
            autoCapitalize='none'
            spellCheck={false}
            placeholder='you@example.com'
            value={email}
            aria-invalid={emailError !== null}
            aria-describedby={emailError ? 'sign-in-email-error' : undefined}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailError(null);
            }}
          />
          {emailError && <ErrorLine id='sign-in-email-error'>{emailError}</ErrorLine>}
          {captcha}
          {shownError && <FormError role='alert'>{sendErrorText(shownError, google)}</FormError>}
          <MainKey type='submit' disabled={busy !== null || (shownError !== 'captcha' && !token)}>
            {label()}
          </MainKey>
        </Form>
        <SmallNote>
          We’ll email you a 6-digit code, no password needed. What we keep and why:{' '}
          <PrivacyLink>Privacy Policy</PrivacyLink>.
        </SmallNote>
      </Body>
    );
  }

  if (step.kind === 'code') {
    const retry = captchaFailed || codeError === 'captcha';
    const resendState: Resend =
      busy === 'send' ? 'sending' : retry ? 'retry' : secondsLeft > 0 ? 'wait' : token ? 'ready' : 'checking';
    const resendKey = retry ? retryCaptcha : resend;
    // Sign in after a robot check that failed: the check again, the code typed checked once it passes
    const retryCheck = () => {
      retryCaptcha();
      if (code.length === CODE_LENGTH) setWaitingCode(code);
    };
    // a dead code: a new one (the wait of a code a moment ago: another one now would send nothing)
    const mainLabel = dead
      ? resendState === 'wait'
        ? `Send a new code in ${clock(secondsLeft)}`
        : NEW_CODE_KEY[resendState]
      : busy === 'check' || waitingCode !== null
        ? 'Checking...'
        : 'Sign in';
    const shownError: CodeError | DeadCode | null = retry ? 'captcha' : (codeError ?? deadCode);
    const invalid = shownError === 'wrong' || shownError === 'short' || dead;
    return (
      <Body>
        <Heading>Check your email</Heading>
        <Lead>
          We sent a 6-digit code to <strong>{email}</strong>. It works for 10 minutes.
        </Lead>
        <Form
          onSubmit={(e) => {
            e.preventDefault();
            if (dead) resendKey();
            else if (retry) retryCheck();
            else check(code);
          }}
          noValidate
        >
          <FieldLabel htmlFor='sign-in-code'>Code</FieldLabel>
          <CodeBox>
            {Array.from({ length: CODE_LENGTH }, (_, index) => (
              <Cell
                key={index}
                aria-hidden='true'
                className={cls({
                  at: codeFocused && index === Math.min(code.length, CODE_LENGTH - 1),
                  invalid,
                })}
              >
                {code[index] ?? ''}
              </Cell>
            ))}
            <CodeField
              ref={codeField}
              id='sign-in-code'
              name='code'
              inputMode='numeric'
              autoComplete='one-time-code'
              pattern='[0-9]*'
              value={code}
              disabled={dead}
              aria-invalid={invalid}
              aria-describedby={shownError ? 'sign-in-code-error' : undefined}
              onFocus={() => setCodeFocused(true)}
              onBlur={() => setCodeFocused(false)}
              onChange={(e) => changeCode(e.target.value)}
            />
          </CodeBox>
          {shownError && (
            <ErrorLine id='sign-in-code-error' role='alert'>
              {codeErrorText(shownError, google)}
            </ErrorLine>
          )}
          {(shownError === 'resendLimit' || shownError === 'paused') && google && (
            <GoogleRow>{googleKey}</GoogleRow>
          )}
          {resent && !shownError && (
            <SentNote role='status'>New code sent. Only the latest one works.</SentNote>
          )}
          <MainKey
            type='submit'
            disabled={busy !== null || (dead && (resendState === 'wait' || resendState === 'checking'))}
          >
            {mainLabel}
          </MainKey>
        </Form>
        <Links>
          <LinkKey
            onClick={() => {
              setCodeError(null);
              setStep({ kind: 'start' });
            }}
          >
            Use another email
          </LinkKey>
          {resendState === 'wait' ? (
            <Waiting>Resend in {clock(secondsLeft)}</Waiting>
          ) : (
            <LinkKey disabled={busy !== null || resendState === 'checking'} onClick={resendKey}>
              {RESEND_LINK[resendState]}
            </LinkKey>
          )}
        </Links>
        {captcha}
      </Body>
    );
  }

  if (step.kind === 'google')
    return (
      <Body>
        <Centered role='status'>
          <Spinner />
          <Heading>Waiting for Google…</Heading>
          <Lead>
            {phone
              ? 'Finish in the Google tab, then come back.'
              : 'Finish signing in in the Google window. The synth keeps playing here.'}
          </Lead>
          <QuietKey onClick={cancelGoogle}>Cancel</QuietKey>
        </Centered>
      </Body>
    );

  if (step.kind === 'googleError') {
    const { title, text } = GOOGLE_ERRORS[step.error];
    return (
      <Body>
        <Centered role='alert'>
          <Alert />
          <Heading>{title}</Heading>
          <Lead>{text(phone)}</Lead>
        </Centered>
        <GoogleRow>
          <GoogleKey onClick={startGoogle}>Try Google again</GoogleKey>
        </GoogleRow>
        <Links style={{ justifyContent: 'center' }}>
          <LinkKey onClick={() => setStep({ kind: 'start' })}>Sign in with email instead</LinkKey>
        </Links>
      </Body>
    );
  }

  return (
    <Body>
      <Centered role='status'>
        <Spinner />
        <Heading>Signing in…</Heading>
      </Centered>
    </Body>
  );
};

// The dialog of the sign-in (a sheet from the bottom on a phone); its steps start again at every opening
export const SignInDialog = () => {
  const [{ $signInOpen }, { closeSignIn }] = useAccount();
  const open = useBehaviorSubject($signInOpen);
  const phone = useIsMobile();
  const inset = useKeyboardInset(open && phone);
  return (
    <Sheet
      title='Sign in'
      open={open}
      onCancel={closeSignIn}
      width={phone ? '100%' : 400}
      destroyOnHidden
      // the address at once on a desktop (antd focuses its panel as it opens); on a phone the keyboard would hide
      // the dialog before it is read
      afterOpenChange={(opened) => {
        if (opened && !phone) document.getElementById(EMAIL_ID)?.focus();
      }}
      className={cls({ phone })}
      style={phone ? ({ '--keyboard-inset': `${inset}px` } as React.CSSProperties) : undefined}
    >
      <Steps />
    </Sheet>
  );
};
