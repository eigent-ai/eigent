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

import { fetchDelete, fetchGet, fetchPost } from '@/api/http';

export interface WorkspaceCapabilities {
  binding_enabled?: boolean;
  binding_owner?: 'space';
  binding_persistence?: 'brain_local' | 'none';
  deployment?: string;
  filesystem?: string;
  label?: string;
  mode?: string;
  workspace_root?: string;
  [key: string]: unknown;
}

export interface WorkspaceBinding {
  space_id: string;
  workspace_root: string;
  source: string;
  created_at: string;
  updated_at: string;
  root_fingerprint?: Record<string, unknown> | null;
  version: number;
}

export interface WorkspaceCurrent {
  space_id: string;
  email: string;
  user_id?: string | number | null;
  bound: boolean;
  workspace_root?: string | null;
  binding?: WorkspaceBinding | null;
  version_history?:
    | {
        enabled: true;
        repository_id: string;
        initialized: boolean;
        ownership: 'eigent_owned' | 'adopted';
        state: string;
      }
    | { enabled: false; reason: 'nested_repository_requires_binding' };
}

export interface WorkspaceBindPayload {
  space_id: string;
  email: string;
  user_id?: string | number | null;
  path: string;
}

export interface WorkspaceScratchPayload {
  space_id: string;
  email: string;
  user_id?: string | number | null;
}

export interface WorkspaceReconcileResult {
  email: string;
  user_id?: string | number | null;
  active_space_ids: string[];
  removed_space_ids: string[];
  removed_count: number;
}

export interface WorkspaceProjectRefreshResult {
  space_id: string;
  project_id: string;
  base_snapshot_id: string;
}

export interface WorkspaceProjectRefreshPayload {
  email: string;
  userId?: string | number | null;
  force?: boolean;
  serverRefreshConfirmed: true;
}

/**
 * The Brain to ask when it is not the one the Space runs on now, for example
 * while the Space moves there.
 */
export interface WorkspaceRequestOptions {
  signal?: AbortSignal;
  connectionId?: string;
}

export const fetchWorkspaceCapabilities = async (
  options?: WorkspaceRequestOptions
): Promise<WorkspaceCapabilities> =>
  options
    ? fetchGet('/workspace/capabilities', undefined, undefined, options)
    : fetchGet('/workspace/capabilities');

export const fetchWorkspaceCurrent = async (
  spaceId: string,
  email: string,
  userId?: string | number | null,
  options: WorkspaceRequestOptions = {}
): Promise<WorkspaceCurrent> => {
  const params = {
    space_id: spaceId,
    email,
    ...(userId === undefined || userId === null ? {} : { user_id: userId }),
  };
  return options.signal || options.connectionId
    ? fetchGet('/workspace/current', params, undefined, options)
    : fetchGet('/workspace/current', params);
};

export const bindWorkspaceToSpace = async (
  payload: WorkspaceBindPayload,
  options?: WorkspaceRequestOptions
): Promise<WorkspaceCurrent> =>
  options
    ? fetchPost('/workspace/bind', payload, undefined, options)
    : fetchPost('/workspace/bind', payload);

export const createScratchWorkspaceForSpace = async (
  payload: WorkspaceScratchPayload,
  options?: WorkspaceRequestOptions
): Promise<WorkspaceCurrent> =>
  options
    ? fetchPost('/workspace/scratch', payload, undefined, options)
    : fetchPost('/workspace/scratch', payload);

export const unbindWorkspaceFromBrain = async (
  spaceId: string,
  email: string,
  userId?: string | number | null,
  options?: Parameters<typeof fetchDelete>[3]
): Promise<WorkspaceCurrent> => {
  const url = `/workspace/${encodeURIComponent(spaceId)}?email=${encodeURIComponent(email)}${
    userId === undefined || userId === null
      ? ''
      : `&user_id=${encodeURIComponent(String(userId))}`
  }`;
  return options
    ? fetchDelete(url, undefined, undefined, options)
    : fetchDelete(url);
};

export const reconcileWorkspaceBindings = async (
  email: string,
  activeSpaceIds: string[],
  userId?: string | number | null
): Promise<WorkspaceReconcileResult> =>
  fetchPost('/workspace/reconcile', {
    email,
    ...(userId === undefined || userId === null ? {} : { user_id: userId }),
    active_space_ids: activeSpaceIds,
  });

export interface LocalSpaceQuery {
  space_id: string;
  project_ids: string[];
}

/** The Brain accepts this many Spaces in one question. */
const LOCAL_SPACES_BATCH = 200;
const LOCAL_SPACE_PROJECTS_MAX = 500;

/**
 * Which Spaces have a folder or Session files on this computer. A Space the
 * Brain could not check is left out of the answer.
 */
export const fetchSpacesUsedHere = async (
  email: string,
  spaces: LocalSpaceQuery[],
  userId?: string | number | null
): Promise<Record<string, boolean>> => {
  const usedHere: Record<string, boolean> = {};
  for (let start = 0; start < spaces.length; start += LOCAL_SPACES_BATCH) {
    const answer: {
      spaces?: { space_id: string; used_here: boolean }[];
    } | null = await fetchPost('/workspace/local-spaces', {
      email,
      ...(userId === undefined || userId === null ? {} : { user_id: userId }),
      spaces: spaces
        .slice(start, start + LOCAL_SPACES_BATCH)
        .map(({ space_id, project_ids }) => ({
          space_id,
          project_ids: project_ids.slice(0, LOCAL_SPACE_PROJECTS_MAX),
        })),
    });
    for (const space of answer?.spaces ?? []) {
      usedHere[space.space_id] = space.used_here;
    }
  }
  return usedHere;
};

export const refreshWorkspaceProject = async (
  spaceId: string,
  projectId: string,
  payload: WorkspaceProjectRefreshPayload
): Promise<WorkspaceProjectRefreshResult> =>
  fetchPost(
    `/workspace/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/refresh`,
    {
      email: payload.email,
      ...(payload.userId === undefined || payload.userId === null
        ? {}
        : { user_id: payload.userId }),
      force: payload.force ?? false,
      server_refresh_confirmed: payload.serverRefreshConfirmed,
    }
  );

function projectWorkdirUrl(
  spaceId: string,
  projectId: string,
  email: string,
  userId?: string | number | null
) {
  return `/workspace/${encodeURIComponent(spaceId)}/projects/${encodeURIComponent(projectId)}/workdir?email=${encodeURIComponent(email)}${
    userId === undefined || userId === null
      ? ''
      : `&user_id=${encodeURIComponent(String(userId))}`
  }`;
}

export const fetchWorkspaceProjectWorkdir = async (
  spaceId: string,
  projectId: string,
  email: string,
  userId?: string | number | null
): Promise<{ exists: boolean }> =>
  fetchGet(projectWorkdirUrl(spaceId, projectId, email, userId));

export const deleteWorkspaceProjectWorkdir = async (
  spaceId: string,
  projectId: string,
  email: string,
  userId?: string | number | null
): Promise<{ deleted: boolean }> =>
  fetchDelete(projectWorkdirUrl(spaceId, projectId, email, userId));
