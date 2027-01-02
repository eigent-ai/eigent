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
 * Which connection a request goes to.
 *
 * One record says where a Space runs: its home, which the server keeps and
 * every device reads (`@/lib/spaceHome`). When that home is a Brain this
 * device has a connection to, requests about the Space, its Sessions and its
 * Tasks go there. Everything else goes to the Brain inside the app: Settings,
 * connectors, Skills, the browser, Remote Control.
 *
 * What is on screen plays no part, so a Task on another Brain keeps its
 * stream, and its approvals reach it, while a different Space is open.
 */

import { resolveSpaceHome } from '@/lib/spaceHome';
import { LOCAL_CONNECTION_ID } from '@/store/connectionStore';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { useSpaceStore } from '@/store/spaceStore';
import { pendingBrainIdentities } from './identity';
import { listBrainConnections } from './registry';
import { requestOwner, type RequestOwner } from './requestOwners';

/** The connections the user set up, while they are being read. */
let connectionsLoading: Promise<unknown> | null = null;

/** Hold requests about a Space until this device knows its connections. */
export function waitForConnections(loading: Promise<unknown>): void {
  const current = loading
    .catch(() => undefined)
    .then(() => {
      if (connectionsLoading === current) connectionsLoading = null;
    });
  connectionsLoading = current;
}

/**
 * The connection of a Space: the one to the Brain that is its home, else
 * `local`. Answers at once unless the connections are still being set up.
 */
export function connectionForSpace(
  spaceId: string | null | undefined
): string | Promise<string> {
  if (!spaceId) return LOCAL_CONNECTION_ID;
  if (connectionsLoading) {
    return connectionsLoading.then(() => connectionForSpace(spaceId));
  }
  if (listBrainConnections().length === 0) return LOCAL_CONNECTION_ID;
  const space = useSpaceStore.getState().spaces[spaceId];
  if (!space) return LOCAL_CONNECTION_ID;
  const home = resolveSpaceHome(space);
  if (home.place === 'connected') return home.connectionId;
  const pending =
    home.place === 'elsewhere' && home.needsConnection
      ? pendingBrainIdentities()
      : null;
  return pending
    ? pending.then(() => connectionForSpace(spaceId))
    : LOCAL_CONNECTION_ID;
}

function spaceOfProject(projectId: string): string | null {
  return (
    useSpaceStore.getState().getProjectMeta(projectId)?.spaceId ??
    useProjectRuntimeStore.getState().getProjectById(projectId)?.spaceId ??
    null
  );
}

/** The connection of a Session: the one of its Space. */
export function connectionForProject(
  projectId: string | null | undefined
): string | Promise<string> {
  return connectionForSpace(projectId ? spaceOfProject(projectId) : null);
}

function spaceOfOwner(owner: RequestOwner | null): string | null {
  if (!owner) return null;
  return (
    owner.spaceId ?? (owner.projectId ? spaceOfProject(owner.projectId) : null)
  );
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The Space named by the query or the body of a request. */
function spaceOfFields(read: (name: string) => string | null): string | null {
  const spaceId = read('space_id');
  if (spaceId) return spaceId;
  const projectId = read('project_id');
  return projectId ? spaceOfProject(projectId) : null;
}

function spaceOfMemoryScope(
  scopeType: string | null,
  scopeId: string | null
): string | null {
  if (!scopeId) return null;
  if (scopeType === 'space') return scopeId;
  return scopeType === 'project' ? spaceOfProject(scopeId) : null;
}

/** The Space a request is about, or null when it is about none. */
export function spaceOfRequest(path: string, data?: unknown): string | null {
  // An address of its own (a sign-in server, a cloud Task) names no Space.
  if (!path.startsWith('/')) return null;
  const [pathname, search = ''] = path.split('?', 2);
  const [area, id = '', ...rest] = pathname
    .split('/')
    .filter(Boolean)
    .map(decodeSegment);
  const query = new URLSearchParams(search);
  const body =
    data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const field = (name: string) => query.get(name) || text(body[name]);
  const { spaces } = useSpaceStore.getState();

  switch (area) {
    case 'spaces':
      return id || null;
    case 'workspace':
      // `/workspace/<space>/…`, or a verb with the Space in its fields.
      return spaces[id] ? id : spaceOfFields(field);
    case 'projects':
      return spaceOfProject(id);
    case 'chat':
    case 'task':
      return (
        spaceOfProject(id) ??
        spaceOfOwner(requestOwner(id)) ??
        spaceOfFields(field)
      );
    case 'runs':
      return spaceOfOwner(requestOwner(id)) ?? spaceOfFields(field);
    case 'executions':
      return spaceOfOwner(requestOwner(id));
    case 'files':
      return spaceOfFields(field);
    case 'workspace-bundles':
      return (
        spaceOfOwner(rest[0] ? requestOwner(rest[0]) : null) ??
        spaceOfFields(field)
      );
    case 'memory':
      if (id === 'scopes' && rest[1]) {
        return spaceOfMemoryScope(rest[0], rest[1]);
      }
      return (
        spaceOfOwner(rest[0] ? requestOwner(rest[0]) : null) ??
        spaceOfMemoryScope(field('scope_type'), field('scope_id'))
      );
    default:
      return null;
  }
}

/** The connection for a request that names none (`setBrainRequestRouter`). */
export function connectionForRequest(
  path: string,
  data?: unknown
): string | Promise<string> {
  // Nothing else is set up: every request goes where it always went.
  if (!connectionsLoading && listBrainConnections().length === 0) {
    return LOCAL_CONNECTION_ID;
  }
  return connectionForSpace(spaceOfRequest(path, data));
}
