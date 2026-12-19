import type {
  Clip,
  ClipResponse,
  SaveClipRequest,
  SaveClipResponse,
  UpdateClipRequest,
  UpdateClipResponse,
} from '@chisper/preset-schema';
import { request } from '../../../presets/services/api';

// clips of the track: opened by their links only, the server keeps no list of them

export const fetchClip = (id: string) => request<ClipResponse>(`/api/clips/${encodeURIComponent(id)}`);

// the same notes saved before come back as that clip (`existed`), without an edit token; one of an account (signed
// in) without one too, private or public (`isPrivate`: its link opens for the account alone)
export const saveClip = (clip: Clip, turnstileToken: string, isPrivate = false) =>
  request<SaveClipResponse>('/api/clips', {
    method: 'POST',
    body: JSON.stringify({
      clip,
      turnstileToken,
      ...(isPrivate && { private: true }),
    } satisfies SaveClipRequest),
  });

// by the edit token of this browser, or by the session of its owner (none). `probe`: an overwrite tried before a save
// anew, whose 404 (the server has it no more) and 403 (not the account's) are answers, not errors to report
export const updateClip = (id: string, clip: Clip, editToken?: string, probe = false) =>
  request<UpdateClipResponse>(
    `/api/clips/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ clip, ...(editToken && { editToken }) } satisfies UpdateClipRequest),
    },
    probe ? [403, 404] : []
  );
