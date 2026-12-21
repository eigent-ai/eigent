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

import type { Transition } from 'framer-motion';

// Standalone controls share the same fill as selected navigation rows.
export const SIDEBAR_CONTROL_STATE_CLASS =
  'hover:bg-ds-neutral-default-default data-[state=open]:bg-ds-neutral-default-default aria-pressed:bg-ds-neutral-default-default';

// Icon actions sit on a highlighted tab, so their fill uses the sidebar surface.
export const SIDEBAR_ROW_ACTION_CLASS =
  'hover:bg-ds-neutral-subtle-default data-[state=open]:bg-ds-neutral-subtle-default';

/** Shared spring for app-sidebar fold and page-layout motion. */
export const SIDEBAR_FOLD_SPRING: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 38,
  mass: 0.85,
};

/** Radix tooltip content: cap width so long labels (e.g. session titles) wrap. */
export const SIDEBAR_TOOLTIP_CONTENT_CLASS =
  'max-w-[400px] break-words whitespace-normal';
