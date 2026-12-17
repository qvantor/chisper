import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { client } from '../utils';
import { BROWSER_REVALIDATE, LIST_CDN_CACHE } from '../utils/cdn-cache';
import { reportError } from '../utils/report';
import handler from '../functions/get-wavetables-list.mjs';
import { caller } from './helpers';

jest.mock('../utils', () => ({
  ...jest.requireActual('../utils'),
  client: { send: jest.fn() },
}));
jest.mock('../utils/report', () => ({ ...jest.requireActual('../utils/report'), reportError: jest.fn() }));
const reportErrorMock = reportError as jest.Mock;

const send = client.send as jest.Mock;
const call = caller(handler);

const answer = async () => {
  const { status, headers, body } = await call('GET', '/.netlify/functions/get-wavetables-list');
  return { status, headers, tree: body };
};

const page = (keys: string[], next?: string) => ({
  Contents: keys.map((Key) => ({ Key, Size: 1, ETag: '"x"', LastModified: new Date(0) })),
  IsTruncated: next !== undefined,
  NextContinuationToken: next,
});
const noOrder = () => Promise.reject(Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }));

// the bucket: its pages of the list in turn, order.json the keys of `order` (none: not there)
const bucket = (pages: object[], order?: string[]) =>
  send.mockImplementation((command) => {
    if (command instanceof GetObjectCommand)
      return order
        ? Promise.resolve({ Body: { transformToString: async () => JSON.stringify(order) } })
        : noOrder();
    return Promise.resolve(pages.shift());
  });
const listCalls = () => send.mock.calls.map(([c]) => c).filter((c) => c instanceof ListObjectsV2Command);

const list = (keys: string[], order?: string[]) => {
  bucket([page(keys)], order);
  return answer();
};

beforeEach(() => {
  send.mockReset();
  process.env.R2_BUCKET = 'tables';
});

afterAll(() => {
  delete process.env.R2_BUCKET;
});

it('lists the bucket', async () => {
  const response = await list([]);
  expect(listCalls()[0].input).toEqual({ Bucket: 'tables', ContinuationToken: undefined });
  expect(send.mock.calls.find(([c]) => c instanceof GetObjectCommand)[0].input).toEqual({
    Bucket: 'tables',
    Key: 'order.json',
  });
  expect(response.status).toBe(200);
  expect(Object.fromEntries(response.headers)).toEqual({
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'Content-Type',
    'access-control-allow-methods': 'GET, OPTION',
    'content-type': 'application/json',
    'cache-control': BROWSER_REVALIDATE,
    'netlify-cdn-cache-control': LIST_CDN_CACHE,
  });
  expect(response.tree).toEqual([]);
});

it('is kept a day in the shared cache of the CDN, a week stale still answered, the browser asks it every time', () => {
  expect(LIST_CDN_CACHE).toBe('public, durable, s-maxage=86400, stale-while-revalidate=604800');
  expect(BROWSER_REVALIDATE).toBe('public, max-age=0, must-revalidate');
});

it('builds a folder tree from the keys', async () => {
  const { tree } = await list(['root.wav', 'A/B/one.wav', 'A/B/two.wav', 'A/three.wav', 'C/four.wav']);
  expect(tree).toEqual([
    { Key: 'root.wav', Size: 1 },
    {
      name: 'A',
      children: [
        {
          name: 'B',
          children: [
            { Key: 'A/B/one.wav', Size: 1 },
            { Key: 'A/B/two.wav', Size: 1 },
          ],
        },
        { Key: 'A/three.wav', Size: 1 },
      ],
    },
    { name: 'C', children: [{ Key: 'C/four.wav', Size: 1 }] },
  ]);
});

it('reads every page of the list, a leaf its key and size alone', async () => {
  bucket([page(['A/one.wav'], 'next'), page(['A/two.wav'])]);
  const { tree } = await answer();
  expect(listCalls()[1].input.ContinuationToken).toBe('next');
  expect(tree).toEqual([
    {
      name: 'A',
      children: [
        { Key: 'A/one.wav', Size: 1 },
        { Key: 'A/two.wav', Size: 1 },
      ],
    },
  ]);
});

it('takes no folder of the dashboard (a key that ends with /) for a table', async () => {
  const { tree } = await list(['A/', 'A/one.wav']);
  expect(tree).toEqual([{ name: 'A', children: [{ Key: 'A/one.wav', Size: 1 }] }]);
});

it('orders the categories and their tables by order.json, those it lacks after them by key; it is no table', async () => {
  const { tree } = await list(
    ['Analog/Saw.wav', 'Basic/Sine.wav', 'Basic/Square.wav', 'FM/Bell.wav', 'New/One.wav', 'order.json'],
    ['Basic/Sine.wav', 'Basic/Square.wav', 'Analog/Saw.wav', 'FM/Bell.wav']
  );
  expect(
    (tree as { name: string; children: { Key: string }[] }[]).map((c) => [
      c.name,
      c.children.map((t) => t.Key),
    ])
  ).toEqual([
    ['Basic', ['Basic/Sine.wav', 'Basic/Square.wav']],
    ['Analog', ['Analog/Saw.wav']],
    ['FM', ['FM/Bell.wav']],
    ['New', ['New/One.wav']],
  ]);
});

it.each([
  ['the file', ['A/B', 'A/B/one.wav']],
  ['the folder', ['A/B/one.wav', 'A/B']],
])('keeps a file and a folder with the same name when %s comes first', async (_, keys) => {
  const { tree } = await list(keys);
  expect(tree).toEqual([
    {
      name: 'A',
      children: expect.arrayContaining([
        { Key: 'A/B', Size: 1 },
        { name: 'B', children: [{ Key: 'A/B/one.wav', Size: 1 }] },
      ]),
    },
  ]);
});

it('answers 500 without the error when the bucket fails, logs it and tells Error Tracking', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const failure = new Error('No bucket');
  send.mockRejectedValue(failure);
  const { status, headers, tree } = await answer();
  expect(status).toBe(500);
  expect(headers.get('Access-Control-Allow-Origin')).toBe('*');
  // a failure isn't cached: the next visit asks the bucket again
  expect(headers.get('Cache-Control')).toBe('no-store');
  expect(headers.get('Netlify-CDN-Cache-Control')).toBeNull();
  expect(tree).toEqual({ error: 'Internal error' });
  expect(error).toHaveBeenCalledWith(failure);
  expect(reportErrorMock.mock.calls).toEqual([
    [failure, { fn: 'wavetables-list', fingerprint: 'server:wavetables-list:Error' }],
  ]);
  error.mockRestore();
});
