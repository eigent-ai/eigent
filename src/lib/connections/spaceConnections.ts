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
 * Which connection each Space uses.
 *
 * A Space names one connection; a Space that names none uses `local`, the
 * Brain inside the app. The choice is kept on this device only: it says how
 * this device reaches the Brain that runs the Space, which another device may
 * do differently.
 *
 * The current connection follows the active Space, so every request made for
 * the Space on screen goes to its Brain.
 */

import {
  getCurrentConnectionId,
  LOCAL_CONNECTION_ID,
} from '@/store/connectionStore';
import { selectBrainConnection } from './registry';

const STORAGE_KEY = 'eigent-space-connections';

let connectionBySpace: Record<string, string> | null = null;
const listeners = new Set<() => void>();

function load(): Record<string, string> {
  if (connectionBySpace) return connectionBySpace;
  connectionBySpace = {};
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const bySpace = stored?.version === 1 ? stored.bySpace : null;
    if (bySpace && typeof bySpace === 'object') {
      for (const [spaceId, connectionId] of Object.entries(bySpace)) {
        if (typeof connectionId === 'string' && connectionId) {
          connectionBySpace[spaceId] = connectionId;
        }
      }
    }
  } catch {
    // No storage, or not ours: every Space uses the Brain inside the app.
  }
  return connectionBySpace;
}

function save(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, bySpace: load() })
    );
  } catch {
    // Kept for this run of the app only.
  }
}

/** The connection a Space uses: `local` unless it names another. */
export function getSpaceConnectionId(spaceId: string | null | undefined) {
  return (spaceId && load()[spaceId]) || LOCAL_CONNECTION_ID;
}

/** Make a Space use a connection. `null` or `local` is the Brain in the app. */
export function setSpaceConnection(
  spaceId: string,
  connectionId: string | null
): void {
  const map = load();
  const next =
    connectionId && connectionId !== LOCAL_CONNECTION_ID ? connectionId : null;
  if ((map[spaceId] ?? null) === next) return;
  if (next) map[spaceId] = next;
  else delete map[spaceId];
  save();
  listeners.forEach((listener) => listener());
}

/** The Spaces that name a connection other than `local`. */
export function listSpaceConnections(): Record<string, string> {
  return { ...load() };
}

export function onSpaceConnectionChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Where the active Space comes from: the Space store in the app. */
export interface ActiveSpaceSource {
  getActiveSpaceId: () => string | null | undefined;
  subscribe: (listener: () => void) => () => void;
}

/**
 * Keep the current connection on the one the active Space names, from now
 * until the returned function is called. `onSwitch` runs after each change of
 * connection, for state that belongs to the Brain that was left.
 *
 * A Space that names a connection which is not set up on this device still
 * selects it: its requests then fail with a clear error and are never sent to
 * another Brain.
 */
export function followActiveSpace(
  source: ActiveSpaceSource,
  onSwitch?: (connectionId: string) => void
): () => void {
  const apply = () => {
    const connectionId = getSpaceConnectionId(source.getActiveSpaceId());
    if (connectionId === getCurrentConnectionId()) return;
    selectBrainConnection(connectionId);
    onSwitch?.(connectionId);
  };
  apply();
  const stops = [source.subscribe(apply), onSpaceConnectionChanged(apply)];
  return () => stops.forEach((stop) => stop());
}

/** For tests. */
export function resetSpaceConnections(): void {
  connectionBySpace = null;
  listeners.clear();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}
