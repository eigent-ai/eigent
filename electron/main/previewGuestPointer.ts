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

import {
  isGuestPressInput,
  PREVIEW_GUEST_POINTER_DOWN_CHANNEL,
} from '../../src/shared/previewGuestPointer';

/** The parts of Electron's WebContents this module uses. */
interface GuestContents {
  readonly id: number;
  on(
    event: 'input-event',
    listener: (event: unknown, input: { type: string }) => void
  ): unknown;
  off(
    event: 'input-event',
    listener: (event: unknown, input: { type: string }) => void
  ): unknown;
}

interface HostContents {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

/**
 * Tell the host page when the user presses inside a preview guest, so the
 * renderer can make the guest's Session active (see
 * PREVIEW_GUEST_POINTER_DOWN_CHANNEL for why the page cannot see it).
 * Returns a function that stops forwarding.
 */
export function forwardPreviewGuestPresses(
  guest: GuestContents,
  host: HostContents
): () => void {
  const guestId = guest.id;
  const listener = (_event: unknown, input: { type: string }) => {
    if (!isGuestPressInput(input.type) || host.isDestroyed()) return;
    host.send(PREVIEW_GUEST_POINTER_DOWN_CHANNEL, guestId);
  };
  guest.on('input-event', listener);
  return () => {
    guest.off('input-event', listener);
  };
}
