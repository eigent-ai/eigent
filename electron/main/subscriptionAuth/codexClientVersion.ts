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

// The Codex client version to name when asking for an account's models. The
// server leaves out models that need a newer client than the version named, so
// a version fixed in this app would hide every model released after it. This
// asks npm which Codex CLI release is current and falls back to a known one.

const CODEX_CLIENT_VERSION_ENV = 'CODEX_CLIENT_VERSION';

// The Codex CLI release of late December 2026.
export const DEFAULT_CODEX_CLIENT_VERSION = '0.180.0';
export const CODEX_CLIENT_RELEASE_URL =
  'https://registry.npmjs.org/@openai/codex/latest';

const LOOKUP_TIMEOUT_MS = 3_000;
const FOUND_TTL_MS = 24 * 60 * 60 * 1000;
const FAILED_TTL_MS = 60 * 60 * 1000;

let cached: { version: string; expiresAt: number } | null = null;
let lookup: Promise<string> | null = null;

/** Major, minor and patch of a plain release version, else null. */
function releaseParts(version: unknown): number[] | null {
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)
    ? version.split('.').map(Number)
    : null;
}

function isNewer(version: number[], than: number[]): boolean {
  for (let index = 0; index < 3; index++) {
    if (version[index] !== than[index]) return version[index] > than[index];
  }
  return false;
}

async function lookUpRelease(): Promise<string> {
  let released: unknown;
  try {
    const response = await fetch(CODEX_CLIENT_RELEASE_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (response.ok)
      released = ((await response.json()) as { version?: unknown }).version;
  } catch {
    // Offline, or the registry is blocked: use the known release.
  }
  const parts = releaseParts(released);
  const version =
    parts && isNewer(parts, releaseParts(DEFAULT_CODEX_CLIENT_VERSION)!)
      ? parts.join('.')
      : DEFAULT_CODEX_CLIENT_VERSION;
  cached = {
    version,
    expiresAt: Date.now() + (parts ? FOUND_TTL_MS : FAILED_TTL_MS),
  };
  return version;
}

/** The newest Codex CLI release known. It is looked up at most once a day. */
export function codexClientVersion(): Promise<string> {
  const configured = process.env[CODEX_CLIENT_VERSION_ENV]?.trim();
  if (configured) return Promise.resolve(configured);
  if (cached && cached.expiresAt > Date.now())
    return Promise.resolve(cached.version);
  lookup ??= lookUpRelease().finally(() => {
    lookup = null;
  });
  return lookup;
}

/** Forget the looked-up version. For tests. */
export function resetCodexClientVersion(): void {
  cached = null;
  lookup = null;
}
