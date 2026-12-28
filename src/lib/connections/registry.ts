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
 * The Brains this app can talk to.
 *
 * A connection is an address and where its credential comes from. The app
 * always has `local`: the Brain inside the desktop app (its address comes from
 * the app, its credential is the app's own). Any other Brain, on this machine
 * or another one, is registered here with a fixed address and a function that
 * fetches its access token. The token is never stored in this registry.
 *
 * With nothing registered, every request goes to `local`, as it always did.
 */

import { BRAIN_ACCESS_TOKEN_HEADER } from '@/lib/brainAccess';
import {
  getCurrentConnectionId,
  LOCAL_CONNECTION_ID,
  setConnectionConfig,
  setCurrentConnectionId,
} from '@/store/connectionStore';

export { LOCAL_CONNECTION_ID } from '@/store/connectionStore';

export interface BrainConnection {
  /** Unique on this device. `local` is taken. */
  id: string;
  /** A name for people; not shown anywhere yet. */
  name?: string;
  /** The address of the Brain: http or https, no query. */
  endpoint: string;
  /**
   * Fetches the access token of that Brain from where it is kept. Called
   * when a request needs it; return an empty string when there is none.
   */
  getAccessToken: () => string | Promise<string>;
  /**
   * Also send the signed-in Eigent account to this Brain. Off unless set:
   * a Brain on another machine does not get the account by default.
   */
  sendAccount?: boolean;
}

const connections = new Map<string, BrainConnection>();
const listeners = new Set<() => void>();

function normalizeEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`"${endpoint}" is not an address of an Eigent`);
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(`"${endpoint}" is not an address of an Eigent`);
  }
  return url.href.replace(/\/+$/, '');
}

/** Add a connection, or replace the one with the same id. */
export function registerBrainConnection(connection: BrainConnection): void {
  const id = connection.id?.trim();
  if (!id || id === LOCAL_CONNECTION_ID) {
    throw new Error(`"${connection.id}" cannot be used as a connection id`);
  }
  const endpoint = normalizeEndpoint(connection.endpoint);
  connections.set(id, { ...connection, id, endpoint });
  // So code that asks where requests go reads the same address.
  setConnectionConfig({ brainEndpoint: endpoint }, id);
  listeners.forEach((listener) => listener());
}

export function unregisterBrainConnection(id: string): void {
  if (!connections.delete(id)) return;
  setConnectionConfig({ brainEndpoint: '' }, id);
  listeners.forEach((listener) => listener());
}

export function getBrainConnection(id: string): BrainConnection | null {
  return connections.get(id) ?? null;
}

export function listBrainConnections(): BrainConnection[] {
  return [...connections.values()];
}

export function isBrainConnectionAvailable(id: string): boolean {
  return id === LOCAL_CONNECTION_ID || connections.has(id);
}

/** Called after a connection is added, replaced or removed. */
export function onBrainConnectionsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A connection that is named but not set up on this device. */
export class BrainConnectionUnavailableError extends Error {
  readonly code = 'BRAIN_CONNECTION_UNAVAILABLE';
  constructor(readonly connectionId: string) {
    super(
      `The connection "${connectionId}" is not set up on this device, so Eigent cannot be reached there.`
    );
    this.name = 'BrainConnectionUnavailableError';
  }
}

/**
 * The registered connection with this id. A request for a connection that is
 * not set up fails here: it is never sent to another Brain instead.
 */
export function requireBrainConnection(id: string): BrainConnection {
  const connection = connections.get(id);
  if (!connection) throw new BrainConnectionUnavailableError(id);
  return connection;
}

/** The credential headers for a request to a registered connection. */
export async function brainConnectionHeaders(
  connection: BrainConnection
): Promise<Record<string, string>> {
  const token = String((await connection.getAccessToken()) ?? '').trim();
  return token ? { [BRAIN_ACCESS_TOKEN_HEADER]: token } : {};
}

/** Make a connection the one that requests use when they name none. */
export function selectBrainConnection(id: string): void {
  setCurrentConnectionId(id);
}

export function currentBrainConnectionId(): string {
  return getCurrentConnectionId();
}

/** For tests. */
export function resetBrainConnections(): void {
  for (const id of [...connections.keys()]) unregisterBrainConnection(id);
  setCurrentConnectionId(LOCAL_CONNECTION_ID);
}
