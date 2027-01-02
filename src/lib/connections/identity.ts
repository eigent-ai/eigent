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
 * Which Brain answers at each connection.
 *
 * A Brain that other machines can reach states its own id in the answer of
 * `GET /health` (`brain_id`, docs/channel-protocol.md). A Space whose home is
 * that id runs there, and every device finds it through its own connection,
 * whatever each device calls that connection or its address.
 *
 * The id is remembered on this device, so a Space keeps its place while its
 * Brain is off. An address that starts to answer with another id is another
 * Brain: Spaces of the first one are not sent to it.
 */

import { checkBackendHealth } from '@/api/http';
import { getBrainVersionCheck, onBrainHealth } from '@/lib/brainVersion';
import { useSpaceHomeStore, type ConnectedBrain } from '@/lib/spaceHome';
import { LOCAL_CONNECTION_ID } from '@/store/connectionStore';
import { create } from 'zustand';
import {
  getBrainConnection,
  listBrainConnections,
  onBrainConnectionsChanged,
} from './registry';

const STORAGE_KEY = 'eigent-connection-brains';

interface KnownBrain {
  /** The address the id was read at. */
  endpoint: string;
  brainId: string;
}

export type ConnectionStatus = 'unchecked' | 'online' | 'offline';

/** Whether each connection answered its last check. */
export const useConnectionStatusStore = create<{
  byId: Record<string, ConnectionStatus>;
}>(() => ({ byId: {} }));

let knownBrains: Record<string, KnownBrain> | null = null;

function known(): Record<string, KnownBrain> {
  if (knownBrains) return knownBrains;
  knownBrains = {};
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const byConnection = stored?.version === 1 ? stored.byConnection : null;
    for (const [id, value] of Object.entries(byConnection ?? {})) {
      const { endpoint, brainId } = (value ?? {}) as Partial<KnownBrain>;
      if (typeof endpoint === 'string' && typeof brainId === 'string') {
        knownBrains[id] = { endpoint, brainId };
      }
    }
  } catch {
    // No storage, or not ours: the Brains are asked again.
  }
  return knownBrains;
}

function save(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, byConnection: known() })
    );
  } catch {
    // Kept for this run of the app only.
  }
}

/** The id of the Brain behind a connection, when it is known. */
export function brainIdOfConnection(connectionId: string): string | null {
  const connection = getBrainConnection(connectionId);
  const brain = known()[connectionId];
  return connection && brain?.endpoint === connection.endpoint
    ? brain.brainId
    : null;
}

/** Tell the Space homes which Brains this device can reach. */
function publish(): void {
  const brains: Record<string, ConnectedBrain> = {};
  for (const { id, name, endpoint } of listBrainConnections()) {
    const brainId = brainIdOfConnection(id);
    // Two connections to one Brain: the first in the settings file is used.
    if (!brainId || brains[brainId]) continue;
    brains[brainId] = {
      connectionId: id,
      name: name || new URL(endpoint).host,
    };
  }
  const current = useSpaceHomeStore.getState().brains ?? {};
  if (JSON.stringify(current) !== JSON.stringify(brains)) {
    useSpaceHomeStore.setState({ brains });
  }
}

function noteBrain(connectionId: string, brainId: string | null): void {
  const connection = getBrainConnection(connectionId);
  if (!connection) return;
  const map = known();
  const { endpoint } = connection;
  if (brainId) map[connectionId] = { endpoint, brainId };
  else delete map[connectionId];
  save();
  publish();
}

/** Ask the Brain of a connection who it is. False when it does not answer. */
export async function refreshBrainIdentity(
  connectionId: string
): Promise<boolean> {
  const online = await checkBackendHealth(connectionId);
  if (getBrainConnection(connectionId)) {
    useConnectionStatusStore.setState(({ byId }) => ({
      byId: { ...byId, [connectionId]: online ? 'online' : 'offline' },
    }));
  }
  return online;
}

let pendingRefresh: Promise<unknown> | null = null;

/** Ask every connection. Ends when all answered or timed out. */
export function refreshBrainIdentities(): Promise<void> {
  const refresh = Promise.all(
    listBrainConnections().map(({ id }) => refreshBrainIdentity(id))
  ).then(() => {
    if (pendingRefresh === refresh) pendingRefresh = null;
  });
  pendingRefresh = refresh;
  return refresh;
}

/** The check that is under way, if one is. */
export function pendingBrainIdentities(): Promise<unknown> | null {
  return pendingRefresh;
}

/** Follow the health answers and the connections. Returns how to stop. */
export function followBrainIdentities(): () => void {
  publish();
  const stops = [
    onBrainConnectionsChanged(publish),
    onBrainHealth((connectionId) => {
      if (connectionId === LOCAL_CONNECTION_ID) return;
      noteBrain(
        connectionId,
        getBrainVersionCheck(connectionId)?.brainId ?? null
      );
    }),
  ];
  return () => stops.forEach((stop) => stop());
}

/** For tests. */
export function resetBrainIdentities(): void {
  knownBrains = null;
  pendingRefresh = null;
  useConnectionStatusStore.setState({ byId: {} });
  useSpaceHomeStore.setState({ brains: {} });
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}
