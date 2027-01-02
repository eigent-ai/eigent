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
 * Whether this app and a Brain it is connected to can work together.
 *
 * A Brain states its version and the protocol version it speaks in the answer
 * of `GET /health` (docs/channel-protocol.md). The app reads them before it
 * starts a Task.
 */

import i18next from 'i18next';

/** Versions of docs/channel-protocol.md this app can work with. */
export const MIN_PROTOCOL_VERSION = 1;
export const MAX_PROTOCOL_VERSION = 1;

export interface BrainVersionCheck {
  /** `newer`: the Brain is too new for this app. `older`: too old. */
  mismatch: 'newer' | 'older' | null;
  /** The Brain's own version, when it states one. */
  version: string | null;
  protocolVersion: number;
  /** Which Brain this is, when it can be reached from other machines. */
  brainId: string | null;
}

export function checkBrainVersion(health: unknown): BrainVersionCheck {
  const body =
    health && typeof health === 'object'
      ? (health as Record<string, unknown>)
      : {};
  // A Brain from before the health answer stated it speaks version 1.
  const protocolVersion = Number.isInteger(body.protocol_version)
    ? (body.protocol_version as number)
    : 1;
  const version =
    typeof body.version === 'string' &&
    body.version &&
    body.version !== 'unknown'
      ? body.version
      : null;
  const mismatch =
    protocolVersion > MAX_PROTOCOL_VERSION
      ? 'newer'
      : protocolVersion < MIN_PROTOCOL_VERSION
        ? 'older'
        : null;
  const brainId =
    typeof body.brain_id === 'string' && body.brain_id ? body.brain_id : null;
  return { mismatch, version, protocolVersion, brainId };
}

const checksByConnection = new Map<string, BrainVersionCheck>();
const listeners = new Set<(connectionId: string) => void>();

/** Keep what the Brain of a connection answered to its last health check. */
export function recordBrainHealth(connectionId: string, health: unknown): void {
  checksByConnection.set(connectionId, checkBrainVersion(health));
  listeners.forEach((listener) => listener(connectionId));
}

/** The last recorded check of a connection, if it has been checked. */
export function getBrainVersionCheck(
  connectionId: string
): BrainVersionCheck | null {
  return checksByConnection.get(connectionId) ?? null;
}

/** Called after each recorded answer. */
export function onBrainHealth(
  listener: (connectionId: string) => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetBrainVersionChecks(): void {
  checksByConnection.clear();
}

/**
 * Why this app cannot start Tasks on the checked Brain, in the user's
 * language, or null when it can.
 */
export function brainVersionMismatchMessage(
  check: BrainVersionCheck | null
): string | null {
  if (!check?.mismatch) return null;
  return check.mismatch === 'newer'
    ? i18next.t('chat.eigent-newer-than-app', {
        defaultValue:
          '❌ This app is older than the Eigent it is connected to, so it cannot start Tasks there. Update this app, then try again.',
      })
    : i18next.t('chat.eigent-older-than-app', {
        defaultValue:
          '❌ The Eigent this app is connected to is older than this app, so it cannot start Tasks there. Update that Eigent, then try again.',
      });
}
