import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { MailError } from './auth-mail';
import { siteOrigins } from './auth-origins';
import { CODE_LENGTH, CODE_TTL_SECONDS } from './code-mail';
import { db } from './db';
import { causeOf, redact, reportError } from './report';
import { SESSION_COOKIE_PATH, SESSION_COOKIE_PREFIX } from './session';

// Accounts (Better Auth, its version pinned): a code by email (emailOTP), Google. The function auth.mts takes the
// requests a page may make, checks Turnstile on a code sent and a code checked (before our limits: a request without a
// token counts nothing) and gives them to the handler; its secrets are those of the Production context of Netlify
// alone, so a deploy preview has no accounts (getAuth: null).

const DAY = 24 * 60 * 60;
// a session lasts 30 days from its last renewal, renewed once a day at most (a request of /api/me); deleting the
// account takes a sign-in of the last day
const SESSION_TTL_SECONDS = 30 * DAY;
const SESSION_RENEWAL_SECONDS = DAY;
const FRESH_SECONDS = DAY;
// a code (CODE_LENGTH digits, CODE_TTL_SECONDS: code-mail.ts, which says them): 3 tries, the last one sent alone
// works (a new one replaces it)
const CODE_ATTEMPTS = 3;

type SignInMethod = 'email' | 'google';

// the page the sign-in with Google ends on, in its window (auth.mts)
export const AUTH_DONE_PATH = '/auth/done';

// the ids of the presets and the clips of the account a request deleted, once its transaction is over (auth.mts purges
// their tags from the CDN): Better Auth calls beforeDelete with the user alone, the request knows them this way
export interface Deleted {
  presets: string[];
  clips: string[];
}
export const deletion = new AsyncLocalStorage<{ deleted?: Deleted }>();

// whether the email of a code went out: Better Auth answers 200 whatever its sending did, auth.mts answers 502
export const mailing = new AsyncLocalStorage<{ sent: boolean }>();

// the text of an error of Better Auth in a fingerprint: no number (a limit, a time), at most 60 characters
const causeOfMessage = (message: string) =>
  redact(message)
    .replace(/\d+/g, '#')
    .replace(/[^\w#<>.-]+/g, ' ')
    .trim()
    .slice(0, 60);

// what Better Auth logs, in the log of the function (its message alone, no address nor code in it) and its errors in
// Error Tracking (but a code alone, INTERNAL_SERVER_ERROR, account_not_linked: logged after its cause, its answer tells
// it, to the synth or to the window of Google); the details it gives are never logged
const logAuth = (level: 'debug' | 'info' | 'warn' | 'error', message: string) => {
  const text = redact(String(message));
  console[level === 'error' ? 'error' : 'warn'](`[auth] ${text}`);
  if (level !== 'error' || /^[A-Za-z_]+$/.test(text)) return;
  void reportError(new Error(text), {
    fn: 'auth',
    fingerprint: `server:auth:better-auth:${causeOfMessage(text)}`,
  });
};

// the tokens of Google are of no use to us: an account keeps none (nor a password: there are none)
const NO_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
  password: null,
};

// a hash no one undoes without the secret (a code is 6 digits: their plain sha256 is undone at once)
const keyed = (secret: string, value: string) =>
  createHmac('sha256', secret).update(value).digest('base64url');

// an identifier of a verification as the DB keeps it (`<type>-otp-<address>` of a code, a state of Google)
const storedIdentifier = (secret: string, identifier: string) => keyed(secret, `identifier:${identifier}`);

// The account deleted in one transaction of ours: its sessions and accounts by their foreign keys, the codes of its
// address, its presets, clips and Favorites by theirs (their ids are for the purge of the CDN). A preset of the site
// stays, of no one: one of the synth (factory), one a row of a pack plays (the cascade would take the row out of its
// pack, whose pages keep it). A public one stays public; a private one stays as deleted to everyone: hidden and private
// (a row of no one is private only so: 012_private.sql), it holds neither a public name nor a public sound (once
// 013_private_unique.sql dropped the unique keys of the whole table), the pages
// of its pack lose it at their next build (the API of the packs has it no more already). So does a public clip another
// plays: one a row of a pack plays (pack_items holds it: its notes are the pack's), one a preset of someone else or of
// no one opens with, but one hidden here (a private clip never is: followClips of presets.mts). Any other preset or
// clip goes, a private one was as deleted to anyone else already. A clip someone else saved again is its own still:
// their link of it goes (saveClip of clips.mts). The user locked first: a preset or a clip saved under it meanwhile
// waits and then fails (its user gone), or was saved before and is among the ids. Then its clips: a preset of someone
// else that takes one meanwhile waits for the check, then has it or fails, never loses it to the cascade. A save of the
// owner holding one of its clips as it waits for the user (a preset with its clip) is a deadlock the DB ends in a
// second, one of the two failing. A user no more (a deletion at once) deletes nothing
const deleteAccountRows = (userId: string, email: string, secret: string) =>
  db().begin(async (sql): Promise<Deleted> => {
    const [user] = await sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    if (!user) return { presets: [], clips: [] };
    await sql`SELECT id FROM clips WHERE owner_id = ${userId} ORDER BY id FOR UPDATE`;
    const kept = () => sql`
      owner_id = ${userId} AND (factory OR EXISTS (SELECT 1 FROM pack_items WHERE preset_id = presets.id))`;
    // (never answered to anyone: no tag to purge)
    const hidden = await sql<{ id: string }[]>`
      UPDATE presets SET owner_id = NULL, hidden = true WHERE ${kept()} AND private RETURNING id`;
    await sql`UPDATE presets SET owner_id = NULL WHERE ${kept()}`;
    await sql`
      UPDATE clips SET owner_id = NULL
      WHERE owner_id = ${userId} AND NOT private AND (
        EXISTS (SELECT 1 FROM pack_items WHERE clip_id = clips.id)
        OR EXISTS (
          SELECT 1 FROM presets
          WHERE clip_id = clips.id AND owner_id IS DISTINCT FROM ${userId}
            AND id <> ALL(${hidden.map(({ id }) => id)}::uuid[])))`;
    const presets = await sql<{ id: string }[]>`SELECT id FROM presets WHERE owner_id = ${userId}`;
    const clips = await sql<{ id: string }[]>`SELECT id FROM clips WHERE owner_id = ${userId}`;
    await sql`
      DELETE FROM verifications WHERE identifier = ${storedIdentifier(secret, `sign-in-otp-${email}`)}`;
    await sql`DELETE FROM users WHERE id = ${userId}`;
    return { presets: presets.map(({ id }) => id), clips: clips.map(({ id }) => id) };
  });

interface AuthSettings {
  // the origin of the site (BETTER_AUTH_URL): the base of Better Auth, Google's redirect
  baseURL: string;
  // BETTER_AUTH_SECRET: signs the cookies, keys the hashes of the codes, encrypts what Better Auth encrypts
  secret: string;
  google?: { clientId: string; clientSecret: string };
  database: NonNullable<BetterAuthOptions['database']>;
  sendCode: (email: string, code: string) => Promise<void>;
}

const authOptions = ({ baseURL, secret, google, database, sendCode }: AuthSettings) => {
  const origin = new URL(baseURL).origin;
  return {
    appName: 'Chisper',
    baseURL: origin,
    basePath: '/api/auth',
    secret,
    trustedOrigins: siteOrigins(origin),
    database,
    telemetry: { enabled: false },
    // our limits are counted in the DB by hashes (auth-limits.ts): Better Auth's are kept by the raw IP
    rateLimit: { enabled: false },
    logger: { level: 'warn', log: logAuth },
    // an error of the sign-in with Google, wherever it happens, ends on the page that tells the synth
    onAPIError: { errorURL: `${origin}${AUTH_DONE_PATH}` },
    user: {
      modelName: 'users',
      fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' },
      deleteUser: {
        enabled: true,
        // the account goes in our transaction, once Better Auth has checked the session and its age: its own
        // deletion after it finds nothing left (its steps and ours were not one transaction)
        beforeDelete: async (user) => {
          const deleted = await deleteAccountRows(user.id, user.email, secret);
          const held = deletion.getStore();
          if (held) held.deleted = deleted;
        },
      },
    },
    session: {
      modelName: 'sessions',
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      expiresIn: SESSION_TTL_SECONDS,
      updateAge: SESSION_RENEWAL_SECONDS,
      freshAge: FRESH_SECONDS,
      // every request reads the session in the DB: a sign-out or a deletion holds at once
      cookieCache: { enabled: false },
      additionalFields: { method: { type: 'string', required: false, input: false } },
    },
    account: {
      modelName: 'accounts',
      fields: {
        accountId: 'account_id',
        providerId: 'provider_id',
        userId: 'user_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      encryptOAuthTokens: true,
      updateAccountOnSignIn: false,
      // Google joins the account of its address only when it says it verified it (no trusted provider)
      accountLinking: { enabled: true, trustedProviders: [], allowDifferentEmails: false },
    },
    verification: {
      modelName: 'verifications',
      fields: { expiresAt: 'expires_at', createdAt: 'created_at', updatedAt: 'updated_at' },
      // an address isn't in the identifier of its code (nor a state of Google in its own): their HMAC by the secret is
      storeIdentifier: { hash: async (identifier) => storedIdentifier(secret, identifier) },
    },
    socialProviders: google
      ? {
          google: {
            clientId: google.clientId,
            clientSecret: google.clientSecret,
            disableDefaultScope: true,
            scope: ['openid', 'email', 'profile'],
            prompt: 'select_account',
          },
        }
      : {},
    advanced: {
      // `__Secure-`, of /api alone, no Domain (SESSION_COOKIE_PATH of session.ts); HttpOnly and SameSite=Lax as always
      useSecureCookies: false,
      cookiePrefix: SESSION_COOKIE_PREFIX,
      defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: 'lax', path: SESSION_COOKIE_PATH },
      // a session keeps no IP nor user agent: IPs are only salted hashes here (auth-limits.ts)
      ipAddress: { disableIpTracking: true },
      database: { generateId: 'uuid', validateSchema: false },
    },
    databaseHooks: {
      user: {
        // the name of a Google account is kept, its picture isn't
        create: { before: async (user) => ({ data: { ...user, image: null } }) },
        update: { before: async (user) => ({ data: { ...user, image: null } }) },
      },
      session: {
        create: {
          before: async (session, ctx) => ({
            data: {
              ...session,
              ipAddress: null,
              userAgent: null,
              method: (ctx?.path?.startsWith('/callback') ? 'google' : 'email') satisfies SignInMethod,
            },
          }),
        },
      },
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_TOKENS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_TOKENS } }) },
      },
    },
    plugins: [
      emailOTP({
        otpLength: CODE_LENGTH,
        expiresIn: CODE_TTL_SECONDS,
        allowedAttempts: CODE_ATTEMPTS,
        resendStrategy: 'rotate',
        storeOTP: { hash: async (code) => keyed(secret, `otp:${code}`) },
        // awaited (no background task) in the request, which tells whether it went out (`mailing`: Better Auth
        // swallows an error of it)
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== 'sign-in') return;
          try {
            await sendCode(email, otp);
            const mail = mailing.getStore();
            if (mail) mail.sent = true;
          } catch (error) {
            const text = redact(error instanceof Error ? error.message : 'The email was not sent');
            console.error(`[auth] ${text}`);
            // the quota of the service, a token that works no more, the service down: told apart by their status
            const cause = error instanceof MailError ? (error.status ?? error.reason) : causeOf(error);
            void reportError(error instanceof Error ? error : new Error(text), {
              fn: 'auth',
              fingerprint: `server:auth:mail:${cause}`,
            });
          }
        },
      }),
    ],
  } satisfies BetterAuthOptions;
};

export const createAuth = (settings: AuthSettings) => betterAuth(authOptions(settings));
export type Auth = ReturnType<typeof createAuth>;
