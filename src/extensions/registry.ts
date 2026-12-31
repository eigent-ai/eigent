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
 * Views and menu entries that a build adds to the app from its own files.
 *
 * A build places a folder under `src/extensions/` whose `index.ts` (or
 * `index.tsx`) default-exports an `AppExtension`. `src/extensions/index.ts`
 * finds it; no existing file is edited. This repository ships none, so the
 * lists here are empty.
 */

import type { LucideIcon } from 'lucide-react';
import type { ReactElement } from 'react';

/** A page inside the signed-in app, next to Home and Settings. */
export interface AppExtensionRoute {
  /** An absolute route path, for example `/reports`. */
  path: string;
  element: ReactElement;
}

/** An entry in the menu that opens from the user's avatar. */
export interface AppExtensionMenuEntry {
  id: string;
  /** Called on every render, so it can follow the chosen language. */
  label: () => string;
  icon?: LucideIcon;
  onSelect: (context: { navigate: (path: string) => void }) => void;
}

export interface AppExtension {
  /** Unique among extensions; a second one with the same id is refused. */
  id: string;
  routes?: AppExtensionRoute[];
  userMenuEntries?: AppExtensionMenuEntry[];
  /** Runs once when the app starts, before the first render. */
  setup?: () => void;
}

const extensions = new Map<string, AppExtension>();

/**
 * Add an extension. Throws when it can't be used, also when its `setup` fails;
 * it is then not added.
 */
export function registerAppExtension(extension: AppExtension): void {
  if (!extension?.id) {
    throw new Error('An app extension needs an id');
  }
  if (extensions.has(extension.id)) {
    throw new Error(`App extension "${extension.id}" is already registered`);
  }
  extension.setup?.();
  extensions.set(extension.id, extension);
}

export function getAppExtensions(): AppExtension[] {
  return [...extensions.values()];
}

export function getAppExtensionRoutes(): AppExtensionRoute[] {
  return getAppExtensions().flatMap((extension) => extension.routes ?? []);
}

export function getAppExtensionMenuEntries(): AppExtensionMenuEntry[] {
  return getAppExtensions().flatMap(
    (extension) => extension.userMenuEntries ?? []
  );
}

/** The label of an entry, or its id when the entry can't give one. */
export function getAppExtensionMenuLabel(entry: AppExtensionMenuEntry): string {
  try {
    return entry.label();
  } catch (error) {
    console.error(`[extensions] Menu entry "${entry.id}" has no label`, error);
    return entry.id;
  }
}

/** For tests. */
export function resetAppExtensions(): void {
  extensions.clear();
}

/**
 * Register what a set of extension modules exports. A module default-exports
 * one `AppExtension` or a list of them; anything else is ignored. An extension
 * that can't be registered is left out and logged: the app starts without it.
 */
export function registerAppExtensionModules(
  modules: Record<string, unknown>
): void {
  // By path, so the order does not depend on how the files were found.
  for (const path of Object.keys(modules).sort()) {
    const exported = (modules[path] as { default?: unknown } | null)?.default;
    const found = Array.isArray(exported) ? exported : [exported];
    for (const extension of found) {
      if (extension && typeof extension === 'object' && 'id' in extension) {
        try {
          registerAppExtension(extension as AppExtension);
        } catch (error) {
          console.error(`[extensions] ${path} was left out`, error);
        }
      }
    }
  }
}
