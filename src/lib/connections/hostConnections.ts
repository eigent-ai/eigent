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
 * The connections the user set up on this computer
 * (`~/.eigent/connections.json`, read by the desktop app's main process).
 *
 * Each one is registered with a function that asks the main process for its
 * access token when a request needs it. The token is not kept here, so a
 * token that is replaced in its file is used from the next request on.
 */

import type { AppHost } from '@/host/types';
import { registerBrainConnection } from './registry';
import { setSpaceConnection } from './spaceConnections';

/** Register them; returns the ids that were added. Never throws. */
export async function loadHostBrainConnections(
  host: AppHost
): Promise<string[]> {
  const api = host.electronAPI;
  if (!api?.listBrainConnections || !api.getBrainConnectionToken) return [];
  const added: string[] = [];
  try {
    const connections = await api.listBrainConnections();
    for (const connection of Array.isArray(connections) ? connections : []) {
      try {
        const id = String(connection.id);
        registerBrainConnection({
          id,
          ...(connection.name ? { name: String(connection.name) } : {}),
          endpoint: String(connection.url),
          sendAccount: connection.sendAccount === true,
          getAccessToken: async () =>
            String((await api.getBrainConnectionToken(id)) ?? ''),
        });
        added.push(id);
        // The Spaces the user listed for this connection use it.
        for (const spaceId of Array.isArray(connection.spaces)
          ? connection.spaces
          : []) {
          if (typeof spaceId === 'string' && spaceId) {
            setSpaceConnection(spaceId, id);
          }
        }
      } catch (error) {
        console.warn('[connections] A connection was not usable', error);
      }
    }
  } catch (error) {
    console.warn('[connections] Could not read the connections', error);
  }
  return added;
}
