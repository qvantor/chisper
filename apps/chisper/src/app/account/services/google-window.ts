// The sign-in with Google in a window of its own (a tab on a phone): the synth plays on here. /auth/google of the
// function starts it, Google's answer sets the cookie of the session, and its last page (/auth/done) tells this tab
// on a BroadcastChannel "signed in" or what went wrong, nothing more (Google cuts the window off its opener), then
// closes. A window closed by hand tells nothing: the dialog has Cancel

// the channel of the page /auth/done (AUTH_CHANNEL of netlify/functions/auth.mts)
export const AUTH_CHANNEL = 'chisper-auth';

type GoogleResult = 'ok' | 'denied' | 'failed';

const RESULTS: GoogleResult[] = ['ok', 'denied', 'failed'];

const FEATURES = 'popup,width=480,height=640';

// opened in the handler of the click (Safari blocks a window opened later); null: the browser blocked it
export const openGoogleWindow = () => window.open('/auth/google', 'chisper-google', FEATURES);

// what the window tells, until `signal` aborts (Cancel, the dialog closed)
const googleResult = (signal: AbortSignal) =>
  new Promise<GoogleResult>((resolve) => {
    if (typeof BroadcastChannel === 'undefined' || signal.aborted) return;
    const channel = new BroadcastChannel(AUTH_CHANNEL);
    const stop = () => channel.close();
    signal.addEventListener('abort', stop, { once: true });
    channel.onmessage = ({ data }: MessageEvent) => {
      const result = (data as { type?: unknown; result?: unknown } | null)?.result;
      if (
        (data as { type?: unknown } | null)?.type !== AUTH_CHANNEL ||
        !RESULTS.includes(result as GoogleResult)
      )
        return;
      stop();
      signal.removeEventListener('abort', stop);
      resolve(result as GoogleResult);
    };
  });

// The result of the window, or a session found back on this tab: a phone's tab of Google may never tell (closed by
// hand after the sign-in, a browser without the channel), so each return to this tab asks for the session. Its
// listener and its channel go with its result (or with `signal`): no request at every later return to the tab
export const waitForGoogle = (signal: AbortSignal, hasSession: () => Promise<boolean>) =>
  new Promise<GoogleResult>((resolve) => {
    if (signal.aborted) return;
    const own = new AbortController();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      hasSession().then(
        (yes) => {
          if (yes) settle('ok');
        },
        () => undefined
      );
    };
    const stop = () => {
      own.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
    const settle = (result: GoogleResult) => {
      if (own.signal.aborted) return;
      stop();
      signal.removeEventListener('abort', stop);
      resolve(result);
    };
    signal.addEventListener('abort', stop, { once: true });
    document.addEventListener('visibilitychange', onVisible);
    googleResult(own.signal).then(settle);
  });
