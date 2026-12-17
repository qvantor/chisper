import type { Context } from '@netlify/functions';

// The errors of the server in PostHog (Error Tracking of the project of the synth, whose client is analytics.ts of the
// app): an `$exception` a report, sent to its capture API by a fetch (no SDK). Off without the key of the project
// (NX_PUBLIC_ANALYTICS_KEY: the functions read it too) and out of the production context of a deploy, so in the specs
// and in `netlify dev` (none: no Netlify global; 'dev'). Nothing of a user: no address, no code, no id, no IP in a
// message (`scrub`), one distinct id `server` and no person, no geo (the project discards the IP, which is Netlify's
// anyway). A fingerprint groups the reports of a cause (`server:` first); an instance sends one REPEATS times in
// WINDOW_MS at most (a DB that is down: a handful of reports, not one a request). Nothing waits for it: a failure of
// its request is swallowed, and it goes to `waitUntil` of the request (a scheduled function awaits it)

const CAPTURE_URL = 'https://eu.i.posthog.com/batch/';
const TIMEOUT_MS = 2000;
export const REPEATS = 5;
export const WINDOW_MS = 10 * 60 * 1000;
const MAX_MESSAGE = 1000;
const MAX_FRAMES = 50;

type Value = string | number | boolean | null;

export interface Report {
  // the function, or the part of the server, that failed
  fn: string;
  fingerprint: string;
  // a warning: nothing failed yet (a quota that runs out)
  level?: 'error' | 'warning';
  [key: string]: Value | undefined;
}

const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g;
const CODE = /\b\d{6}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;

// a text of a log without an address or a code of a sign-in in it
export const redact = (text: string) => text.replace(EMAIL, '<email>').replace(CODE, '<code>');

// a text of a report: no address, code, id (of a user, a session, a preset) nor IP, at most MAX_MESSAGE long
export const scrub = (text: string) =>
  redact(text.replace(UUID, '<id>')).replace(IPV4, '<ip>').slice(0, MAX_MESSAGE);

// the code of an error of a closed list of its library (a code of Postgres, an errno of Node): none of another shape
const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{2,24}$/.test(code) ? code : null;
};

// the cause of an error in a fingerprint: its type, and its code where it has one (ECONNREFUSED, 57P01…)
export const causeOf = (error: unknown) => {
  const type = error instanceof Error ? error.name || 'Error' : 'Error';
  const code = codeOf(error);
  return code ? `${type}:${code}` : type;
};

// `    at fn (file:1:2)`, `    at file:1:2`, `    at async fn (file:1:2)`
const FRAME = /^\s*at (?:async )?(?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/;

// the frames of a stack of V8 as Error Tracking takes them: the outermost first
const framesOf = (stack: string | undefined) =>
  (stack ?? '')
    .split('\n')
    .flatMap((line) => {
      const match = FRAME.exec(line);
      if (!match) return [];
      const [, name, file, lineno, colno] = match;
      const filename = file.startsWith('file://') ? file.slice(7) : file;
      return [
        {
          platform: 'node:javascript',
          function: name ?? '?',
          filename,
          lineno: Number(lineno),
          colno: Number(colno),
          in_app: !filename.startsWith('node:') && !filename.includes('node_modules/'),
        },
      ];
    })
    .slice(0, MAX_FRAMES)
    .reverse();

const exceptionOf = (error: unknown) => {
  const own = error instanceof Error;
  return {
    type: own ? error.name || 'Error' : 'Error',
    value: scrub(own ? error.message : String(error)),
    mechanism: { handled: true, synthetic: !own, type: 'generic' },
    stacktrace: { type: 'raw', frames: own ? framesOf(error.stack) : [] },
  };
};

// the reports of each fingerprint in the last WINDOW_MS, of this instance
const sent = new Map<string, number[]>();

const allowed = (fingerprint: string, now: number) => {
  const times = (sent.get(fingerprint) ?? []).filter((time) => now - time < WINDOW_MS);
  const room = times.length < REPEATS;
  if (room) times.push(now);
  sent.set(fingerprint, times);
  return room;
};

// (specs)
export const resetReports = () => sent.clear();

// the context of the request being answered (none outside one, and in the specs)
const currentContext = () =>
  (globalThis as { Netlify?: { context: Context | null } }).Netlify?.context ?? null;

// `error` to Error Tracking where it is on; the promise of its request, which never rejects
export const reportError = (
  error: unknown,
  { fn, fingerprint, level = 'error', ...rest }: Report,
  given?: Context | null
): Promise<void> => {
  const context = given ?? currentContext();
  const key = process.env.NX_PUBLIC_ANALYTICS_KEY;
  if (!key || context?.deploy?.context !== 'production' || !allowed(fingerprint, Date.now()))
    return Promise.resolve();
  const properties: Record<string, unknown> = {
    $exception_list: [exceptionOf(error)],
    $exception_level: level,
    $exception_fingerprint: fingerprint,
    $process_person_profile: false,
    $geoip_disable: true,
    $lib: 'chisper-server',
    source: 'server',
    fn,
    deploy: context.deploy.id,
  };
  const code = codeOf(error);
  if (code) properties['code'] = code;
  for (const [name, value] of Object.entries(rest))
    if (value !== undefined) properties[name] = typeof value === 'string' ? scrub(value) : value;
  let sending: Promise<void>;
  try {
    sending = fetch(CAPTURE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: key,
        batch: [
          { event: '$exception', distinct_id: 'server', timestamp: new Date().toISOString(), properties },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).then(
      () => undefined,
      () => undefined
    );
  } catch {
    return Promise.resolve();
  }
  try {
    context.waitUntil?.(sending);
  } catch {
    // (the request is answered already: the instance may still send it)
  }
  return sending;
};

// a scheduled function whose failure is reported (and thrown on: Netlify logs it)
export const scheduled =
  (fn: string, run: () => Promise<void>) =>
  async (_req?: Request, context?: Context): Promise<void> => {
    try {
      await run();
    } catch (error) {
      await reportError(error, { fn, fingerprint: `server:${fn}:${causeOf(error)}` }, context);
      throw error;
    }
  };
