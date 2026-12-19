import { Subject } from 'rxjs';
import { editTokenStore } from '../../../presets/services/edit-tokens';

// secrets for editing clips saved from this browser, apart from those of the presets
export const clipTokens = editTokenStore('clipEditTokens');

export const getClipEditToken = clipTokens.get;

export const setClipEditToken = clipTokens.set;

// clips the server has no more (an account deleted with them, one not found): the track saves its own anew
export const $clipsGone = new Subject<readonly string[]>();

export const forgetClips = (ids: readonly string[]) => {
  clipTokens.remove(ids);
  $clipsGone.next(ids);
};
