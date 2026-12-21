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

import { renameGeneratedAutomationSessions } from '@/lib/automationSessionName';
import { proxyFetchSpaceTriggers } from '@/service/triggerApi';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { useSpaceStore } from '@/store/spaceStore';
import { useTriggerStore } from '@/store/triggerStore';
import type { Trigger } from '@/types';
import { useEffect, useMemo, useState } from 'react';

/**
 * A Space's full Automation list as the server returned it, with the copies
 * the store held for the Space when the request started. A store copy that is
 * still that same object is not newer than the list.
 */
type SpaceAutomations = {
  spaceId: string;
  items: Trigger[];
  storedAtRequest: ReadonlyMap<number, Trigger>;
};

/**
 * A fetched Automation list per Space, so opening Sessions does not fetch it
 * every time. An entry is fetched again when the Automations this app knows
 * of for the Space change (created, edited or deleted here), and after
 * CACHE_TTL_MS so a change made on another device shows on a later open.
 */
type CachedAutomations = {
  pending: Promise<SpaceAutomations>;
  storeKey: string;
  loadedAt: number;
};

const CACHE_TTL_MS = 60 * 1000;
const automationsBySpace = new Map<string, CachedAutomations>();

function storedAutomationsInSpace(
  triggers: readonly Trigger[],
  spaceId: string | null | undefined
): Trigger[] {
  return triggers.filter((trigger) => trigger.space_id === spaceId);
}

function loadSpaceAutomations(
  spaceId: string,
  storeKey: string
): Promise<SpaceAutomations> {
  const cached = automationsBySpace.get(spaceId);
  if (
    cached &&
    cached.storeKey === storeKey &&
    Date.now() - cached.loadedAt < CACHE_TTL_MS
  ) {
    return cached.pending;
  }
  const storedAtRequest = new Map(
    storedAutomationsInSpace(useTriggerStore.getState().triggers, spaceId).map(
      (trigger) => [trigger.id, trigger] as const
    )
  );
  const pending = proxyFetchSpaceTriggers(spaceId).then(
    async ({ items }) => {
      // Sessions made by earlier versions are named "Automation: <name>".
      await renameGeneratedAutomationSessions(items, {
        projectStore: useProjectRuntimeStore.getState(),
        spaceStore: useSpaceStore.getState(),
      });
      return { spaceId, items, storedAtRequest };
    },
    (error) => {
      // Let a later Session open retry.
      if (automationsBySpace.get(spaceId)?.pending === pending) {
        automationsBySpace.delete(spaceId);
      }
      throw error;
    }
  );
  automationsBySpace.set(spaceId, { pending, storeKey, loadedAt: Date.now() });
  return pending;
}

/** Test hook: forget the per-Space lists. */
export function resetSessionAutomationCache(): void {
  automationsBySpace.clear();
}

/**
 * The Automation that owns this Session, if any. Until the Space's list
 * arrives, the Automations the app holds in its store answer. Once it
 * arrives, the list is the answer for the whole Space (an Automation renamed
 * or deleted on another device shows as such), except where the store
 * changed after the request started: an Automation created, edited or
 * deleted here since then is newer than the list.
 */
export function useSessionAutomation(
  projectId: string | null | undefined,
  spaceId: string | null | undefined
): Trigger | null {
  const storedTriggers = useTriggerStore((state) => state.triggers);
  const [spaceAutomations, setSpaceAutomations] =
    useState<SpaceAutomations | null>(null);
  const storedInSpace = useMemo(
    () => storedAutomationsInSpace(storedTriggers, spaceId),
    [spaceId, storedTriggers]
  );
  // Changes when an Automation of this Space is created, renamed or
  // deleted in this app, so the fetched list is refreshed.
  const storeKey = useMemo(
    () =>
      storedInSpace
        .map((trigger) => `${trigger.id}\u0000${trigger.name ?? ''}`)
        .sort()
        .join('\u0001'),
    [storedInSpace]
  );

  useEffect(() => {
    if (!projectId || !spaceId) {
      setSpaceAutomations(null);
      return;
    }
    let cancelled = false;
    loadSpaceAutomations(spaceId, storeKey)
      .then((loaded) => {
        if (!cancelled) setSpaceAutomations(loaded);
      })
      .catch((error) => {
        console.warn(
          '[useSessionAutomation] Failed to load Automations',
          error
        );
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, spaceId, storeKey]);

  return useMemo(() => {
    if (!projectId) return null;
    const ownsSession = (trigger: Trigger) => trigger.project_id === projectId;
    const loaded =
      spaceAutomations?.spaceId === spaceId ? spaceAutomations : null;
    if (!loaded) return storedInSpace.find(ownsSession) ?? null;

    // Ids the store created, changed or deleted after the request started.
    const changedHere = new Set<number>();
    for (const trigger of storedInSpace) {
      if (loaded.storedAtRequest.get(trigger.id) !== trigger) {
        changedHere.add(trigger.id);
      }
    }
    const storedIds = new Set(storedInSpace.map((trigger) => trigger.id));
    for (const id of loaded.storedAtRequest.keys()) {
      if (!storedIds.has(id)) changedHere.add(id);
    }

    const newerHere = storedInSpace.find(
      (trigger) => changedHere.has(trigger.id) && ownsSession(trigger)
    );
    if (newerHere) return newerHere;
    return (
      loaded.items.find(
        (trigger) => !changedHere.has(trigger.id) && ownsSession(trigger)
      ) ?? null
    );
  }, [projectId, spaceAutomations, spaceId, storedInSpace]);
}
