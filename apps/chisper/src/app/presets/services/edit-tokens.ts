import { Subject } from 'rxjs';
import { readStored, writeStored } from '../../common/services';

type Tokens = Record<string, string>;

const isTokens = (value: unknown): value is Tokens => !!value && typeof value === 'object';

// secrets for editing what was saved from this browser (presets, clips), by id in localStorage under `key`; the
// server stores only their hashes
export const editTokenStore = (key: string) => {
  const readTokens = () => readStored<Tokens>('localStorage', key, {}, isTokens);
  return {
    get: (id: string): string | undefined => readTokens()[id],
    set: (id: string, token: string) => writeStored('localStorage', key, { ...readTokens(), [id]: token }),
    // those of what is gone (an account deleted with its presets), or taken by an account (none left: nothing stored)
    remove: (ids: readonly string[]) => {
      const tokens = readTokens();
      if (!ids.some((id) => id in tokens)) return;
      const gone = new Set(ids);
      const rest = Object.entries(tokens).filter(([id]) => !gone.has(id));
      writeStored('localStorage', key, rest.length > 0 ? Object.fromEntries(rest) : null);
    },
    // the ids of all of them, the newest last
    ids: (): string[] => Object.keys(readTokens()),
    // all of them by their ids (the first sign-in of an account takes them)
    all: (): Record<string, string> => readTokens(),
  };
};

export const presetTokens = editTokenStore('presetEditTokens');

export const getEditToken = presetTokens.get;

export const setEditToken = presetTokens.set;

// the presets whose tokens were forgotten (Mine of the presets model leaves them)
export const $presetTokensRemoved = new Subject<readonly string[]>();

export const removeEditTokens = (ids: readonly string[]) => {
  presetTokens.remove(ids);
  $presetTokensRemoved.next(ids);
};

// the presets saved from this browser (Mine), the newest first
export const editTokenIds = () => presetTokens.ids().reverse();
