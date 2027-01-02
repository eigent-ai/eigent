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
 * Which Session, Task or Space an id belongs to, for requests that name only
 * the id (`/runs/<id>/…`).
 *
 * The router (`routing.ts`) reads it to find the Brain that holds the record.
 * An id that was never noted goes to the Brain inside the app, which answers
 * that it does not know it.
 */

export interface RequestOwner {
  spaceId?: string | null;
  projectId?: string | null;
}

/** Enough for every Task of a long day; the oldest ones are dropped first. */
const MAX_OWNERS = 5_000;

const owners = new Map<string, RequestOwner>();

/** Note what a record belongs to. Later notes replace earlier ones. */
export function rememberRequestOwner(
  recordId: string | null | undefined,
  owner: RequestOwner
): void {
  if (!recordId || (!owner.projectId && !owner.spaceId)) return;
  owners.delete(recordId);
  owners.set(recordId, owner);
  if (owners.size > MAX_OWNERS) owners.delete(owners.keys().next().value!);
}

/** Note the Session a Run (a Task's execution) belongs to. */
export function rememberRun(
  runId: string | null | undefined,
  projectId: string | null | undefined
): void {
  rememberRequestOwner(runId, { projectId });
}

export function requestOwner(recordId: string): RequestOwner | null {
  return owners.get(recordId) ?? null;
}

/** For tests. */
export function resetRequestOwners(): void {
  owners.clear();
}
