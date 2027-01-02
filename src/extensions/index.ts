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
 * Loads the app extensions of this build: every `src/extensions/<name>/index.ts`
 * or `index.tsx`. There is none in this repository. See `registry.ts`.
 */

import { registerAppExtensionModules } from './registry';

registerAppExtensionModules(
  import.meta.glob('./*/index.{ts,tsx}', { eager: true })
);

export {
  getAppExtensionMenuEntries,
  getAppExtensionMenuLabel,
  getAppExtensionRoutes,
  getAppExtensions,
  registerAppExtension,
} from './registry';
export type {
  AppExtension,
  AppExtensionMenuEntry,
  AppExtensionRoute,
} from './registry';
