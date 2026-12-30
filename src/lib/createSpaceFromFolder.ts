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
import { loadSpaceHomeDevice, SPACE_HOME_METADATA_KEY } from '@/lib/spaceHome';
import { createSyncedProjectInSpace } from '@/lib/spaceProject';
import {
  bindWorkspaceToSpace,
  fetchWorkspaceCapabilities,
  unbindWorkspaceFromBrain,
} from '@/service/workspaceApi';
import type { ProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { isDisposableBlankSpace, useSpaceStore } from '@/store/spaceStore';
import i18next, { type TFunction } from 'i18next';

// Folders the local Brain always refuses as a Space root.
const PROTECTED_FOLDER_REASONS = new Set([
  'filesystem_root_forbidden',
  'home_root_forbidden',
  'system_path_forbidden',
  'other_user_home_forbidden',
  'sensitive_path_forbidden',
]);

function folderSpaceErrorDetails(error: unknown) {
  const err = error as
    | {
        status?: number;
        response?: { data?: { detail?: unknown } };
        message?: string;
      }
    | null
    | undefined;
  const detail = err?.response?.data?.detail;
  const details =
    typeof detail === 'object' && detail !== null
      ? (detail as { code?: unknown; reason?: unknown })
      : {};
  return {
    code: details.code,
    reason: details.reason,
    status: err?.status,
    message: typeof detail === 'string' ? detail : err?.message,
  };
}

export function getFolderSpaceErrorMessage(
  error: unknown,
  t: TFunction,
  fallbackKey = 'layout.workspace-folder-space-create-failed'
) {
  const { code, reason, status, message } = folderSpaceErrorDetails(error);
  if (code === 'workspace_binding_disabled' || status === 412) {
    return t('layout.workspace-folder-binding-local-only');
  }
  if (
    code === 'folder_already_bound_to_other_space' ||
    message === 'Folder is already bound to another Space'
  ) {
    return t('layout.workspace-folder-already-bound');
  }
  if (
    code === 'invalid_workspace_path' &&
    reason === 'app_data_path_forbidden'
  ) {
    return t('layout.workspace-folder-app-data');
  }
  if (
    code === 'invalid_workspace_path' &&
    typeof reason === 'string' &&
    PROTECTED_FOLDER_REASONS.has(reason)
  ) {
    return t('layout.workspace-folder-protected');
  }
  if (code === 'invalid_workspace_path' || status === 403) {
    return t('layout.workspace-folder-unavailable');
  }
  return t(fallbackKey);
}

export interface CreateSpaceFromFolderInput {
  host: AppHost | null;
  email: string | null | undefined;
  userId: string | number | null | undefined;
  activeSpaceId: string | null;
  projectStore: ProjectRuntimeStore;
  createdFrom: string;
  projectMetadata?: Record<string, unknown>;
  onUnavailable?: () => void;
}

/** Opens the folder picker and creates or converts a folder-backed Space. */
export async function createSpaceFromFolderPicker({
  host,
  email,
  userId,
  activeSpaceId,
  projectStore,
  createdFrom,
  projectMetadata,
  onUnavailable,
}: CreateSpaceFromFolderInput): Promise<string | null> {
  const selectFile = host?.electronAPI?.selectFile;
  if (!selectFile || !email) {
    onUnavailable?.();
    return null;
  }

  const previousSpaceId = activeSpaceId;
  const spaceStore = useSpaceStore.getState();

  const capabilities = await fetchWorkspaceCapabilities();
  if (!capabilities.binding_enabled) {
    throw new Error(
      i18next.t('layout.workspace-folder-binding-unavailable', {
        defaultValue: 'Space folder binding is not available',
      })
    );
  }

  const result = await selectFile({
    properties: ['openDirectory'],
  });
  const folderPath = result?.files?.[0]?.filePath;
  if (!result?.success || !folderPath) {
    return null;
  }

  const folderName =
    folderPath.split(/[\\/]/).filter(Boolean).at(-1) ||
    i18next.t('layout.folder-space', { defaultValue: 'Folder Space' });
  const previousSpace = previousSpaceId
    ? spaceStore.spaces[previousSpaceId]
    : null;
  let reusedSpaceId: string | undefined;
  if (
    previousSpace &&
    isDisposableBlankSpace(previousSpace, spaceStore.projectsBySpaceId)
  ) {
    try {
      await bindWorkspaceToSpace({
        space_id: previousSpace.id,
        email,
        user_id: userId,
        path: folderPath,
      });
      reusedSpaceId = previousSpace.id;
    } catch (error) {
      if (folderSpaceErrorDetails(error).code !== 'workspace_already_bound') {
        throw error;
      }
      // A blank Space can already have a Brain-owned scratch folder.
    }
  }

  let spaceId: string;
  if (reusedSpaceId) {
    spaceId = reusedSpaceId;
  } else {
    spaceId = await spaceStore.createSpaceOnServer({
      name: folderName,
      sourceType: 'folder',
      rootPath: folderPath,
      setActive: false,
      metadata: { bindingSource: 'space_local_brain' },
    });
    try {
      await bindWorkspaceToSpace({
        space_id: spaceId,
        email,
        user_id: userId,
        path: folderPath,
      });
    } catch (bindError) {
      await spaceStore.deleteSpaceOnServer(spaceId).catch((error) => {
        console.warn(
          '[createSpaceFromFolderPicker] Failed to roll back folder Space:',
          error
        );
      });
      throw bindError;
    }
  }

  if (reusedSpaceId && previousSpace) {
    try {
      const homeDevice = await loadSpaceHomeDevice();
      await spaceStore.updateSpaceOnServer(spaceId, {
        name: folderName,
        sourceType: 'folder',
        rootPath: folderPath,
        metadata: {
          ...previousSpace.metadata,
          createdFrom,
          autoCreatedPlaceholder: false,
          bindingSource: 'space_local_brain',
          ...(homeDevice ? { [SPACE_HOME_METADATA_KEY]: homeDevice } : {}),
        },
      });
    } catch (updateError) {
      await unbindWorkspaceFromBrain(spaceId, email, userId).catch(
        (unbindError) => {
          console.warn(
            '[createSpaceFromFolderPicker] Failed to unbind Brain workspace after Space update failure:',
            unbindError
          );
        }
      );
      throw updateError;
    }
  }

  let syncedProject: Awaited<ReturnType<typeof createSyncedProjectInSpace>>;
  try {
    syncedProject = await createSyncedProjectInSpace({
      projectStore,
      spaceId,
      workdirMode: 'direct-write',
      metadata: {
        createdFrom,
        ...projectMetadata,
      },
    });
  } catch (projectError) {
    // Bind succeeded but project creation failed — undo both so we don't
    // leak a Space that's bound but has no Project. Brain unbind first so
    // the next folder pick doesn't see "already bound".
    await unbindWorkspaceFromBrain(spaceId, email, userId).catch(
      (unbindError) => {
        console.warn(
          '[createSpaceFromFolderPicker] Failed to unbind Brain workspace after project-create failure:',
          unbindError
        );
      }
    );
    if (!reusedSpaceId) {
      await spaceStore.deleteSpaceOnServer(spaceId).catch((rollbackError) => {
        console.warn(
          '[createSpaceFromFolderPicker] Failed to roll back folder Space after project-create failure:',
          rollbackError
        );
      });
    } else if (previousSpace) {
      await spaceStore
        .updateSpaceOnServer(spaceId, {
          name: previousSpace.name,
          description: previousSpace.description,
          sourceType: previousSpace.sourceType,
          rootPath: previousSpace.rootPath,
          rootFingerprint: previousSpace.rootFingerprint,
          status: previousSpace.status,
          metadata: previousSpace.metadata,
        })
        .catch((rollbackError) => {
          console.warn(
            '[createSpaceFromFolderPicker] Failed to restore blank Space after project-create failure:',
            rollbackError
          );
        });
    }
    throw projectError;
  }

  spaceStore.setActiveSpace(syncedProject.spaceId);
  if (
    previousSpaceId &&
    previousSpaceId !== syncedProject.spaceId &&
    isDisposableBlankSpace(
      spaceStore.spaces[previousSpaceId],
      spaceStore.projectsBySpaceId
    )
  ) {
    await spaceStore
      .deleteSpaceOnServer(previousSpaceId)
      .catch((cleanupError) => {
        console.warn(
          '[createSpaceFromFolderPicker] Failed to clean up previous blank Space:',
          cleanupError
        );
      });
  }

  return syncedProject.spaceId;
}
