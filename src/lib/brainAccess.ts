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
 * Access token of a standalone Brain, for the Web client. The desktop app
 * proves itself with its own capability and never sends this header.
 *
 * VITE_BRAIN_ACCESS_TOKEN is inlined at build time, so the built files hold
 * the token: serve them only to people who may use that Brain.
 */

import { createHost } from '@/host/createHost';
import { getConnectionConfig } from '@/store/connectionStore';

export const BRAIN_ACCESS_TOKEN_HEADER = 'X-Eigent-Brain-Token';

/** Header for a request that is known to go to the connected Brain. */
export function brainAccessHeaders(): Record<string, string> {
  const token = String(import.meta.env.VITE_BRAIN_ACCESS_TOKEN ?? '').trim();
  if (!token) return {};
  const host = createHost();
  if (host.electronAPI || host.ipcRenderer) return {};
  return { [BRAIN_ACCESS_TOKEN_HEADER]: token };
}

/**
 * The same header for any URL, or none when it is not on that Brain. Only
 * for the Brain a web build was made for; other connections send their token
 * through `@/api/http`.
 */
export function brainAccessHeadersFor(url: string): Record<string, string> {
  const endpoint = getConnectionConfig().brainEndpoint;
  if (!endpoint) return {};
  try {
    const target = new URL(url, window.location.href);
    const brain = new URL(
      `${endpoint.replace(/\/$/, '')}/`,
      window.location.href
    );
    return target.origin === brain.origin &&
      target.pathname.startsWith(brain.pathname)
      ? brainAccessHeaders()
      : {};
  } catch {
    return {};
  }
}
