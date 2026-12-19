import {
  type ApiError,
  type ClaimRequest,
  type ClaimResponse,
  type DeletePresetsRequest,
  type DeletePresetsResponse,
  type MineResponse,
  type NameAvailableResponse,
  type Pack,
  type PackListItem,
  type Preset,
  type PresetCounts,
  type PresetFilter,
  presetFilterParams,
  PRESET_IDS_MAX,
  type PresetListItem,
  type PresetOpenedRequest,
  type PresetSort,
  type PresetsPage,
  type PresetVisibilityRequest,
  type PresetVisibilityResponse,
  type SavePresetRequest,
  type SavePresetResponse,
  type UpdatePresetInfoRequest,
  type UpdatePresetInfoResponse,
  type UpdatePresetRequest,
  type UpdatePresetResponse,
  type ReportPresetRequest,
  type UsageRequest,
} from '@chisper/preset-schema';
import { captureApiError } from '../../common/services/analytics';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    // the request of an answer not reported yet (a query's: the query cache reports its last, app/query-client.ts)
    readonly unreported: { path: string; method: string } | null = null
  ) {
    super(message);
  }
}

// what becomes of an answer with an error of a status: reported, left on the error for the query cache, or neither
// (an answer the caller expects: a probe)
type Report = (status: number) => 'now' | 'query' | 'never';

// JSON in and out, the message of an error as an ApiRequestError
const send = async <T>(path: string, init: RequestInit | undefined, report: Report): Promise<T> => {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!response.ok) {
    const method = init?.method ?? 'GET';
    const reported = report(response.status);
    if (reported === 'now') captureApiError(path, method, response.status);
    const body: Partial<ApiError> = await response.json().catch(() => ({}));
    const message = body.error ?? 'Something went wrong, try again';
    throw new ApiRequestError(response.status, message, reported === 'query' ? { path, method } : null);
  }
  return response.status === 204 ? (undefined as T) : response.json();
};

// a request of our API (clips use it too): an answer with an error is reported, but one of a status the caller expects
// (`expected`: it goes on without, as an answer)
export const request = <T>(path: string, init?: RequestInit, expected: readonly number[] = []) =>
  send<T>(path, init, (status) => (expected.includes(status) ? 'never' : 'now'));

// a GET of a query of react-query: it retries, so the query cache reports its last failure, once
// (app/query-client.ts)
const queryGet = <T>(path: string) => send<T>(path, undefined, () => 'query');

export const getPreset = (id: string) => request<Preset>(`/api/presets/${encodeURIComponent(id)}`);
// the same, of a query (the card of the browser: the current preset of no row nor opening)
export const queryPreset = (id: string) => queryGet<Preset>(`/api/presets/${encodeURIComponent(id)}`);

// a name free for a new preset: a public one among the public presets (and those of the account signed in), a private
// one (`isPrivate`, signed in) among those of the account; `except`: a preset of the account renamed or made public
// (its own name is no other's)
export const isNameAvailable = (name: string, isPrivate = false, except?: string) =>
  queryGet<NameAvailableResponse>(
    `/api/presets/name-available?${new URLSearchParams({
      name,
      ...(isPrivate && { private: '1' }),
      ...(except && { except }),
    })}`
  );

export const getTopPresets = () => request<PresetListItem[]>('/api/presets/top');

export const listPresets = ({
  sort,
  cursor,
  ...filter
}: PresetFilter & {
  sort: PresetSort;
  cursor?: string | null;
}) => {
  const params = presetFilterParams(filter);
  params.set('sort', sort);
  if (cursor) params.set('cursor', cursor);
  return queryGet<PresetsPage>(`/api/presets?${params}`);
};

// the presets of a list of this browser (Favorites, Recent, Mine) still there, in its order, PRESET_IDS_MAX a request
export const getPresetsByIds = async (ids: readonly string[]) => {
  const chunks = Array.from({ length: Math.ceil(ids.length / PRESET_IDS_MAX) }, (_, i) =>
    ids.slice(i * PRESET_IDS_MAX, (i + 1) * PRESET_IDS_MAX)
  );
  const pages = await Promise.all(
    chunks.map((chunk) =>
      queryGet<PresetsPage>(`/api/presets?${new URLSearchParams({ ids: chunk.join(',') })}`)
    )
  );
  return pages.flatMap(({ items }) => items);
};

// the presets of each category and subcategory
export const getPresetCounts = () => queryGet<PresetCounts>('/api/presets/counts');

// the packs, each whole (the browser filters, sorts and counts them)
export const getPacks = () => queryGet<PackListItem[]>('/api/packs');

// a pack and its presets in their order
export const getPack = (slug: string) => queryGet<Pack>(`/api/packs/${encodeURIComponent(slug)}`);

// the presets of the account signed in (Mine) and its Favorites
export const getMine = () => request<MineResponse>('/api/presets/mine');

// own presets made private or public at once (those a public preset has the name of stay private: `taken`)
export const setPresetsVisibility = (ids: string[], isPrivate: boolean) =>
  request<PresetVisibilityResponse>('/api/presets/mine/visibility', {
    method: 'POST',
    body: JSON.stringify({ ids, private: isPrivate } satisfies PresetVisibilityRequest),
  });

export const deletePresets = (ids: string[]) =>
  request<DeletePresetsResponse>('/api/presets/mine/delete', {
    method: 'POST',
    body: JSON.stringify({ ids } satisfies DeletePresetsRequest),
  });

// a Favorite of the account signed in added or removed
export const setFavorite = (id: string, on: boolean) =>
  request<void>(`/api/presets/${encodeURIComponent(id)}/favorite`, { method: on ? 'PUT' : 'DELETE' });

// the first sign-in of this browser: the account takes the presets and clips saved from it and its Favorites
export const claimBrowser = (body: ClaimRequest) =>
  request<ClaimResponse>('/api/presets/claim', { method: 'POST', body: JSON.stringify(body) });

// Edit info: the category, description and tags of an own preset (of an account: its name and who sees it too)
export const updatePresetInfo = (id: string, body: UpdatePresetInfoRequest) =>
  request<UpdatePresetInfoResponse>(`/api/presets/${encodeURIComponent(id)}/info`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });

export const savePreset = (body: SavePresetRequest) =>
  request<SavePresetResponse>('/api/presets', { method: 'POST', body: JSON.stringify(body) });

export const updatePreset = (id: string, body: UpdatePresetRequest) =>
  request<UpdatePresetResponse>(`/api/presets/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });

// the author opened own preset: it is kept from the cleanup
export const markPresetOpened = (id: string, body: PresetOpenedRequest) =>
  request<void>(`/api/presets/${encodeURIComponent(id)}/opened`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const reportPreset = (id: string, turnstileToken: string) =>
  request<void>(`/api/presets/${encodeURIComponent(id)}/report`, {
    method: 'POST',
    body: JSON.stringify({ turnstileToken } satisfies ReportPresetRequest),
  });

// a listen or a stay of a preset; keepalive: the page may be closed right after it
export const sendUsage = (body: UsageRequest) =>
  request<void>('/api/usage', { method: 'POST', body: JSON.stringify(body), keepalive: true });
