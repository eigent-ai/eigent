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
 * The connection layer of the app: which Brains it can talk to
 * (`registry.ts`), which Brain answers at each (`identity.ts`) and which one a
 * request goes to (`routing.ts`).
 */

import type { AppHost } from '@/host/types';
import { setBrainRequestRouter } from '@/store/connectionStore';
import { loadHostBrainConnections } from './hostConnections';
import { followBrainIdentities, refreshBrainIdentities } from './identity';
import { connectionForRequest, waitForConnections } from './routing';

export * from './hostConnections';
export * from './identity';
export * from './registry';
export * from './requestOwners';
export * from './routing';

/**
 * Set up the connections of this device. Call once when the app starts, before
 * anything is requested; the returned function takes it down.
 */
export function startBrainConnections(host: AppHost): () => void {
  setBrainRequestRouter(connectionForRequest);
  const stopIdentities = followBrainIdentities();
  waitForConnections(
    loadHostBrainConnections(host).then((ids) => {
      // Requests wait for the list only. A Brain that is slow to say who it is
      // holds up its own Spaces, not the app.
      if (ids.length > 0) void refreshBrainIdentities();
    })
  );
  return () => {
    stopIdentities();
    setBrainRequestRouter(null);
  };
}
