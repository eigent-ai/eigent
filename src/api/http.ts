// ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
// ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========

import { resolveEventStreamFetch } from '@/api/brainStreamRelay';
import { showStorageToast } from '@/components/Toast/storageToast';
import { createHost } from '@/host/createHost';
import { getAccountEnvironmentKey } from '@/lib/authEnvironment';
import { brainAccessHeaders } from '@/lib/brainAccess';
import { recordBrainHealth } from '@/lib/brainVersion';
import {
  brainConnectionHeaders,
  requireBrainConnection,
} from '@/lib/connections/registry';
import { reportError } from '@/lib/notifyError';
import { handleRejectedToken } from '@/lib/rejectedToken';
import { sanitizeResponseError } from '@/lib/responseError';
import { getAuthStore } from '@/store/authStore';
import {
  getConnectionConfig,
  LOCAL_CONNECTION_ID,
  routeBrainRequest,
  setConnectionConfig,
} from '@/store/connectionStore';
import { setUsageAccount } from '@/store/usageNoticeStore';
import {
  EventSourceMessage,
  fetchEventSource,
} from '@microsoft/fetch-event-source';
import i18next from 'i18next';

const defaultHeaders = {
  'Content-Type': 'application/json',
};
const LOCAL_CONTROL_CAPABILITY_HEADER = 'X-Eigent-Local-Capability';
let localControlCapabilityPromise: Promise<string> | null = null;

export async function getLocalControlCapability(): Promise<string> {
  const api = createHost().electronAPI;
  if (!api?.getLocalControlCapability) {
    return '';
  }
  if (!localControlCapabilityPromise) {
    localControlCapabilityPromise = Promise.resolve(
      api.getLocalControlCapability()
    ).then(
      (token) => {
        if (!token) {
          localControlCapabilityPromise = null;
        }
        return token || '';
      },
      () => {
        localControlCapabilityPromise = null;
        return '';
      }
    );
  }
  return localControlCapabilityPromise;
}

export function getDefaultBrainEndpoint(): string {
  const envEndpoint = import.meta.env.VITE_BRAIN_ENDPOINT;
  if (envEndpoint && typeof envEndpoint === 'string') {
    return envEndpoint.replace(/\/$/, '');
  }
  if (import.meta.env.DEV) {
    return 'http://localhost:5001';
  }
  return '';
}

/** Keep the upload id that the Brain of this connection gave us. */
function persistSessionIdFromResponse(
  response: Response,
  connectionId: string = LOCAL_CONNECTION_ID
): void {
  const sessionId = response.headers.get('x-session-id');
  if (!sessionId) {
    return;
  }
  const current = getConnectionConfig(connectionId).sessionId;
  if (current !== sessionId) {
    // One argument for the built-in Brain, as before.
    if (connectionId === LOCAL_CONNECTION_ID)
      setConnectionConfig({ sessionId });
    else setConnectionConfig({ sessionId }, connectionId);
  }
}

function shouldAttachAuthHeader(url: string): boolean {
  // This runs before getBaseURL() prefixes Brain-relative paths. Relative
  // routes are our Brain calls and should carry auth; absolute URLs may point
  // at third-party targets and must not receive the user's token.
  return !url.includes('http://') && !url.includes('https://');
}

/** Headers that carry the signed-in account or this app's own credential. */
const ACCOUNT_HEADERS = new Set([
  'authorization',
  'x-user-id',
  LOCAL_CONTROL_CAPABILITY_HEADER.toLowerCase(),
]);

async function buildBrainHeaders(
  url: string,
  customHeaders: Record<string, string> = {},
  includeContentType = true,
  connectionId: string = LOCAL_CONNECTION_ID
): Promise<Record<string, string>> {
  const { token, user_id } = getAuthStore();
  const conn = getConnectionConfig(connectionId);
  const headers: Record<string, string> = {
    ...(includeContentType ? defaultHeaders : {}),
    'X-Channel': conn.channel,
    ...customHeaders,
  };
  if (conn.sessionId) {
    headers['X-Session-ID'] = conn.sessionId;
  }
  if (connectionId !== LOCAL_CONNECTION_ID) {
    // Another Brain gets its own access token and nothing that belongs to
    // the Brain inside this app. It gets the signed-in account only when the
    // connection says so.
    const connection = requireBrainConnection(connectionId);
    // Also when a caller added it by hand.
    for (const name of Object.keys(headers)) {
      if (ACCOUNT_HEADERS.has(name.toLowerCase())) delete headers[name];
    }
    if (shouldAttachAuthHeader(url)) {
      Object.assign(headers, await brainConnectionHeaders(connection));
      if (connection.sendAccount && token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }
    if (connection.sendAccount && user_id != null) {
      headers['X-User-ID'] = String(user_id);
    }
    return headers;
  }
  if (token && shouldAttachAuthHeader(url)) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (shouldAttachAuthHeader(url)) {
    const localControlCapability = await getLocalControlCapability();
    if (localControlCapability) {
      headers[LOCAL_CONTROL_CAPABILITY_HEADER] = localControlCapability;
    }
    Object.assign(headers, brainAccessHeaders());
  }
  if (user_id != null) {
    headers['X-User-ID'] = String(user_id);
  }
  return headers;
}

/** Reset cached baseUrl (e.g. when backend restarts). */
export function resetBaseURL(): void {
  setConnectionConfig({ brainEndpoint: '' });
}

/**
 * The address of a Brain: the one inside the app unless a connection is named.
 * A caller that adds a credential or reads a Space's files by itself must name
 * the connection of that Space (`@/lib/connections`). A connection that is not
 * set up on this device makes this throw; the request is never sent to another
 * Brain instead.
 */
export async function getBaseURL(
  beforeResolve?: () => void,
  connectionId: string = LOCAL_CONNECTION_ID
) {
  if (connectionId !== LOCAL_CONNECTION_ID) {
    const { endpoint } = requireBrainConnection(connectionId);
    beforeResolve?.();
    return endpoint;
  }
  const cfg = getConnectionConfig(LOCAL_CONNECTION_ID);
  if (cfg.brainEndpoint) {
    return cfg.brainEndpoint.replace(/\/$/, '');
  }
  // Electron: get port from IPC
  const port = await createHost().ipcRenderer?.invoke('get-backend-port');
  beforeResolve?.();
  if (port && port > 0) {
    const resolved = `http://localhost:${port}`;
    setConnectionConfig({ brainEndpoint: resolved });
    return resolved;
  }
  // Pure Web: use VITE_BRAIN_ENDPOINT (dev default http://localhost:5001)
  const envEndpoint = getDefaultBrainEndpoint();
  if (envEndpoint && typeof envEndpoint === 'string') {
    const resolved = envEndpoint.replace(/\/$/, ''); // trim trailing slash
    setConnectionConfig({ brainEndpoint: resolved });
    return resolved;
  }
  return '';
}

export type FetchRequestOptions = {
  /**
   * The connection to send this request on. Default: the one of the Space,
   * Session or Task the request is about, found once when it starts; `local`
   * when it is about none.
   */
  connectionId?: string;
  /** Optional lifetime fence for bounded control receipts. */
  assertCurrent?: () => void;
  signal?: AbortSignal;
  expectedAccountKey?: string;
  /**
   * Revalidate mutable admission context after asynchronous header lookup.
   * Runs synchronously, at most once, immediately before `fetch`, so callers
   * may also use it to mark that the request is being sent.
   */
  beforeRequest?: () => void;
};

function assertRequestAccount(options: FetchRequestOptions): void {
  if (options.signal?.aborted)
    throw new DOMException('Request owner left', 'AbortError');
  if (
    options.expectedAccountKey !== undefined &&
    options.expectedAccountKey !== getAccountEnvironmentKey(getAuthStore())
  )
    throw new Error('Request account changed before delivery');
}

async function accountResponse<T>(
  request: Promise<T>,
  options: FetchRequestOptions
): Promise<T> {
  const result = await request;
  assertRequestAccount(options);
  if (options.signal?.aborted)
    throw new DOMException('Request owner left', 'AbortError');
  return result;
}

/** Tag only fetch transport rejection, never HTTP or response parsing errors. */
async function fetchBrainResponse(url: string, options: RequestInit) {
  try {
    return await fetch(url, options);
  } catch (error) {
    if (error instanceof TypeError) {
      throw Object.assign(new Error('Brain is unreachable', { cause: error }), {
        code: 'BRAIN_UNREACHABLE',
      });
    }
    throw error;
  }
}

/** The connection a request names, or the one of what it is about. */
function resolveConnection(
  url: string,
  data: unknown,
  options: { connectionId?: string }
): string | Promise<string> {
  return options.connectionId ?? routeBrainRequest(url, data);
}

async function fetchRequest(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  data?: Record<string, any>,
  customHeaders: Record<string, string> = {},
  requestOptions: FetchRequestOptions = {}
): Promise<any> {
  // Found once, so the address and the credential are of the same Brain even
  // when the Space moves while this request is prepared.
  const connectionId = await resolveConnection(url, data, requestOptions);
  requestOptions = { ...requestOptions, connectionId };
  const baseURL = await getBaseURL(requestOptions.assertCurrent, connectionId);
  const fullUrl = `${baseURL}${url}`;
  assertRequestAccount(requestOptions);
  const headers = await buildBrainHeaders(
    url,
    customHeaders,
    true,
    connectionId
  );
  assertRequestAccount(requestOptions);
  requestOptions.beforeRequest?.();

  const options: RequestInit = {
    method,
    headers,
    signal: requestOptions.signal,
  };

  if (method === 'GET') {
    const queryParams = new URLSearchParams();
    Object.entries(data ?? {}).forEach(([key, value]) => {
      const values = Array.isArray(value) ? value : [value];
      values.forEach((item) => {
        if (item !== undefined && item !== null) {
          queryParams.append(key, String(item));
        }
      });
    });
    const query = queryParams.size > 0 ? `?${queryParams.toString()}` : '';
    return accountResponse(
      handleResponse(
        fetchBrainResponse(fullUrl + query, options),
        data,
        requestOptions
      ),
      requestOptions
    );
  }

  if (data) {
    options.body = JSON.stringify(data);
  }

  return accountResponse(
    handleResponse(fetchBrainResponse(fullUrl, options), data, requestOptions),
    requestOptions
  );
}

/**
 * Codes the server answers when it no longer accepts the saved access token:
 * 12 is an expired token, 13 an invalid one.
 *
 * Nothing else ends the sign-in. 11 means the request carried no token. 14
 * (revoked) is also the answer while the server cannot reach its list of
 * revoked tokens, so it can be a brief outage. HTTP 401 and 403 can come from
 * Brain or concern a single resource.
 */
const REJECTED_TOKEN_CODES = new Set<unknown>([12, 13]);

/**
 * `sentToken` is the saved access token a request carried to the server. Leave
 * it out for Brain requests: Brain does not decide whether the sign-in is valid.
 */
async function handleResponse(
  responsePromise: Promise<Response>,
  requestData?: Record<string, any>,
  requestOptions: FetchRequestOptions = {},
  sentToken: string | null = null
): Promise<any> {
  const auth = getAuthStore();
  const requestAccount =
    auth.token && auth.user_id != null ? String(auth.user_id) : null;
  setUsageAccount(requestAccount);
  try {
    const res = await responsePromise;
    assertRequestAccount(requestOptions);
    requestOptions.assertCurrent?.();
    persistSessionIdFromResponse(res, requestOptions.connectionId);
    if (res.status === 204) {
      return { code: 0, text: '' };
    }
    if (res.status === 304) {
      return { code: 0, not_modified: true };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        const msg = detail?.trim() || `HTTP ${res.status}`;
        const err = new Error(msg);
        (err as any).status = res.status;
        (err as any).response = res;
        throw err;
      }
      if (res.body) {
        return {
          isStream: true,
          body: res.body,
          reader: res.body.getReader(),
        };
      }
      return null;
    }
    const resData = await res.json();
    assertRequestAccount(requestOptions);
    requestOptions.assertCurrent?.();
    if (!resData) {
      return null;
    }
    const { code, text } = resData;
    // showCreditsToast()
    if (code === 1 || code === 300) {
      return resData;
    }

    if (String(code) === '20' || String(code) === '22') {
      reportError(resData, { modelType: 'cloud' }, requestAccount);
      return resData;
    }

    if (code === 21) {
      showStorageToast();
      return resData;
    }

    const tokenRejected = sentToken !== null && REJECTED_TOKEN_CODES.has(code);
    if (tokenRejected) handleRejectedToken(sentToken);
    if (tokenRejected || code === 13) {
      throw new Error(text);
    }

    if (!res.ok) {
      const detail = resData?.detail;
      const detailMessage = Array.isArray(detail)
        ? detail[0]
        : typeof detail === 'string'
          ? detail
          : null;
      const objectMessage =
        detail && typeof detail === 'object'
          ? detail.message || detail.code || JSON.stringify(detail)
          : null;
      const msg =
        detailMessage ||
        objectMessage ||
        resData?.message ||
        `HTTP ${res.status}`;
      const err: any = new Error(
        typeof msg === 'string' ? msg : JSON.stringify(msg)
      );
      err.status = res.status;
      err.response = {
        data: resData,
        status: res.status,
        headers: res.headers,
      };
      throw err;
    }

    return resData;
  } catch (err: any) {
    assertRequestAccount(requestOptions);
    requestOptions.assertCurrent?.();
    if (err?.name === 'AbortError') {
      throw err;
    }

    const reason = reportError(
      err,
      { modelType: requestData?.api_url === 'cloud' ? 'cloud' : undefined },
      requestAccount
    );
    err = sanitizeResponseError(err, reason);

    console.error('[fetch error]:', err);

    throw err;
  }
}

// Encapsulate common methods
export const fetchGet = (
  url: string,
  params?: any,
  headers?: any,
  options?: FetchRequestOptions
) => fetchRequest('GET', url, params, headers, options);

/** GET a bounded binary payload from Brain without converting it to a stream. */
export async function fetchGetBlob(
  url: string,
  params?: Record<string, unknown>,
  options: FetchRequestOptions = {}
): Promise<Blob> {
  const connectionId = await resolveConnection(url, params, options);
  const baseURL = await getBaseURL(undefined, connectionId);
  const queryParams = new URLSearchParams();
  Object.entries(params ?? {}).forEach(([key, value]) => {
    const values = Array.isArray(value) ? value : [value];
    values.forEach((item) => {
      if (item !== undefined && item !== null) {
        queryParams.append(key, String(item));
      }
    });
  });
  const query = queryParams.size > 0 ? `?${queryParams.toString()}` : '';
  assertRequestAccount(options);
  const headers = await buildBrainHeaders(
    url,
    { Accept: '*/*' },
    false,
    connectionId
  );
  assertRequestAccount(options);
  const response = await fetch(`${baseURL}${url}${query}`, {
    method: 'GET',
    headers,
    signal: options.signal,
  });
  assertRequestAccount(options);
  persistSessionIdFromResponse(response, connectionId);
  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    let message = `HTTP ${response.status}`;
    if (contentType.includes('application/json')) {
      const body = await response.json().catch(() => null);
      const detail = body?.detail;
      message =
        (typeof detail === 'string' && detail) || body?.message || message;
    } else {
      const detail = await response.text().catch(() => '');
      if (detail.trim()) message = detail.trim();
    }
    const error = new Error(message) as Error & {
      status?: number;
      response?: Response;
    };
    error.status = response.status;
    error.response = response;
    throw error;
  }
  return accountResponse(response.blob(), options);
}

export const fetchPost = (
  url: string,
  data?: any,
  headers?: any,
  options?: FetchRequestOptions
) => fetchRequest('POST', url, data, headers, options);

export const fetchPut = (
  url: string,
  data?: any,
  headers?: any,
  options?: FetchRequestOptions
) => fetchRequest('PUT', url, data, headers, options);

export const fetchPatch = (url: string, data?: any, headers?: any) =>
  fetchRequest('PATCH', url, data, headers);

export const fetchDelete = (
  url: string,
  data?: any,
  headers?: any,
  options?: FetchRequestOptions
) => fetchRequest('DELETE', url, data, headers, options);

/** POST FormData to Brain base URL (for file uploads). */
export async function fetchPostForm(
  url: string,
  formData: FormData,
  customHeaders: Record<string, string> = {}
): Promise<any> {
  const connectionId = await resolveConnection(url, undefined, {});
  const baseURL = await getBaseURL(undefined, connectionId);
  const fullUrl = `${baseURL}${url}`;
  const headers = await buildBrainHeaders(
    url,
    customHeaders,
    false,
    connectionId
  );
  return handleResponse(
    fetch(fullUrl, { method: 'POST', headers, body: formData }),
    undefined,
    { connectionId }
  );
}

export async function uploadFileToBrain(file: globalThis.File): Promise<{
  file_id: string;
  filename: string;
  size: number;
}> {
  const formData = new FormData();
  formData.append('file', file);
  return fetchPostForm('/files', formData);
}

export interface SSETransportOptions {
  /**
   * The connection this stream belongs to. Default: the one of the Session or
   * Task it follows when it is opened. A stream stays on its connection for
   * its whole life, retries included.
   */
  connectionId?: string;
  url: string;
  method?: 'GET' | 'POST';
  body?: Record<string, any> | string;
  signal?: AbortSignal;
  expectedAccountKey?: string;
  extraHeaders?: Record<string, string>;
  openWhenHidden?: boolean;
  /** Runs before every delivery, including the SSE library's own retries. */
  beforeRequest?: () => void;
  onmessage: (event: EventSourceMessage) => void | Promise<void>;
  onopen?: (response: Response) => void | Promise<void>;
  onerror?: (err: any) => number | null | undefined | void;
  onclose?: () => void;
}

export async function sseTransport(
  options: SSETransportOptions
): Promise<void> {
  const connectionId = await resolveConnection(
    options.url,
    options.body,
    options
  );
  const baseURL = await getBaseURL(undefined, connectionId);
  const fullUrl =
    options.url.startsWith('http://') || options.url.startsWith('https://')
      ? options.url
      : `${baseURL}${options.url}`;

  assertRequestAccount(options);
  const headers = await buildBrainHeaders(
    options.url,
    options.extraHeaders,
    true,
    connectionId
  );
  assertRequestAccount(options);
  const body =
    typeof options.body === 'string'
      ? options.body
      : options.body
        ? JSON.stringify(options.body)
        : undefined;
  const method = options.method || 'POST';

  // Long-lived streams must not hold the renderer's per-host connections:
  // in Electron, Brain event streams are relayed by the main process.
  const requestFetch = await resolveEventStreamFetch(
    fullUrl,
    method,
    window.fetch
  );
  assertRequestAccount(options);
  let guardRejected = false;
  let guardError: unknown;
  await fetchEventSource(fullUrl, {
    method,
    openWhenHidden: options.openWhenHidden ?? true,
    signal: options.signal,
    headers,
    body,
    fetch:
      options.beforeRequest || options.expectedAccountKey
        ? (input, init) => {
            if (guardRejected) throw guardError;
            try {
              assertRequestAccount(options);
              options.beforeRequest?.();
            } catch (error) {
              guardRejected = true;
              guardError = error;
              throw error;
            }
            return requestFetch(input, init);
          }
        : requestFetch,
    onmessage(event) {
      assertRequestAccount(options);
      if (!options.signal?.aborted) return options.onmessage(event);
    },
    async onopen(response) {
      assertRequestAccount(options);
      persistSessionIdFromResponse(response, connectionId);
      if (options.onopen) {
        await options.onopen(response);
      }
    },
    onerror(error) {
      // Admission failures must never enter the network retry policy.
      if (guardRejected) throw guardError;
      assertRequestAccount(options);
      return options.onerror?.(error);
    },
    onclose() {
      assertRequestAccount(options);
      options.onclose?.();
    },
  });
  // Caller cleanup inside the guard can abort the input signal. The library
  // resolves on abort; preserve the admission error instead of reporting success.
  if (guardRejected) throw guardError;
}

// =============== porxy ===============

// get proxy base URL
export async function getProxyBaseURL() {
  const isDev = import.meta.env.DEV;

  if (isDev) {
    // Use empty base so request goes to same origin; Vite proxy forwards /api to VITE_PROXY_URL
    // This avoids CORS when running dev:web (browser at 5173, server at 3001)
    return '';
  } else {
    const useLocalProxy = import.meta.env.VITE_USE_LOCAL_PROXY === 'true';
    const proxyUrl = import.meta.env.VITE_PROXY_URL;
    const baseUrl =
      !useLocalProxy && proxyUrl
        ? proxyUrl
        : import.meta.env.VITE_BASE_URL || proxyUrl;
    if (!baseUrl) {
      throw new Error('VITE_BASE_URL or VITE_PROXY_URL not configured');
    }
    return String(baseUrl).replace(/\/$/, '');
  }
}

/** Sign-in calls report the credentials in their own body with these codes. */
const SIGN_IN_REQUEST = /^\/api\/v1\/(login|register|user\/auto-login)/;

/** The saved access token, when a server request to `url` should carry it. */
function savedTokenFor(url: string): string | null {
  const { token } = getAuthStore();
  return token && shouldAttachAuthHeader(url) ? token : null;
}

/** The token a refusal is about; none for a call that is itself a sign-in. */
function rejectableToken(url: string, token: string | null): string | null {
  return SIGN_IN_REQUEST.test(url) ? null : token;
}

async function proxyFetchRequest(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  data?: Record<string, any>,
  customHeaders: Record<string, string> = {},
  requestOptions: FetchRequestOptions = {}
): Promise<any> {
  const baseURL = await getProxyBaseURL();
  const fullUrl = `${baseURL}${url}`;
  assertRequestAccount(requestOptions);
  const token = savedTokenFor(url);

  const headers: Record<string, string> = {
    ...defaultHeaders,
    ...customHeaders,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  if (import.meta.env.DEV) {
    const targetUrl = import.meta.env.VITE_BASE_URL;
    if (targetUrl) {
      headers['X-Proxy-Target'] = targetUrl;
    }
  }

  requestOptions.beforeRequest?.();
  const options: RequestInit = {
    method,
    headers,
    signal: requestOptions.signal,
  };

  if (method === 'GET') {
    const query = data
      ? '?' +
        Object.entries(data)
          .map(
            ([key, val]) =>
              `${encodeURIComponent(key)}=${encodeURIComponent(val)}`
          )
          .join('&')
      : '';
    return accountResponse(
      handleResponse(
        fetch(fullUrl + query, options),
        undefined,
        requestOptions,
        rejectableToken(url, token)
      ),
      requestOptions
    );
  }

  if (data) {
    options.body = JSON.stringify(data);
  }

  return accountResponse(
    handleResponse(
      fetch(fullUrl, options),
      undefined,
      requestOptions,
      rejectableToken(url, token)
    ),
    requestOptions
  );
}

export const proxyFetchGet = (
  url: string,
  params?: any,
  headers?: any,
  options?: FetchRequestOptions
) => proxyFetchRequest('GET', url, params, headers, options);

export const proxyFetchPost = (
  url: string,
  data?: any,
  headers?: any,
  options?: FetchRequestOptions
) => proxyFetchRequest('POST', url, data, headers, options);

export const proxyFetchPut = (
  url: string,
  data?: any,
  headers?: any,
  options?: FetchRequestOptions
) => proxyFetchRequest('PUT', url, data, headers, options);

export const proxyFetchPatch = (
  url: string,
  data?: any,
  headers?: any,
  options?: FetchRequestOptions
) => proxyFetchRequest('PATCH', url, data, headers, options);

export const proxyFetchDelete = (url: string, data?: any, headers?: any) =>
  proxyFetchRequest('DELETE', url, data, headers);

// File upload function with FormData
export async function uploadFile(
  url: string,
  formData: FormData,
  headers?: Record<string, string>
): Promise<any> {
  const baseURL = await getProxyBaseURL();
  const fullUrl = `${baseURL}${url}`;
  const token = savedTokenFor(url);

  const requestHeaders: Record<string, string> = {
    ...headers,
  };

  // Remove Content-Type header to let browser set it with boundary for FormData
  if (requestHeaders['Content-Type']) {
    delete requestHeaders['Content-Type'];
  }

  if (token) {
    requestHeaders['Authorization'] = `Bearer ${token}`;
  }

  if (import.meta.env.DEV) {
    const targetUrl = import.meta.env.VITE_BASE_URL;
    if (targetUrl) {
      requestHeaders['X-Proxy-Target'] = targetUrl;
    }
  }

  const options: RequestInit = {
    method: 'POST',
    headers: requestHeaders,
    body: formData,
  };

  return handleResponse(
    fetch(fullUrl, options),
    undefined,
    undefined,
    rejectableToken(url, token)
  );
}

// =============== Backend Health Check ===============

/**
 * Check if backend is ready by checking the health endpoint
 * @param connectionId - The Brain to check: the one inside the app by default
 * @returns Promise<boolean> - true if backend is ready, false otherwise
 */
export async function checkBackendHealth(
  connectionId: string = LOCAL_CONNECTION_ID
): Promise<boolean> {
  try {
    const baseURL = await getBaseURL(undefined, connectionId);
    const controller = new AbortController();
    // A Brain on another machine needs more than the local second.
    const timeoutId = setTimeout(
      () => controller.abort(),
      connectionId === LOCAL_CONNECTION_ID ? 1000 : 5000
    );

    const res = await fetch(`${baseURL}/health`, {
      signal: controller.signal,
      method: 'GET',
    });

    clearTimeout(timeoutId);
    if (res.ok) {
      recordBrainHealth(connectionId, await res.json().catch(() => null));
    }
    return res.ok;
  } catch (error) {
    console.log('[Backend Health Check] Not ready:', error);
    return false;
  }
}

// =============== Local Server Stale Detection ===============

/**
 * Git hash of the last commit that touched server/, injected by Vite at build
 * time. When the running server reports a different hash it means the server
 * process is stale and needs to be restarted / rebuilt.
 */
const EXPECTED_SERVER_HASH: string =
  import.meta.env.VITE_SERVER_CODE_HASH || '';

let serverStaleChecked = false;

/**
 * One-time check: when VITE_USE_LOCAL_PROXY is enabled, fetch the local
 * server's /health and compare its server_hash against the expected hash
 * baked into this build. Shows a persistent toast if they differ.
 */
export async function checkLocalServerStale(): Promise<void> {
  if (serverStaleChecked || !EXPECTED_SERVER_HASH) return;
  serverStaleChecked = true;

  const useLocalProxy = import.meta.env.VITE_USE_LOCAL_PROXY === 'true';
  if (!useLocalProxy) return;

  const serverUrl = import.meta.env.VITE_PROXY_URL || 'http://localhost:3001';

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);

    const res = await fetch(`${serverUrl}/health`, {
      signal: controller.signal,
      method: 'GET',
    });

    clearTimeout(timeoutId);

    let staleReason = '';

    if (res.status === 404) {
      // /health endpoint doesn't exist — server predates v0.0.89
      staleReason = 'Server does not have /health endpoint (pre-v0.0.89)';
    } else if (res.ok) {
      const data = await res.json();
      const serverHash: string | undefined = data?.server_hash;

      if (!serverHash) {
        staleReason = 'Server does not report version info (pre-v0.0.89)';
      } else if (
        serverHash !== 'unknown' &&
        serverHash !== EXPECTED_SERVER_HASH
      ) {
        staleReason = `Server hash ${serverHash} != expected ${EXPECTED_SERVER_HASH}`;
      }
    } else {
      // Other HTTP errors — skip
      return;
    }

    if (staleReason) {
      const { toast } = await import('sonner');
      toast.warning(
        i18next.t('layout.server-code-updated', {
          defaultValue: 'Server code has been updated',
        }),
        {
          description: i18next.t('layout.server-outdated-description', {
            defaultValue:
              'The server is outdated. Restart it or rebuild it: docker-compose up --build -d',
          }),
          duration: Infinity,
          closeButton: true,
        }
      );
      console.warn(`[Server Check] ${staleReason}. Please restart the server.`);
    }
  } catch {
    // server not reachable — skip silently
  }
}

/**
 * Simple backend health check with retries
 * @param maxWaitMs - Maximum time to wait in milliseconds (default: 10000ms)
 * @param retryIntervalMs - Interval between retries in milliseconds (default: 500ms)
 * @returns Promise<boolean> - true if backend becomes ready, false if timeout
 */
export async function waitForBackendReady(
  maxWaitMs: number = 10000,
  retryIntervalMs: number = 500,
  connectionId: string = LOCAL_CONNECTION_ID
): Promise<boolean> {
  const startTime = Date.now();
  console.log('[Backend Health Check] Waiting for backend to be ready...');

  while (Date.now() - startTime < maxWaitMs) {
    const isReady = await checkBackendHealth(connectionId);

    if (isReady) {
      console.log(
        `[Backend Health Check] Backend is ready after ${Date.now() - startTime}ms`
      );

      // Fire-and-forget: check local server version when using local proxy
      checkLocalServerStale();

      return true;
    }

    console.log(
      `[Backend Health Check] Backend not ready, retrying... (${Date.now() - startTime}ms elapsed)`
    );
    await new Promise((resolve) => setTimeout(resolve, retryIntervalMs));
  }

  console.error(
    `[Backend Health Check] Backend failed to start within ${maxWaitMs}ms`
  );
  return false;
}
