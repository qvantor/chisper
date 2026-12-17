import { listResponse, serverError } from '../utils';
import { bucketTree } from '../utils/bucket-tree';

// the samples of the noise oscillator (the bucket R2_NOISES_BUCKET, scripts/noises/upload.mjs puts them there) as
// a tree of their folders (its categories), a leaf its key and size; in the order of its order.json (written by
// scripts/noises/process.mjs from the manifest), those it hasn't after them by key. Cached by the CDN
// (listResponse): an upload shows in the synth after a deploy or within a day; a failure of the list or of
// order.json isn't cached (serverError). At /.netlify/functions/<name> (no path of its own)
export default async () => {
  try {
    return listResponse(await bucketTree(process.env.R2_NOISES_BUCKET));
  } catch (error) {
    return serverError(error, 'noises-list');
  }
};
