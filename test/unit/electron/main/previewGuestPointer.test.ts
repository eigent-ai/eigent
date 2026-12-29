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

import { PREVIEW_GUEST_POINTER_DOWN_CHANNEL } from '@/shared/previewGuestPointer';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { forwardPreviewGuestPresses } from '../../../../electron/main/previewGuestPointer';

function fakeGuest(id: number) {
  return Object.assign(new EventEmitter(), { id });
}

function fakeHost() {
  return { isDestroyed: vi.fn(() => false), send: vi.fn() };
}

describe('forwardPreviewGuestPresses', () => {
  it('reports mouse and touch presses in the guest to the host page', () => {
    const guest = fakeGuest(31);
    const host = fakeHost();
    forwardPreviewGuestPresses(guest, host);

    guest.emit('input-event', {}, { type: 'mouseMove' });
    guest.emit('input-event', {}, { type: 'keyDown' });
    guest.emit('input-event', {}, { type: 'mouseUp' });
    expect(host.send).not.toHaveBeenCalled();

    guest.emit('input-event', {}, { type: 'mouseDown' });
    guest.emit('input-event', {}, { type: 'touchStart' });
    expect(host.send).toHaveBeenCalledTimes(2);
    expect(host.send).toHaveBeenCalledWith(
      PREVIEW_GUEST_POINTER_DOWN_CHANNEL,
      31
    );
  });

  it('does not send to a destroyed host and stops when disposed', () => {
    const guest = fakeGuest(5);
    const host = fakeHost();
    const stop = forwardPreviewGuestPresses(guest, host);

    host.isDestroyed.mockReturnValue(true);
    guest.emit('input-event', {}, { type: 'mouseDown' });
    expect(host.send).not.toHaveBeenCalled();

    host.isDestroyed.mockReturnValue(false);
    stop();
    guest.emit('input-event', {}, { type: 'mouseDown' });
    expect(host.send).not.toHaveBeenCalled();
    expect(guest.listenerCount('input-event')).toBe(0);
  });
});
