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
 * (`registry.ts`) and which one each Space uses (`spaceConnections.ts`).
 */

import { runEventIngressRegistry } from '@/lib/runEvents/registry';
import { useSpaceStore } from '@/store/spaceStore';
import { followActiveSpace } from './spaceConnections';

export * from './hostConnections';
export * from './registry';
export * from './spaceConnections';

/**
 * Keep requests on the Brain of the Space on screen. Call once when the app
 * starts; the returned function stops it.
 *
 * When another Brain becomes the current one, the event streams that follow
 * Tasks on the Brain that was left are closed. Those Tasks keep running there.
 * Their streams open again, after the last event already shown, when their
 * Space is opened.
 */
export function followActiveSpaceConnection(): () => void {
  return followActiveSpace(
    {
      getActiveSpaceId: () => useSpaceStore.getState().activeSpaceId,
      subscribe: (listener) => useSpaceStore.subscribe(listener),
    },
    () => runEventIngressRegistry.clear()
  );
}
