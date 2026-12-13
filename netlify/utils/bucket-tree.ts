import { GetObjectCommand, ListObjectsV2Command, _Object } from '@aws-sdk/client-s3';
import { client } from '.';
import { listToTree } from './tree';

// the order of the files of a bucket in the synth: the keys of its order.json (put with them: the noises by
// scripts/noises/upload.mjs, the tables with theirs), no file of its own
const ORDER_KEY = 'order.json';

// none (or not a list of keys): no order. One R2 failed to give (a request or its body cut short) throws: the list
// answers 500, which the CDN doesn't keep, not the files by key it would keep a day
const readOrder = async (Bucket: string | undefined): Promise<string[]> => {
  let text: string;
  try {
    const { Body } = await client.send(new GetObjectCommand({ Bucket, Key: ORDER_KEY }));
    text = (await Body?.transformToString()) ?? '[]';
  } catch (error) {
    if (error instanceof Error && error.name === 'NoSuchKey') return [];
    throw error;
  }
  try {
    const keys: unknown = JSON.parse(text);
    return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string') : [];
  } catch {
    return [];
  }
};

// every page of the list, by key; a folder of the dashboard (a key that ends with /) is none
const listFiles = async (Bucket: string | undefined) => {
  const files: _Object[] = [];
  let ContinuationToken: string | undefined;
  do {
    const result = await client.send(new ListObjectsV2Command({ Bucket, ContinuationToken }));
    (result.Contents ?? []).forEach(({ Key, Size }) => {
      if (Key && !Key.endsWith('/') && Key !== ORDER_KEY) files.push({ Key, Size });
    });
    ContinuationToken = result.IsTruncated ? result.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return files;
};

// the files of a bucket as a tree of their folders, a leaf its key and size; in the order of its order.json (a
// folder where its first file is), those it hasn't after them by key
export const bucketTree = async (Bucket: string | undefined) => {
  const [order, files] = await Promise.all([readOrder(Bucket), listFiles(Bucket)]);
  const rank = new Map(order.map((key, i) => [key, i]));
  const at = (file: _Object) => rank.get(file.Key ?? '') ?? order.length;
  return listToTree(files.sort((a, b) => at(a) - at(b)));
};
