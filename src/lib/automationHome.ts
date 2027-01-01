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

import {
  resolveSpaceHome,
  useSpaceHomeStore,
  type SpaceHome,
} from '@/lib/spaceHome';
import { refreshSpaceHome } from '@/lib/spaceHomeClaims';
import { proxyFetchTrigger } from '@/service/triggerApi';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { useSpaceStore } from '@/store/spaceStore';

export interface AutomationRunTarget {
  triggerId: number;
  projectId?: string | null;
  /** The Automation's Space, when its record is at hand. */
  spaceId?: string | null;
}

/** The Space of an Automation as the server has it, from its Session first. */
function savedSpaceId({ projectId, spaceId }: AutomationRunTarget) {
  return (
    useSpaceStore.getState().getProjectMeta(projectId)?.spaceId ||
    spaceId ||
    undefined
  );
}

/** A Session opened only here; it may have fallen back to the open Space. */
function runtimeSpaceId({ projectId }: AutomationRunTarget) {
  return projectId
    ? useProjectRuntimeStore.getState().getProjectById(projectId)?.spaceId
    : undefined;
}

/** What this app already knows, for a message or a disabled control. */
export function getKnownAutomationHome(target: AutomationRunTarget): SpaceHome {
  const spaceId = savedSpaceId(target) || runtimeSpaceId(target);
  return resolveSpaceHome(
    spaceId ? useSpaceStore.getState().spaces[spaceId] : null
  );
}

/**
 * The Space an Automation runs in, read from the server when this app has not
 * loaded its Session or its record.
 */
export async function resolveAutomationSpaceId(
  target: AutomationRunTarget
): Promise<string | undefined> {
  const known = savedSpaceId(target);
  if (known) return known;
  try {
    const trigger = await proxyFetchTrigger(target.triggerId);
    return savedSpaceId({
      ...target,
      projectId: target.projectId || trigger.project_id,
      spaceId: trigger.space_id,
    });
  } catch (error) {
    console.warn('[automationHome] Could not load the Automation:', error);
    return undefined;
  }
}

/**
 * Which computer runs an Automation. The server offers every execution to
 * every signed-in computer, so each one asks this before it takes a run: only
 * the computer the Space is on may. Without an answer the run is taken, as it
 * was before homes were recorded.
 */
export async function resolveAutomationHome(
  target: AutomationRunTarget
): Promise<SpaceHome> {
  if (!useSpaceHomeStore.getState().device) return { place: 'unknown' };
  const spaceId =
    (await resolveAutomationSpaceId(target)) || runtimeSpaceId(target);
  if (!spaceId) return { place: 'unknown' };
  // The Space may be newer than this app's list, or have moved since.
  await refreshSpaceHome(spaceId, { addMissing: true });
  return resolveSpaceHome(useSpaceStore.getState().spaces[spaceId]);
}
