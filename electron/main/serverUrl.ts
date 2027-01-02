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

/**
 * Which server the backend of this app talks to.
 *
 * Every address comes from a setting. The last resort is the server this
 * build was made for, read from the same build settings the app's window
 * uses (`VITE_PROXY_URL`, `VITE_BASE_URL`, `VITE_USE_LOCAL_PROXY`), so the
 * two never point at different servers.
 */

/** The build settings that name the server. */
export interface BuildServerSettings {
  VITE_USE_LOCAL_PROXY?: string;
  VITE_PROXY_URL?: string;
  VITE_BASE_URL?: string;
}

/** Settings that a person or a script can change without a new build. */
export interface ServerSettingSources {
  /** The environment of the app's process. */
  processEnv: Record<string, string | undefined>;
  /** A value from `.env.development` in the app folder (development only). */
  readDevEnv: (key: string) => string | undefined;
  /** A value from the user's `~/.eigent/.env`. */
  readGlobalEnv: (key: string) => string | undefined;
  build: BuildServerSettings;
  /** Told about a setting that is on but cannot be used. */
  warn?: (message: string) => void;
}

export interface ResolvedServerSettings {
  /** `SERVER_URL` for the backend, or undefined when no setting names one. */
  serverUrl: string | undefined;
  /** Where `serverUrl` came from, for the log. */
  source: string;
  /**
   * `EIGENT_RUN_SYNC_SERVER` for the backend: the one server that may
   * receive Task records. Undefined when none may.
   */
  runSyncServer: string | undefined;
}

export const RUN_SYNC_SERVER_KEY = 'EIGENT_RUN_SYNC_SERVER';

/** Keep the address as host and base only; endpoints add the API version. */
export function toServerBaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  return trimmed.replace(/\/api\/v[12]$/i, '');
}

function toAbsoluteServerUrl(value: string | undefined): string | undefined {
  const base = toServerBaseUrl(value);
  if (!base) return undefined;
  try {
    const { protocol } = new URL(base);
    return protocol === 'http:' || protocol === 'https:' ? base : undefined;
  } catch {
    return undefined;
  }
}

/** The server this build was made for, the same one the app's window uses. */
export function buildServerUrl(build: BuildServerSettings): string | undefined {
  const proxyUrl = toAbsoluteServerUrl(build.VITE_PROXY_URL);
  const baseUrl = toAbsoluteServerUrl(build.VITE_BASE_URL);
  return build.VITE_USE_LOCAL_PROXY !== 'true' && proxyUrl
    ? proxyUrl
    : (baseUrl ?? proxyUrl);
}

/**
 * The server that may receive Task records: the hosted server this build was
 * made for. A build for a server on the user's own machine names none.
 */
export function buildRunSyncServer(
  build: BuildServerSettings
): string | undefined {
  return build.VITE_USE_LOCAL_PROXY === 'true'
    ? undefined
    : buildServerUrl(build);
}

export function resolveServerSettings(
  sources: ServerSettingSources
): ResolvedServerSettings {
  const { processEnv, readDevEnv, readGlobalEnv, build, warn } = sources;
  let serverUrl: string | undefined;
  let source = 'none';

  if (processEnv.VITE_USE_LOCAL_PROXY === 'true') {
    serverUrl = toServerBaseUrl(processEnv.VITE_PROXY_URL);
    if (serverUrl) source = 'process.env VITE_*';
    else
      warn?.(
        'VITE_USE_LOCAL_PROXY is true but VITE_PROXY_URL is empty or invalid, ignoring'
      );
  }
  if (!serverUrl && readDevEnv('VITE_USE_LOCAL_PROXY') === 'true') {
    serverUrl = toServerBaseUrl(readDevEnv('VITE_PROXY_URL'));
    if (serverUrl) source = 'dev env file VITE_*';
    else
      warn?.(
        'VITE_USE_LOCAL_PROXY is true in the dev env file but VITE_PROXY_URL is empty or invalid, ignoring'
      );
  }
  if (!serverUrl) {
    serverUrl = readDevEnv('SERVER_URL') || undefined;
    if (serverUrl) source = 'dev env file SERVER_URL';
  }
  if (!serverUrl && processEnv.SERVER_URL) {
    serverUrl = processEnv.SERVER_URL;
    source = 'process.env SERVER_URL';
  }
  if (!serverUrl) {
    serverUrl = readGlobalEnv('SERVER_URL') || undefined;
    if (serverUrl) source = 'global env file SERVER_URL';
  }
  if (!serverUrl) {
    serverUrl = buildServerUrl(build);
    if (serverUrl) source = 'build settings';
  }

  // A value the user set wins, also an empty one, which turns sending off.
  const chosen =
    processEnv[RUN_SYNC_SERVER_KEY] ?? readGlobalEnv(RUN_SYNC_SERVER_KEY);
  const runSyncServer =
    chosen !== undefined
      ? chosen.trim() || undefined
      : buildRunSyncServer(build);

  return { serverUrl, source, runSyncServer };
}

/** The build settings Vite put into this bundle. */
export function readBuildServerSettings(): BuildServerSettings {
  return {
    VITE_USE_LOCAL_PROXY: import.meta.env.VITE_USE_LOCAL_PROXY,
    VITE_PROXY_URL: import.meta.env.VITE_PROXY_URL,
    VITE_BASE_URL: import.meta.env.VITE_BASE_URL,
  };
}
