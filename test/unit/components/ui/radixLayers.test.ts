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

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

// Radix keeps its open layers and focus traps in module state. A Select in a
// Dialog only works while both packages resolve to the same copy: with two
// copies, Escape or a click outside the menu also closes the dialog, the page
// can stay unclickable, and the keyboard can't pick an option. So the packages
// below have to be updated together.
const LAYERED = [
  '@radix-ui/react-dialog',
  '@radix-ui/react-popover',
  '@radix-ui/react-select',
  '@radix-ui/react-tooltip',
];

function copiesOf(shared: string): string[] {
  const menu = createRequire(
    require.resolve('@radix-ui/react-dropdown-menu')
  ).resolve('@radix-ui/react-menu');
  const entries = [...LAYERED.map((name) => require.resolve(name)), menu];
  return [
    ...new Set(entries.map((from) => createRequire(from).resolve(shared))),
  ];
}

describe('Radix overlay packages', () => {
  it.each(['@radix-ui/react-dismissable-layer', '@radix-ui/react-focus-scope'])(
    'share one copy of %s',
    (shared) => {
      expect(copiesOf(shared)).toHaveLength(1);
    }
  );
});
