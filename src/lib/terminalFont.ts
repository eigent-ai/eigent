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

import { whenCodeFontReady } from '@/lib/fontPreferences';
import { useAuthStore } from '@/store/authStore';
import type { Terminal } from '@xterm/xterm';

// Keep the parser and its scrollback alive across font changes. On reattach
// a retained shell also picks up any change made while it was detached.
export function followTerminalFont(terminal: Terminal, refit: () => void) {
  let cancel: (() => void) | undefined;
  let attaching = true;
  const update = (name: string) => {
    cancel?.();
    cancel = whenCodeFontReady(name, (family) => {
      if (terminal.options.fontFamily === family) return;
      terminal.options.fontFamily = family;
      // Each terminal already schedules its initial fit after opening.
      if (!attaching) refit();
    });
  };
  update(useAuthStore.getState().codeFont);
  attaching = false;
  const unsubscribe = useAuthStore.subscribe((state, previous) => {
    if (state.codeFont !== previous.codeFont) update(state.codeFont);
  });
  return () => {
    unsubscribe();
    cancel?.();
  };
}
