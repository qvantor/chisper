import { memoryAdapter } from 'better-auth/adapters/memory';
import { hashSessionTokens } from './auth-adapter';
import { sha256 } from './http';

type Rows = Record<string, unknown>[];

const setup = () => {
  const memory: Record<'session' | 'verification', Rows> = { session: [], verification: [] };
  const adapter = hashSessionTokens(memoryAdapter(memory)({}));
  return { memory, adapter };
};

const session = (token: string, userId = 'u1') => ({
  token,
  userId,
  expiresAt: new Date(Date.now() + 60_000),
  createdAt: new Date(),
  updatedAt: new Date(),
});

it('writes the hash of the token of a session and gives its caller the token', async () => {
  const { memory, adapter } = setup();
  const created = await adapter.create<Record<string, unknown>>({ model: 'session', data: session('raw') });
  expect(created['token']).toBe('raw');
  expect(memory.session[0]['token']).toBe(sha256('raw'));
});

it('finds a session by its token, never by the hash a dump has', async () => {
  const { adapter } = setup();
  await adapter.create({ model: 'session', data: session('raw') });
  const found = await adapter.findOne<Record<string, unknown>>({
    model: 'session',
    where: [{ field: 'token', value: 'raw' }],
  });
  expect(found?.['token']).toBe('raw');
  expect(
    await adapter.findOne({ model: 'session', where: [{ field: 'token', value: sha256('raw') }] })
  ).toBeNull();
});

it('leaves the hashes of tokens a call didn’t name', async () => {
  const { adapter } = setup();
  await adapter.create({ model: 'session', data: session('a') });
  await adapter.create({ model: 'session', data: session('b') });
  const rows = await adapter.findMany<Record<string, unknown>>({
    model: 'session',
    where: [{ field: 'userId', value: 'u1' }],
  });
  expect(rows.map(({ token }) => token).sort()).toEqual([sha256('a'), sha256('b')].sort());
  const named = await adapter.findMany<Record<string, unknown>>({
    model: 'session',
    where: [{ field: 'token', operator: 'in', value: ['a'] }],
  });
  expect(named.map(({ token }) => token)).toEqual(['a']);
});

it('updates and deletes by the token', async () => {
  const { memory, adapter } = setup();
  await adapter.create({ model: 'session', data: session('a') });
  await adapter.create({ model: 'session', data: session('b') });
  const later = new Date(Date.now() + 120_000);
  const updated = await adapter.update<Record<string, unknown>>({
    model: 'session',
    where: [{ field: 'token', value: 'a' }],
    update: { expiresAt: later },
  });
  expect(updated?.['token']).toBe('a');
  expect(memory.session.find(({ token }) => token === sha256('a'))?.['expiresAt']).toEqual(later);
  expect(await adapter.count({ model: 'session', where: [{ field: 'token', value: 'b' }] })).toBe(1);
  await adapter.delete({ model: 'session', where: [{ field: 'token', value: 'a' }] });
  await adapter.deleteMany({ model: 'session', where: [{ field: 'token', operator: 'in', value: ['b'] }] });
  expect(memory.session).toEqual([]);
});

it('hashes inside a transaction too', async () => {
  const { memory, adapter } = setup();
  await adapter.transaction(async (trx) => {
    await trx.create({ model: 'session', data: session('raw') });
  });
  expect(memory.session[0]['token']).toBe(sha256('raw'));
});

it('leaves the other models as they are', async () => {
  const { memory, adapter } = setup();
  const data = {
    identifier: 'id',
    value: 'v',
    expiresAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await adapter.create({ model: 'verification', data });
  expect(memory.verification[0]).toMatchObject({ identifier: 'id', value: 'v' });
});
