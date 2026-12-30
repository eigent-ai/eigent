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
 * The model each Session's Run started with.
 *
 * A follow-up in an open Session goes to the Run Brain still holds, and that
 * Run keeps the model it started with: the follow-up request carries no model.
 * So a model picked afterwards, or a Codex model that was disconnected since,
 * only takes effect in a new Run. The follow-up admission compares the
 * Session's model with the one recorded here to know when to start one.
 *
 * Kept in memory only: after a window reload every follow-up starts a new Run.
 */

interface ModelIdentity {
  modelType: string;
  cloud_model_type?: string;
  codex_model_type?: string;
  provider_id?: number;
}

const runModels = new Map<string, string>();

function modelKey(selection: ModelIdentity) {
  return JSON.stringify([
    selection.modelType,
    selection.cloud_model_type ?? null,
    selection.codex_model_type ?? null,
    selection.provider_id ?? null,
  ]);
}

/** Record the model a Session's new Run started with. */
export function rememberRunModel(
  projectId: string,
  selection: ModelIdentity
): void {
  runModels.set(projectId, modelKey(selection));
}

/** True when the Session's model differs from the one its Run started with. */
export function runModelChanged(
  projectId: string,
  selection: ModelIdentity | null | undefined
): boolean {
  const started = runModels.get(projectId);
  return Boolean(started && selection && modelKey(selection) !== started);
}

/** For tests. */
export function clearRunModels(): void {
  runModels.clear();
}
