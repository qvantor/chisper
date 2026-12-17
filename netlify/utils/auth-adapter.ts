import type { DBAdapter, DBTransactionAdapter, Where } from 'better-auth';
import { sha256 } from './http';

// The tokens of the sessions are in the DB as their sha256 only: a dump of it (a leak, a backup) signs no one in.
// Better Auth keeps a token as it is and looks a session up by it, so this wraps its adapter: the token a session is
// written with and the token of a condition become their hashes on the way in, and a row on the way out has the token
// its caller knows (the one it wrote or looked for: the cookie is set from the row a session is created as). A row
// whose token the call didn't name keeps its hash: a call with it again hashes it once more and finds nothing.

const isSession = (model: string) => model === 'session' || model === 'sessions';

type Row = Record<string, unknown>;

// the hashes of the tokens a call names, and those tokens
const tokensOf = (tokens: unknown[]) => {
  const known = new Map<string, string>();
  for (const token of tokens) if (typeof token === 'string') known.set(sha256(token), token);
  return known;
};

const hashValue = (value: Where['value']): Where['value'] => {
  if (typeof value === 'string') return sha256(value);
  if (Array.isArray(value))
    return value.map((item) => (typeof item === 'string' ? sha256(item) : item)) as string[];
  return value;
};

const hashWhere = (where: Where[] | undefined) =>
  where?.map((condition) =>
    condition.field === 'token' ? { ...condition, value: hashValue(condition.value) } : condition
  );

const tokensOfWhere = (where: Where[] | undefined) =>
  (where ?? [])
    .filter(({ field }) => field === 'token')
    .flatMap(({ value }) => (Array.isArray(value) ? value : [value]));

const restore = <T>(row: T, known: Map<string, string>): T => {
  if (!row || typeof row !== 'object') return row;
  const token = (row as Row)['token'];
  return typeof token === 'string' && known.has(token) ? ({ ...row, token: known.get(token) } as T) : row;
};

const hashData = (data: Row) =>
  typeof data['token'] === 'string' ? { ...data, token: sha256(data['token']) } : data;

type Adapter = DBAdapter | DBTransactionAdapter;

export const hashSessionTokens = <A extends Adapter>(adapter: A): A => {
  const base = adapter as DBAdapter;
  const wrapped: Partial<DBAdapter> = {
    create: async (args) => {
      if (!isSession(args.model)) return base.create(args);
      const known = tokensOf([(args.data as Row)['token']]);
      return restore(await base.create({ ...args, data: hashData(args.data as Row) }), known) as never;
    },
    findOne: async (args) => {
      if (!isSession(args.model)) return base.findOne(args);
      const known = tokensOf(tokensOfWhere(args.where));
      return restore(await base.findOne({ ...args, where: hashWhere(args.where) ?? [] }), known);
    },
    findMany: async <T>(args: Parameters<DBAdapter['findMany']>[0]) => {
      if (!isSession(args.model)) return base.findMany<T>(args);
      const known = tokensOf(tokensOfWhere(args.where));
      const rows = await base.findMany<T>({ ...args, where: hashWhere(args.where) });
      return rows.map((row) => restore(row, known));
    },
    count: async (args) =>
      isSession(args.model) ? base.count({ ...args, where: hashWhere(args.where) }) : base.count(args),
    update: async <T>(args: Parameters<DBAdapter['update']>[0]) => {
      if (!isSession(args.model)) return base.update<T>(args);
      const known = tokensOf([...tokensOfWhere(args.where), args.update['token']]);
      const row = await base.update<T>({
        ...args,
        where: hashWhere(args.where) ?? [],
        update: hashData(args.update),
      });
      return restore(row, known);
    },
    updateMany: async (args) =>
      isSession(args.model)
        ? base.updateMany({ ...args, where: hashWhere(args.where) ?? [], update: hashData(args.update) })
        : base.updateMany(args),
    delete: async (args) =>
      isSession(args.model)
        ? base.delete({ ...args, where: hashWhere(args.where) ?? [] })
        : base.delete(args),
    deleteMany: async (args) =>
      isSession(args.model)
        ? base.deleteMany({ ...args, where: hashWhere(args.where) ?? [] })
        : base.deleteMany(args),
    consumeOne: async (args) => {
      if (!isSession(args.model)) return base.consumeOne(args);
      const known = tokensOf(tokensOfWhere(args.where));
      return restore(await base.consumeOne({ ...args, where: hashWhere(args.where) ?? [] }), known);
    },
    incrementOne: async (args) => {
      if (!isSession(args.model)) return base.incrementOne(args);
      const known = tokensOf(tokensOfWhere(args.where));
      const set = args.set && hashData(args.set);
      return restore(await base.incrementOne({ ...args, where: hashWhere(args.where) ?? [], set }), known);
    },
  };
  // the adapter of a transaction is wrapped too: Better Auth writes through it inside one
  if ('transaction' in base && typeof base.transaction === 'function')
    wrapped.transaction = (callback) => base.transaction((trx) => callback(hashSessionTokens(trx)));
  return { ...adapter, ...wrapped } as A;
};
