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
 * Where Brain requests go: the endpoint, channel and upload id of each
 * connection, and which connection is the current one.
 *
 * The app always has the connection `local`: the Brain inside the desktop app,
 * or in a web build the Brain it was built for. Other connections are
 * registered in `@/lib/connections`. Used by ConnectionProvider and http.ts.
 */

import { createHost } from '@/host/createHost';

export type ConnectionChannel =
  | 'desktop'
  | 'web'
  | 'cli'
  | 'whatsapp'
  | 'telegram'
  | 'slack'
  | 'discord'
  | 'lark'
  | 'browser_extension'
  | 'remote_control';

export interface ConnectionConfig {
  brainEndpoint: string;
  channel: ConnectionChannel;
  sessionId?: string;
  authToken?: string;
}

/** The connection every app has. */
export const LOCAL_CONNECTION_ID = 'local';

const SESSION_STORAGE_KEY = 'eigent_session_id';

function isWebRuntime(): boolean {
  const host = createHost();
  return !host.electronAPI && !host.ipcRenderer;
}

function readStoredSessionId(): string | undefined {
  if (!isWebRuntime()) {
    return undefined;
  }

  try {
    return localStorage.getItem(SESSION_STORAGE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

function persistStoredSessionId(sessionId?: string): void {
  if (!isWebRuntime()) {
    return;
  }

  try {
    if (sessionId) {
      localStorage.setItem(SESSION_STORAGE_KEY, sessionId);
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures in private mode or restricted environments.
  }
}

/** What differs from one Brain to the next. */
interface ConnectionState {
  brainEndpoint: string;
  /** The upload id that Brain gave this client. */
  sessionId?: string;
}

const connectionStates = new Map<string, ConnectionState>([
  [
    LOCAL_CONNECTION_ID,
    { brainEndpoint: '', sessionId: readStoredSessionId() },
  ],
]);
let channel: ConnectionChannel = 'desktop';
let authToken: string | undefined;
let currentConnectionId = LOCAL_CONNECTION_ID;

function stateOf(connectionId: string): ConnectionState {
  let state = connectionStates.get(connectionId);
  if (!state) {
    state = { brainEndpoint: '' };
    connectionStates.set(connectionId, state);
  }
  return state;
}

// A resolved desktop port fills an empty endpoint without changing its owner.
// Reconfiguration/restart retires control operations issued to the old Brain,
// and so does making another connection the current one.
let brainConnectionGeneration = 0;
export function getBrainConnectionGeneration(): number {
  return brainConnectionGeneration;
}

/** The connection that requests use when they do not name one. */
export function getCurrentConnectionId(): string {
  return currentConnectionId;
}

export function setCurrentConnectionId(connectionId: string): void {
  if (connectionId === currentConnectionId) return;
  currentConnectionId = connectionId;
  brainConnectionGeneration += 1;
}

/**
 * Change the settings of one connection: `local` unless another is named.
 * The channel and the auth token belong to the app, not to one connection.
 */
export function setConnectionConfig(
  config: Partial<ConnectionConfig>,
  connectionId: string = LOCAL_CONNECTION_ID
): void {
  const state = stateOf(connectionId);
  if (
    config.brainEndpoint !== undefined &&
    state.brainEndpoint &&
    config.brainEndpoint !== state.brainEndpoint &&
    connectionId === currentConnectionId
  ) {
    brainConnectionGeneration += 1;
  }
  if (config.brainEndpoint !== undefined) {
    state.brainEndpoint = config.brainEndpoint;
  }
  if ('sessionId' in config) state.sessionId = config.sessionId;
  if (config.channel !== undefined) channel = config.channel;
  if ('authToken' in config) authToken = config.authToken;

  if (
    connectionId === LOCAL_CONNECTION_ID &&
    channel === 'web' &&
    'sessionId' in config
  ) {
    persistStoredSessionId(state.sessionId);
  }
}

/** The settings of one connection: the current one unless another is named. */
export function getConnectionConfig(
  connectionId: string = currentConnectionId
): ConnectionConfig {
  const state = stateOf(connectionId);
  return {
    brainEndpoint: state.brainEndpoint,
    channel,
    sessionId: state.sessionId,
    ...(authToken === undefined ? {} : { authToken }),
  };
}

/**
 * Forget what is known about the `local` connection, for example when its
 * Brain restarts. Other connections and the current one are left alone.
 */
export function resetConnectionConfig(): void {
  brainConnectionGeneration += 1;
  connectionStates.set(LOCAL_CONNECTION_ID, {
    brainEndpoint: '',
    sessionId: undefined,
  });
  channel = 'desktop';
  authToken = undefined;
  persistStoredSessionId(undefined);
}
