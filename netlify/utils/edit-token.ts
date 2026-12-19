import { randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256 } from './http';

// the secret of an author (of a preset, of a clip): the token goes to them once, only its hash is stored
export const newEditToken = () => {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token) };
};

// the secret of a row an account saves: none, the account edits its own by its session (a browser keeps no secret of
// it, a sign-out leaves nothing of it there)
export const editTokenFor = (ownerId: string | null) =>
  ownerId ? { token: undefined, hash: null } : newEditToken();

// whether `token` is the one of the stored hash (none: saved without one, it can't be edited; no token: none given)
export const matchesEditToken = (hash: string | null, token: string | undefined) => {
  if (!hash || token === undefined) return false;
  const given = sha256(token);
  return hash.length === given.length && timingSafeEqual(Buffer.from(hash), Buffer.from(given));
};
