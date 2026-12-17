import { kyselyAdapter } from '@better-auth/kysely-adapter';
import type { BetterAuthOptions } from 'better-auth';
import { Kysely } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import postgres from 'postgres';
import { type Auth, createAuth } from './auth';
import { hashSessionTokens } from './auth-adapter';
import { sendCodeMail } from './auth-mail';
import { authOrigin } from './auth-origins';

// Better Auth of the function: its settings of the env, its database (Kysely over postgres.js, the tokens of the
// sessions hashed), its emails (Mailtrap). Apart from auth.ts: specs mock this module (postgres.js reads import.meta)

let instance: Auth | null | undefined;

// Better Auth of the env of the function: none without its secrets (a deploy preview, a dev server without them),
// Turnstile's among them (auth.mts checks it on a code sent and on a code checked).
// Its connections are its own (a transaction holds one; ours, db.ts, are never asked for inside one), unprepared as
// those of db.ts: kysely-postgres-js asks for a prepared statement, postgres.js names none while its client says no
export const getAuth = (): Auth | null => {
  if (instance !== undefined) return instance;
  const { BETTER_AUTH_URL, BETTER_AUTH_SECRET, DATABASE_URL, TURNSTILE_SECRET } = process.env;
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = process.env;
  if (!BETTER_AUTH_URL || !BETTER_AUTH_SECRET || !DATABASE_URL || !TURNSTILE_SECRET || !authOrigin()) {
    instance = null;
    return instance;
  }
  const kysely = new Kysely<Record<string, never>>({
    dialect: new PostgresJSDialect({
      postgres: postgres(DATABASE_URL, { prepare: false, max: 2, idle_timeout: 20 }),
    }),
  });
  instance = createAuth({
    baseURL: BETTER_AUTH_URL,
    secret: BETTER_AUTH_SECRET,
    google:
      GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET
        ? { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET }
        : undefined,
    database: (options: BetterAuthOptions) =>
      hashSessionTokens(kyselyAdapter(kysely, { type: 'postgres', transaction: true })(options)),
    sendCode: sendCodeMail,
  });
  return instance;
};

// whether the sign-in with Google is configured
export const hasGoogle = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
