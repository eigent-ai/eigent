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
 * Parts that a build adds to the main process from its own files.
 *
 * A build places a folder under `electron/main/extensions/` whose `index.ts`
 * default-exports a `MainExtension`. It is found here and registered when the
 * app is ready; no existing file is edited. This repository ships none.
 */

import type { App, BrowserWindow, IpcMain } from 'electron';

export interface MainExtensionContext {
  app: App;
  ipcMain: IpcMain;
  getMainWindow: () => BrowserWindow | null;
  log: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

export interface MainExtension {
  /** Unique among extensions; a second one with the same id is skipped. */
  id: string;
  /** Called once, after the app's own IPC handlers are registered. */
  register: (context: MainExtensionContext) => void | Promise<void>;
}

/** The extensions that a set of modules default-exports, ordered by path. */
export function collectMainExtensions(
  modules: Record<string, unknown>
): MainExtension[] {
  const found = new Map<string, MainExtension>();
  for (const path of Object.keys(modules).sort()) {
    const exported = (modules[path] as { default?: unknown } | null)?.default;
    for (const extension of Array.isArray(exported) ? exported : [exported]) {
      if (
        extension &&
        typeof extension === 'object' &&
        typeof (extension as MainExtension).id === 'string' &&
        typeof (extension as MainExtension).register === 'function' &&
        !found.has((extension as MainExtension).id)
      ) {
        found.set((extension as MainExtension).id, extension as MainExtension);
      }
    }
  }
  return [...found.values()];
}

/**
 * Register every extension. One that fails is logged and skipped, so it
 * cannot keep the app from starting.
 */
export async function registerMainExtensions(
  context: MainExtensionContext,
  extensions: MainExtension[] = collectMainExtensions(
    import.meta.glob('./*/index.ts', { eager: true })
  )
): Promise<string[]> {
  const registered: string[] = [];
  for (const extension of extensions) {
    try {
      await extension.register(context);
      registered.push(extension.id);
    } catch (error) {
      context.log.error(
        `[extensions] "${extension.id}" could not be registered:`,
        error
      );
    }
  }
  return registered;
}
