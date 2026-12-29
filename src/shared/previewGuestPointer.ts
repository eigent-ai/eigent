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
 * Main -> renderer: the user pressed inside a session preview `<webview>`
 * guest. The payload is the guest's webContents id, which the renderer
 * matches with `<webview>.getWebContentsId()`.
 *
 * The host page cannot see this itself. Guest pointer events stay in the
 * guest, and from Electron 45 (Chromium 156) a click that moves focus into a
 * guest, or from one guest to another, no longer fires `focus` on the host
 * `<webview>` element. Without this, clicking a second pane's browser would
 * not make that pane's Session active.
 */
export const PREVIEW_GUEST_POINTER_DOWN_CHANNEL =
  'preview-guest-pointer-down' as const;

/** Electron `input-event` types that mean the user pressed inside the guest. */
const GUEST_PRESS_INPUT_TYPES = new Set(['mouseDown', 'touchStart']);

export function isGuestPressInput(type: string): boolean {
  return GUEST_PRESS_INPUT_TYPES.has(type);
}

export function isGuestWebContentsId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
