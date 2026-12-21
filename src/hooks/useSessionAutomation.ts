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
 * A fetched Automation list per Space, so opening Sessions does not fetch it
 * every time. An entry is fetched again when the Automations this app knows
 * of for the Space change (created, edited or deleted here), and after
 * CACHE_TTL_MS so a change made on another device shows on a later open.
 */
type CachedAutomations = {
  pending: Promise<Trigger[]>;
  storeKey: string;
  loadedAt: number;
};

const CACHE_TTL_MS = 60 * 1000;
const automationsBySpace = new Map<string, CachedAutomations>();

function loadSpaceAutomations(
  spaceId: string,
  storeKey: string
): Promise<Trigger[]> {
  const cached = automationsBySpace.get(spaceId);
  if (
    cached &&
    cached.storeKey === storeKey &&
    Date.now() - cached.loadedAt < CACHE_TTL_MS
  ) {
    return cached.pending;
  }
  const pending = proxyFetchSpaceTriggers(spaceId).then(
    async ({ items }) => {
      // Sessions made by earlier versions are named "Automation: <name>".
      await renameGeneratedAutomationSessions(items, {
        projectStore: useProjectRuntimeStore.getState(),
        spaceStore: useSpaceStore.getState(),
      });
      return items;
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
 * The Automation that owns this Session, if any. The Space's list is fetched
 * (and cached), and the Automations the app holds in its store for the Space
 * are laid over it: the store has the freshest copy of each one it holds, but
 * may hold only some of them (one just created from a Session's dialog).
 */
export function useSessionAutomation(
  projectId: string | null | undefined,
  spaceId: string | null | undefined
): Trigger | null {
  const storedTriggers = useTriggerStore((state) => state.triggers);
  const [spaceAutomations, setSpaceAutomations] = useState<Trigger[]>([]);
  const storedInSpace = useMemo(
    () => storedTriggers.filter((trigger) => trigger.space_id === spaceId),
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
      setSpaceAutomations([]);
      return;
    }
    let cancelled = false;
    loadSpaceAutomations(spaceId, storeKey)
      .then((items) => {
        if (!cancelled) setSpaceAutomations(items);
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
    const stored = storedInSpace.find(
      (trigger) => trigger.project_id === projectId
    );
    if (stored) return stored;
    const fetched = spaceAutomations.find(
      (trigger) => trigger.project_id === projectId
    );
    // The store's newer copy of this Automation belongs to another Session.
    if (!fetched || storedInSpace.some((item) => item.id === fetched.id)) {
      return null;
    }
    return fetched;
  }, [projectId, spaceAutomations, storedInSpace]);
}
