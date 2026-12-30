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

import type { AppHost } from '@/host';
import { getAccountEnvironmentKey } from '@/lib/authEnvironment';
import {
  getRecordedSpaceHome,
  loadSpaceHomeDevice,
  resolveSpaceHome,
  SPACE_HOME_METADATA_KEY,
  useSpaceHomeStore,
} from '@/lib/spaceHome';
import { isLegacySpace } from '@/lib/spaceLabel';
import {
  proxyFetchSpace,
  proxyFetchSpaceProjects,
  proxyRelocateSpace,
  proxyUpdateSpace,
} from '@/service/spaceApi';
import {
  bindWorkspaceToSpace,
  fetchSpacesUsedHere,
  fetchWorkspaceCurrent,
  unbindWorkspaceFromBrain,
} from '@/service/workspaceApi';
import { getAuthStore } from '@/store/authStore';
import { useSpaceStore, type Space } from '@/store/spaceStore';

/** A Task start waits this long for the newest home, then goes on. */
const HOME_REFRESH_TIMEOUT_MS = 3000;

const currentAccountKey = () => getAccountEnvironmentKey(getAuthStore());

/** Stores a server copy unless the account or the Space is gone by now. */
function storeSpace(space: Space, accountKey: string, addMissing = false) {
  const store = useSpaceStore.getState();
  if (currentAccountKey() !== accountKey) return;
  if (!store.spaces[space.id] && !addMissing) return;
  store.upsertSpaces([space]);
}

const pendingClaims = new Map<string, Promise<void>>();

/**
 * Records this computer as the home of a Space that has none. The first claim
 * wins: a home another computer recorded meanwhile is kept and shown.
 */
export function claimSpaceHome(spaceId: string): Promise<void> {
  const accountKey = currentAccountKey();
  const key = `${accountKey}::${spaceId}`;
  const pending = pendingClaims.get(key);
  if (pending) return pending;
  const claim = (async () => {
    const device = await loadSpaceHomeDevice();
    const known = useSpaceStore.getState().spaces[spaceId];
    if (!device || !known || isLegacySpace(known)) return;
    if (getRecordedSpaceHome(known)) return;
    let space = await proxyFetchSpace(spaceId);
    if (currentAccountKey() !== accountKey) return;
    if (!getRecordedSpaceHome(space)) {
      space = await proxyUpdateSpace(spaceId, {
        metadata: { [SPACE_HOME_METADATA_KEY]: device },
      });
    }
    storeSpace(space, accountKey);
  })()
    .catch((error) => {
      // The next start of the app, or the next Task, tries again.
      console.warn(`[spaceHome] Could not claim Space ${spaceId}:`, error);
    })
    .finally(() => pendingClaims.delete(key));
  pendingClaims.set(key, claim);
  return claim;
}

/**
 * Reads a Space's home again before a Task starts in it. This app may have
 * been open since before another computer claimed or took over the Space.
 */
export async function refreshSpaceHome(
  spaceId: string,
  { addMissing = false }: { addMissing?: boolean } = {}
): Promise<void> {
  if (!(await loadSpaceHomeDevice())) return;
  const known = useSpaceStore.getState().spaces[spaceId];
  if (known ? isLegacySpace(known) : !addMissing) return;
  const accountKey = currentAccountKey();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    proxyFetchSpace(spaceId).then(
      (space) => storeSpace(space, accountKey, addMissing && !known),
      (error) =>
        console.warn(`[spaceHome] Could not refresh Space ${spaceId}:`, error)
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, HOME_REFRESH_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * Finds a home for the Spaces from before homes were recorded. This computer
 * claims the ones its Brain holds a folder or Session files for. A Space with
 * Sessions but nothing here was used on another computer. Everything else
 * stays as it was until a Task starts in it.
 *
 * `isCurrent` turns false when the account this ran for is gone.
 */
export async function settleSpaceHomes(
  isCurrent: () => boolean
): Promise<void> {
  const { email, user_id: userId } = getAuthStore();
  if (!email || !(await loadSpaceHomeDevice()) || !isCurrent()) return;

  const { spaces, projectsBySpaceId } = useSpaceStore.getState();
  const unclaimed = Object.values(spaces)
    .filter(
      (space) =>
        space.status !== 'archived' &&
        !isLegacySpace(space) &&
        !getRecordedSpaceHome(space) &&
        // The path of another operating system can't have been used here.
        !(space.homeRootPath && resolveSpaceHome(space).place === 'elsewhere')
    )
    // Claiming updates the Space, so go oldest first to keep their order.
    .sort((a, b) => a.updatedAt - b.updatedAt);
  if (unclaimed.length === 0) return;

  const usedHere = await fetchSpacesUsedHere(
    email,
    unclaimed.map((space) => ({
      space_id: space.id,
      project_ids:
        space.sourceType === 'blank'
          ? Object.keys(projectsBySpaceId[space.id] ?? {})
          : [],
    })),
    userId
  );

  const usedElsewhere: string[] = [];
  for (const space of unclaimed) {
    if (!isCurrent()) return;
    let used = usedHere[space.id];
    // A chosen folder tells enough; Task start reports one that is missing.
    if (used === false && space.sourceType === 'blank') {
      try {
        const projectIds = (await proxyFetchSpaceProjects(space.id)).map(
          (project) => project.id
        );
        if (projectIds.length === 0) continue;
        const answer = await fetchSpacesUsedHere(
          email,
          [{ space_id: space.id, project_ids: projectIds }],
          userId
        );
        used = answer[space.id];
        if (used === false) usedElsewhere.push(space.id);
      } catch (error) {
        console.warn(`[spaceHome] Could not check Space ${space.id}:`, error);
        continue;
      }
    }
    if (used && isCurrent()) await claimSpaceHome(space.id);
  }
  if (!isCurrent()) return;

  useSpaceHomeStore.setState({
    usedElsewhere: Object.fromEntries(
      usedElsewhere.map((spaceId) => [spaceId, true as const])
    ),
  });
  const latest = useSpaceStore.getState();
  latest.upsertSpaces(
    usedElsewhere.flatMap((spaceId) => latest.spaces[spaceId] ?? [])
  );
}

export interface MoveSpaceHomeInput {
  spaceId: string;
  host: AppHost | null;
}

/**
 * Makes this computer the home of a Space from another computer. A blank Space
 * starts with a new folder here; a folder Space asks for the folder to use.
 * No files are copied. Resolves false when the folder picker was closed.
 */
export async function moveSpaceHomeHere({
  spaceId,
  host,
}: MoveSpaceHomeInput): Promise<boolean> {
  const device = await loadSpaceHomeDevice();
  const { email, user_id: userId } = getAuthStore();
  const accountKey = currentAccountKey();
  if (!device || !email) throw new Error('This computer is not available');

  const recordHome = () =>
    proxyUpdateSpace(spaceId, {
      metadata: { [SPACE_HOME_METADATA_KEY]: device },
    });
  const space = await proxyFetchSpace(spaceId);
  if (space.sourceType !== 'folder') {
    storeSpace(await recordHome(), accountKey);
    return true;
  }

  const selection = await host?.electronAPI?.selectFile?.({
    properties: ['openDirectory'],
  });
  const folderPath = selection?.files?.[0]?.filePath;
  if (!selection?.success || !folderPath) return false;

  // The Brain checks the folder. It keeps one folder per Space, so an older
  // one from when this Space was on this computer has to go first.
  const previous = await fetchWorkspaceCurrent(spaceId, email, userId);
  const previousRoot = previous.binding?.workspace_root;
  const bind = (path: string) =>
    bindWorkspaceToSpace({ space_id: spaceId, email, user_id: userId, path });
  const unbind = () => unbindWorkspaceFromBrain(spaceId, email, userId);
  let relocated = false;
  try {
    if (previousRoot && previousRoot !== folderPath) await unbind();
    await bind(folderPath);
    await proxyRelocateSpace(spaceId, { root_path: folderPath, force: true });
    relocated = true;
    storeSpace(await recordHome(), accountKey);
    return true;
  } catch (error) {
    // Leave the Space as it was, so its own computer can still run it.
    const undo = [
      relocated && space.rootPath
        ? proxyRelocateSpace(spaceId, {
            root_path: space.rootPath,
            force: true,
          })
        : null,
      unbind().then(() => (previousRoot ? bind(previousRoot) : undefined)),
    ];
    for (const result of await Promise.allSettled(undo)) {
      if (result.status === 'rejected') {
        console.warn(
          `[spaceHome] Could not undo moving Space ${spaceId}:`,
          result.reason
        );
      }
    }
    throw error;
  }
}
