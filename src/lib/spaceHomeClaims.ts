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
  brainIdOfConnection,
  refreshBrainIdentity,
} from '@/lib/connections/identity';
import { requireBrainConnection } from '@/lib/connections/registry';
import type { DesktopDevice } from '@/lib/desktopIdentity';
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
  createScratchWorkspaceForSpace,
  fetchSpacesUsedHere,
  fetchWorkspaceCapabilities,
  fetchWorkspaceCurrent,
  unbindWorkspaceFromBrain,
} from '@/service/workspaceApi';
import { getAuthStore } from '@/store/authStore';
import { LOCAL_CONNECTION_ID } from '@/store/connectionStore';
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

interface PlaceSpaceInput {
  spaceId: string;
  /** What the Space records as its home. */
  home: DesktopDevice;
  /** The Brain at that home. */
  connectionId: string;
  /** Finds the folder there for a folder Space; null when there is none. */
  chooseFolder: () => Promise<string | null>;
}

/**
 * Makes another place the home of a Space. A blank Space starts with a new
 * folder there; a folder Space uses the chosen one, which the Brain there
 * checks. No files are copied. Resolves false when no folder was chosen.
 */
async function placeSpace({
  spaceId,
  home,
  connectionId,
  chooseFolder,
}: PlaceSpaceInput): Promise<boolean> {
  const { email, user_id: userId } = getAuthStore();
  const accountKey = currentAccountKey();
  if (!email) throw new Error('No account is signed in');

  const recordHome = () =>
    proxyUpdateSpace(spaceId, {
      metadata: { [SPACE_HOME_METADATA_KEY]: home },
    });
  const space = await proxyFetchSpace(spaceId);
  if (space.sourceType !== 'folder') {
    if (connectionId !== LOCAL_CONNECTION_ID) {
      // That Eigent makes the folder now, so Files can show it right away.
      await createScratchWorkspaceForSpace(
        { space_id: spaceId, email, user_id: userId },
        { connectionId }
      );
    }
    storeSpace(await recordHome(), accountKey);
    return true;
  }

  const folderPath = await chooseFolder();
  if (!folderPath) return false;

  // The Space still names its old home, so each request says which Brain.
  const there = { connectionId };
  // The Brain checks the folder. It keeps one folder per Space, so an older
  // one from when this Space was there before has to go first.
  const previous = await fetchWorkspaceCurrent(spaceId, email, userId, there);
  const previousRoot = previous.binding?.workspace_root;
  const bind = (path: string) =>
    bindWorkspaceToSpace(
      { space_id: spaceId, email, user_id: userId, path },
      there
    );
  const unbind = () => unbindWorkspaceFromBrain(spaceId, email, userId, there);
  let relocated = false;
  try {
    if (previousRoot && previousRoot !== folderPath) await unbind();
    const bound = await bind(folderPath);
    // A path typed for another computer may start with `~`; its Brain answers
    // with the full one.
    const root =
      (connectionId !== LOCAL_CONNECTION_ID && bound.binding?.workspace_root) ||
      folderPath;
    await proxyRelocateSpace(spaceId, { root_path: root, force: true });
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

export interface MoveSpaceHomeInput {
  spaceId: string;
  host: AppHost | null;
}

/** Makes this computer the home of a Space that runs somewhere else. */
export async function moveSpaceHomeHere({
  spaceId,
  host,
}: MoveSpaceHomeInput): Promise<boolean> {
  const device = await loadSpaceHomeDevice();
  if (!device) throw new Error('This computer is not available');
  return placeSpace({
    spaceId,
    home: device,
    connectionId: LOCAL_CONNECTION_ID,
    chooseFolder: async () => {
      const selection = await host?.electronAPI?.selectFile?.({
        properties: ['openDirectory'],
      });
      return (selection?.success && selection.files?.[0]?.filePath) || null;
    },
  });
}

/** The Brain of a connection can't be a home: it is off, or too old. */
export class ConnectedBrainUnavailableError extends Error {
  constructor(readonly reason: 'offline' | 'no-identity') {
    super(`The connected Brain can't be used: ${reason}`);
    this.name = 'ConnectedBrainUnavailableError';
  }
}

export interface MoveSpaceToConnectionInput {
  spaceId: string;
  connectionId: string;
  /** For a folder Space: the folder, as a path on that computer. */
  folderPath?: string;
}

/** Makes the Eigent behind a connection the home of a Space. */
export async function moveSpaceToConnection({
  spaceId,
  connectionId,
  folderPath,
}: MoveSpaceToConnectionInput): Promise<boolean> {
  // Ask who answers right now; the remembered id may be of another Brain.
  if (!(await refreshBrainIdentity(connectionId))) {
    throw new ConnectedBrainUnavailableError('offline');
  }
  const connection = requireBrainConnection(connectionId);
  const brainId = brainIdOfConnection(connectionId);
  if (!brainId) throw new ConnectedBrainUnavailableError('no-identity');
  // Its health answer is open to everyone. This one needs the access token.
  await fetchWorkspaceCapabilities({ connectionId });
  return placeSpace({
    spaceId,
    // `name` is what apps without this connection show.
    home: {
      id: brainId,
      name: connection.name || new URL(connection.endpoint).hostname,
      platform: '',
    },
    connectionId,
    chooseFolder: async () => folderPath?.trim() || null,
  });
}
