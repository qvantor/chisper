import { listResponse, serverError } from '../utils';
import { bucketTree } from '../utils/bucket-tree';

// the wavetables of the bucket R2_BUCKET as a tree of their folders, a leaf its key and size; in the order of its
// order.json (the categories in an order of their own, Basic first), those it hasn't after them by key. Cached by
// the CDN (listResponse); a failure of the list or of order.json isn't cached (serverError). At
// /.netlify/functions/<name> (no path of its own)
export default async () => {
  try {
    return listResponse(await bucketTree(process.env.R2_BUCKET));
  } catch (error) {
    return serverError(error, 'wavetables-list');
  }
};
