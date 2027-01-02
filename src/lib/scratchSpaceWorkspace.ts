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

import { isSpaceElsewhere } from '@/lib/spaceHome';
import {
  createScratchWorkspaceForSpace,
  fetchWorkspaceCurrent,
} from '@/service/workspaceApi';
import { type Space, useSpaceStore } from '@/store/spaceStore';

interface EnsureScratchSpaceWorkspaceBindingInput {
  email: string | null | undefined;
  userId: string | number | null | undefined;
  space: Space | null | undefined;
}

const pendingBindings = new Map<string, Promise<string | null>>();

function bindingKey(
  email: string,
  userId: string | number | null | undefined,
  spaceId: string
) {
  return `${email}|${userId ?? ''}|${spaceId}`;
}

function rememberLocalWorkspaceRoot(spaceId: string, rootPath: string) {
  useSpaceStore.getState().updateSpace(spaceId, {
    rootPath,
    metadata: {
      localWorkspaceRoot: rootPath,
      localWorkspaceSource: 'scratch_space',
    },
  });
}

/**
 * Re-check a scratch root that this device kept while a Cloud copy omitted it.
 *
 * The backend binding is authoritative: a binding that moved replaces the kept
 * root, and a missing binding or folder clears it so the regular binding flow
 * creates the folder again. A failed check proves nothing, so the root stays.
 */
export async function verifyScratchSpaceWorkspaceRoot({
  email,
  userId,
  space,
}: EnsureScratchSpaceWorkspaceBindingInput): Promise<string | null> {
  const keptRoot = space?.rootPath;
  if (!space || space.sourceType !== 'blank' || !keptRoot || !email) {
    return keptRoot ?? null;
  }

  let current: Awaited<ReturnType<typeof fetchWorkspaceCurrent>>;
  try {
    current = await fetchWorkspaceCurrent(space.id, email, userId);
  } catch (error) {
    console.warn(
      `[scratchSpaceWorkspace] Could not verify scratch Space ${space.id}:`,
      error
    );
    return keptRoot;
  }
  if (!current) return keptRoot;

  // Another binding flow may have replaced the root while this check ran.
  const latest = useSpaceStore.getState().spaces[space.id];
  if (!latest || latest.rootPath !== keptRoot) return latest?.rootPath ?? null;

  if (current.bound && current.workspace_root) {
    if (current.workspace_root !== keptRoot) {
      rememberLocalWorkspaceRoot(space.id, current.workspace_root);
    }
    return current.workspace_root;
  }
  useSpaceStore.getState().updateSpace(space.id, { rootPath: null });
  return null;
}

export async function ensureScratchSpaceWorkspaceBinding({
  email,
  userId,
  space,
}: EnsureScratchSpaceWorkspaceBindingInput): Promise<string | null> {
  if (!space || space.sourceType !== 'blank') return space?.rootPath ?? null;
  if (space.rootPath) return space.rootPath;
  // Its files are on another computer; an empty folder here would hide that.
  if (isSpaceElsewhere(space)) return null;
  if (!email) return null;

  const key = bindingKey(email, userId, space.id);
  const existing = pendingBindings.get(key);
  if (existing) return existing;

  const bindingPromise = (async () => {
    try {
      const current = await fetchWorkspaceCurrent(
        space.id,
        email,
        userId
      ).catch(() => null);
      if (current?.bound && current.workspace_root) {
        rememberLocalWorkspaceRoot(space.id, current.workspace_root);
        return current.workspace_root;
      }

      const bound = await createScratchWorkspaceForSpace({
        space_id: space.id,
        email,
        user_id: userId,
      });
      const workspaceRoot = bound.workspace_root;
      if (!workspaceRoot) return null;
      rememberLocalWorkspaceRoot(space.id, workspaceRoot);
      return workspaceRoot;
    } catch (error) {
      console.warn(
        `[scratchSpaceWorkspace] Failed to bind scratch Space ${space.id}:`,
        error
      );
      return null;
    }
  })();

  pendingBindings.set(key, bindingPromise);
  try {
    return await bindingPromise;
  } finally {
    pendingBindings.delete(key);
  }
}

/**
 * The folder of a Space on the Brain that a connection leads to, as a path
 * there. That Brain makes one for a blank Space and keeps it, like the Brain
 * inside this app does for a blank Space here.
 */
export async function connectedSpaceRoot({
  email,
  userId,
  space,
  connectionId,
}: EnsureScratchSpaceWorkspaceBindingInput & {
  connectionId: string;
}): Promise<string | null> {
  if (!space) return null;
  if (space.sourceType !== 'blank') return space.homeRootPath ?? null;
  if (!email) return null;
  try {
    const { workspace_root: root } = await createScratchWorkspaceForSpace(
      { space_id: space.id, email, user_id: userId },
      { connectionId }
    );
    return root ?? null;
  } catch (error) {
    // Starting the Task says what is wrong there.
    console.warn(
      `[scratchSpaceWorkspace] No folder for Space ${space.id} on ${connectionId}:`,
      error
    );
    return null;
  }
}
