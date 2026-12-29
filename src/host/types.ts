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
// Host abstraction: desktop (Electron) vs web. No explicit platform checks.
// See docs/design/04-client.md.

import type { AppCommandId } from '@/shared/appCommands';
import type { NativeMenuLocale } from '@/shared/nativeMenu';
import type { SubframeLoadFailure } from '@/shared/subframeLoadFailure';
import type {
  WindowAppMenuAnchor,
  WindowChromeTheme,
} from '@/shared/windowChrome';
import type {
  WindowCloseRequest,
  WindowCloseResponse,
} from '@/shared/windowClose';

/** Typed slice for new app-shell IPC without widening the legacy host surface. */
export interface AppShellElectronAPI {
  closeWindow?: (isForceQuit?: boolean) => void;
  getPlatform?: () => string;
  onAppCommand?: (callback: (command: AppCommandId) => void) => () => void;
  onCloseRequest?: (
    callback: (request: WindowCloseRequest) => void
  ) => () => void;
  respondToCloseRequest?: (response: WindowCloseResponse) => void;
  setNativeMenuLocale?: (locale: NativeMenuLocale) => void;
  onSubframeLoadFailed?: (
    callback: (failure: SubframeLoadFailure) => void
  ) => () => void;
  /** A press inside a preview `<webview>` guest, by guest webContents id. */
  onPreviewGuestPointerDown?: (
    callback: (guestWebContentsId: number) => void
  ) => () => void;
  setWindowChromeTheme?: (theme: WindowChromeTheme) => void;
  openWindowAppMenu?: (anchor: WindowAppMenuAnchor) => void;
}

export interface AppHost {
  electronAPI: any;
  ipcRenderer: any;
}
