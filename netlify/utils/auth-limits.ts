import type postgres from 'postgres';
import { db } from './db';
import { env, envNumber } from './env';
import { sha256 } from './http';
import { causeOf, reportError } from './report';

// The limits of a sign-in, counted in the DB (a function keeps no state between requests): the attempts of a kind by
// a key, a hash salted as an IP's (auth_attempts, cleaned a day later by cleanup.mts). An email gets a code once a
// minute at most and EMAILS_PER_DAY a day; an IP (getIpHash) sends SENDS_PER_HOUR codes an hour and SENDS_PER_IP_DAY a
// day, checks CHECKS_PER_HOUR codes and starts GOOGLE_PER_HOUR sign-ins with Google an hour; all IPs together send
// SENDS_TOTAL_PER_DAY codes a day, under the daily quota of the mail service (one who changes IPs and addresses would
// spend it: then no one gets a code until the next day; the code that reaches QUOTA_WARNING of them is told to Error
// Tracking). A code counts from before its email goes and is taken back where it didn't go out; a check counts whatever
// its answer. Both are counted once Turnstile took their token (auth.mts): a request without one counts nothing
type AttemptKind = 'email' | 'send' | 'check' | 'google';

const sendsTotalPerDay = envNumber('AUTH_SENDS_TOTAL_PER_DAY', 100);
const QUOTA_WARNING = 0.8;

export const AUTH_LIMITS = {
  emailInterval: 60,
  emailsPerDay: envNumber('AUTH_EMAILS_PER_DAY', 10),
  sendsPerHour: envNumber('AUTH_SENDS_PER_HOUR', 10),
  sendsPerIpDay: envNumber('AUTH_SENDS_PER_IP_DAY', 20),
  sendsTotalPerDay,
  // the code of the day that tells the codes running out
  sendsTotalWarning: Math.ceil(sendsTotalPerDay * QUOTA_WARNING),
  checksPerHour: envNumber('AUTH_CHECKS_PER_HOUR', 30),
  googlePerHour: envNumber('AUTH_GOOGLE_PER_HOUR', 30),
};

// the key of an address: lower case as Better Auth keeps it, salted
export const emailKey = (email: string) =>
  sha256(`email:${email.trim().toLowerCase()}:${env('IP_HASH_SALT')}`);

type Sql = postgres.TransactionSql;

// the codes sent to an address in the last day, and the seconds since the last one (none: null)
const emailAttempts = async (sql: Sql, key: string) => {
  const [row] = await sql<{ day: number; since: number | null }[]>`
    SELECT count(*)::int AS day, extract(epoch FROM now() - max(created_at))::float8 AS since
    FROM auth_attempts
    WHERE kind = 'email' AND key_hash = ${key} AND created_at > now() - interval '1 day'`;
  return { day: row?.day ?? 0, since: row?.since ?? null };
};

// the codes sent from an IP in the last hour and in the last day
const ipSends = async (sql: Sql, ipHash: string) => {
  const [row] = await sql<{ hour: number; day: number }[]>`
    SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour, count(*)::int AS day
    FROM auth_attempts
    WHERE kind = 'send' AND key_hash = ${ipHash} AND created_at > now() - interval '1 day'`;
  return { hour: row?.hour ?? 0, day: row?.day ?? 0 };
};

// the codes sent from every IP in the last day. Counted under no lock of its own: every send of the site would wait
// for the others. Sends counted at once may each find the last room and go over it by their number, which the room
// left under the quota of the mail service takes
const totalSends = async (sql: Sql) => {
  const [row] = await sql<{ total: number }[]>`
    SELECT count(*)::int AS total FROM auth_attempts
    WHERE kind = 'send' AND created_at > now() - interval '1 day'`;
  return row?.total ?? 0;
};

// the attempts of a kind by a key in the last hour
const attemptsLastHour = async (sql: Sql, kind: AttemptKind, key: string) => {
  const [row] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM auth_attempts
    WHERE kind = ${kind} AND key_hash = ${key} AND created_at > now() - interval '1 hour'`;
  return row?.count ?? 0;
};

interface Attempt {
  kind: AttemptKind;
  key: string;
}

// `attempts` counted and written in one transaction, under a lock of each key taken in their order (always the same:
// no deadlock): requests at once are counted one after the other, never all let in where the limit has room for one
// (a count, then a write, let them all in). `run` reads the counts and says whether what they count happens (a
// refusal: it happens not): written only then, `at` the moment of the rows (as text: a Date has no microseconds).
// Nothing slow runs under the locks (an email: sendCounted); a lock waited for over LOCK_TIMEOUT fails the
// request
const LOCK_TIMEOUT = '5s';
const counted = async <T>(
  attempts: Attempt[],
  run: (sql: Sql) => Promise<{ result: T; happened: boolean }>
) =>
  db().begin(async (sql) => {
    await sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`;
    for (const { kind, key } of attempts)
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`${kind}:${key}`}))`;
    const { result, happened } = await run(sql);
    let at: string | null = null;
    if (happened)
      for (const { kind, key } of attempts) {
        const [row] = await sql<{ at: string }[]>`
          INSERT INTO auth_attempts (kind, key_hash) VALUES (${kind}, ${key}) RETURNING created_at::text AS at`;
        at ??= row?.at ?? null;
      }
    return { result, at };
  }) as Promise<{ result: T; at: string | null }>;

// the rows of `attempts` written at `at` taken back, one of each (rows of a kind, a key and a moment are alike to a
// count: any one of them goes). Where that fails they stay counted (the safe side): logged and told, never thrown
const release = async (attempts: Attempt[], at: string | null) => {
  if (at === null) return;
  try {
    const sql = db();
    for (const { kind, key } of attempts)
      await sql`
        DELETE FROM auth_attempts WHERE ctid = (
          SELECT ctid FROM auth_attempts
          WHERE kind = ${kind} AND key_hash = ${key} AND created_at = ${at}::timestamptz LIMIT 1)`;
  } catch (error) {
    const cause = causeOf(error);
    console.error(`[auth] the attempts of a code not sent stay counted: ${cause}`);
    void reportError(error, { fn: 'auth', fingerprint: `server:auth:release:${cause}` });
  }
};

export type CodeRefusal =
  | { code: 'TOO_SOON'; retryAfter: number }
  | { code: 'TOO_MANY_EMAILS' }
  | { code: 'TOO_MANY_REQUESTS' }
  | { code: 'EMAILS_PAUSED' };

// a refusal of a code (none: room for it), and the codes of every IP in the last day
const codeRefusal = async (
  sql: Sql,
  key: string,
  ipHash: string
): Promise<{ refused: CodeRefusal | null; total: number }> => {
  const [{ day, since }, sends, total] = await Promise.all([
    emailAttempts(sql, key),
    ipSends(sql, ipHash),
    totalSends(sql),
  ]);
  const refused = (): CodeRefusal | null => {
    if (since !== null && since < AUTH_LIMITS.emailInterval)
      return { code: 'TOO_SOON', retryAfter: Math.ceil(AUTH_LIMITS.emailInterval - since) };
    if (day >= AUTH_LIMITS.emailsPerDay) return { code: 'TOO_MANY_EMAILS' };
    if (sends.hour >= AUTH_LIMITS.sendsPerHour || sends.day >= AUTH_LIMITS.sendsPerIpDay)
      return { code: 'TOO_MANY_REQUESTS' };
    if (total >= AUTH_LIMITS.sendsTotalPerDay) return { code: 'EMAILS_PAUSED' };
    return null;
  };
  return { refused: refused(), total };
};

// a code to the address of `key` from the IP of `ipHash`: `send` where the limits of both have room for it (else
// their refusal; `total` the codes of the day before it). Counted before it goes, the locks let go then: held over its
// email (up to 8 s) they made the sends of one IP wait, the one after failed at LOCK_TIMEOUT. Taken back where it didn't go out (`sent` false, or thrown); a function stopped as it goes leaves it
// counted (it may have gone)
export const sendCounted = async <T extends { sent: boolean }>(
  key: string,
  ipHash: string,
  send: () => Promise<T>
): Promise<{ refused: CodeRefusal; sent?: undefined } | { refused: null; sent: T; total: number }> => {
  const attempts: Attempt[] = [
    { kind: 'email', key },
    { kind: 'send', key: ipHash },
  ];
  const { result, at } = await counted(attempts, async (sql) => {
    const counts = await codeRefusal(sql, key, ipHash);
    return { result: counts, happened: counts.refused === null };
  });
  if (result.refused) return { refused: result.refused };
  let sent: T;
  try {
    sent = await send();
  } catch (error) {
    await release(attempts, at);
    throw error;
  }
  if (!sent.sent) await release(attempts, at);
  return { refused: null, sent, total: result.total };
};

// an attempt of `kind` by `key`, written where the last hour has room for it (`limit` an hour): false, none written
export const takeAttempt = async (kind: 'check' | 'google', key: string, limit: number) =>
  (
    await counted([{ kind, key }], async (sql) => {
      const room = (await attemptsLastHour(sql, kind, key)) < limit;
      return { result: room, happened: room };
    })
  ).result;
