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

import { proxyFetchPut } from '@/api/http';
import type { ProjectRuntimeStore } from '@/store/projectRuntimeStore';
import type { useSpaceStore } from '@/store/spaceStore';
import type { Trigger } from '@/types';

/**
 * The names earlier versions gave an Automation's Session, one per app
 * language (the retired `triggers.automation-project-name` translation).
 * They are stored data now, not copy, so they stay fixed here.
 */
const GENERATED_NAME_TEMPLATES = [
  'Automation: {{name}}',
  'الأتمتة: {{name}}',
  'Automatisierung: {{name}}',
  'Automatización: {{name}}',
  'Automatisation : {{name}}',
  'Automatizzazione: {{name}}',
  'オートメーション：{{name}}',
  '자동화: {{name}}',
  'Автоматизация: {{name}}',
  '自动化：{{name}}',
  '自動化：{{name}}',
] as const;

/**
 * Whether a Session still has the name an earlier version generated for this
 * Automation. A name the person edited never matches.
 */
export function isGeneratedAutomationSessionName(
  sessionName: string | null | undefined,
  automationName: string | null | undefined
): boolean {
  const name = sessionName?.trim();
  const automation = automationName?.trim();
  if (!name || !automation) return false;
  // A replacer function inserts the name as written: a string replacement
  // would read "$$" or "$&" in it as patterns, which the translation did not.
  return GENERATED_NAME_TEMPLATES.some(
    (template) => template.replace('{{name}}', () => automation) === name
  );
}

type SessionNameStores = {
  projectStore: Pick<ProjectRuntimeStore, 'getProjectById' | 'updateProject'>;
  spaceStore: Pick<
    ReturnType<typeof useSpaceStore.getState>,
    'getProjectMeta' | 'updateProjectMeta'
  >;
};

export type AutomationSessionRenameRequest = {
  projectId: string;
  /** The generated name this device holds for the Session. */
  expectedName: string;
  /** The Automation's name, which the Session takes. */
  newName: string;
  triggerId: number;
};

export type AutomationSessionRenameResult =
  /** The server saved the new name. */
  | { status: 'renamed'; name: string }
  /** The Session's saved name or its Automation changed; nothing was saved. */
  | { status: 'conflict'; name: string | null }
  /** The server cannot rename only if unchanged; nothing was saved. */
  | { status: 'unsupported' };

export type RenameAutomationSessionIfUnchanged = (
  request: AutomationSessionRenameRequest
) => Promise<AutomationSessionRenameResult>;

/**
 * Ask the server to rename the Session only while every saved copy of its
 * name is still `expectedName` and the Automation still owns it as
 * `newName`. The server checks and writes in one transaction, so a newer
 * name saved from another device is never replaced. A server without this
 * endpoint answers 404 or 405 and saves nothing.
 */
export const renameAutomationSessionIfUnchanged: RenameAutomationSessionIfUnchanged =
  async ({ projectId, expectedName, newName, triggerId }) => {
    const query = new URLSearchParams({
      expected_name: expectedName,
      new_name: newName,
      trigger_id: String(triggerId),
    });
    try {
      const response = await proxyFetchPut(
        `/api/v1/chat/project/${encodeURIComponent(projectId)}/name/automation?${query}`
      );
      const saved =
        typeof response?.name === 'string' ? response.name.trim() : '';
      // The proxy can return an application error with HTTP 200. Only the
      // server's confirmed title may replace a local name.
      if (!saved || (response.code != null && Number(response.code) !== 0)) {
        throw new Error('The server did not confirm the saved Session name');
      }
      return { status: 'renamed', name: saved };
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 404 || status === 405) return { status: 'unsupported' };
      if (status === 409) {
        const detail = (
          error as { response?: { data?: { detail?: { name?: unknown } } } }
        )?.response?.data?.detail;
        return {
          status: 'conflict',
          name: typeof detail?.name === 'string' ? detail.name : null,
        };
      }
      throw error;
    }
  };

/**
 * Set this device's copy of a Session's name, if it still holds `expected`.
 * A rename made on this device meanwhile is newer and stays.
 */
function replaceLocalName(
  projectId: string,
  expected: string,
  name: string,
  { projectStore, spaceStore }: SessionNameStores,
  chosen: boolean
): void {
  const project = projectStore.getProjectById(projectId);
  if (project && project.name === expected) {
    projectStore.updateProject(projectId, {
      name,
      ...(chosen
        ? { metadata: { ...project.metadata, nameSource: 'manual' } }
        : {}),
    });
  }
  const meta = spaceStore.getProjectMeta(projectId);
  if (meta && meta.name === expected) {
    spaceStore.updateProjectMeta(projectId, {
      name,
      ...(chosen
        ? { metadata: { ...meta.metadata, nameSource: 'manual' } }
        : {}),
    });
  }
}

/** Set once the server has no conditional rename, until the app restarts. */
let conditionalRenameUnavailable = false;

/** Test hook: forget that the server lacked the conditional rename. */
export function resetAutomationSessionRenameSupport(): void {
  conditionalRenameUnavailable = false;
}

/**
 * Rename each Automation's Session from the old generated name
 * ("Automation: Daily report") to the Automation's own name. Only Sessions
 * linked to an Automation and still carrying the exact generated name are
 * asked for, and the server renames one only if its saved name is still that
 * generated name: a name saved on another device is kept, and this device
 * takes it. A server that cannot rename on that condition gets no request,
 * so the old names stay until it can. Safe to run every time the Automation
 * list loads.
 *
 * @returns the ids of the Sessions that were renamed.
 */
export async function renameGeneratedAutomationSessions(
  automations: readonly Pick<Trigger, 'id' | 'name' | 'project_id'>[],
  stores: SessionNameStores,
  renameIfUnchanged: RenameAutomationSessionIfUnchanged = renameAutomationSessionIfUnchanged
): Promise<string[]> {
  const renamed: string[] = [];
  const seen = new Set<string>();
  for (const automation of automations) {
    if (conditionalRenameUnavailable) break;
    const projectId = automation.project_id;
    const automationName = automation.name?.trim();
    if (!projectId || !automationName || seen.has(projectId)) continue;
    seen.add(projectId);

    const currentName =
      stores.spaceStore.getProjectMeta(projectId)?.name ??
      stores.projectStore.getProjectById(projectId)?.name;
    if (
      !currentName ||
      !isGeneratedAutomationSessionName(currentName, automationName)
    ) {
      continue;
    }
    try {
      const result = await renameIfUnchanged({
        projectId,
        expectedName: currentName,
        newName: automationName,
        triggerId: automation.id,
      });
      if (result.status === 'unsupported') {
        conditionalRenameUnavailable = true;
        break;
      }
      if (result.status === 'renamed') {
        replaceLocalName(projectId, currentName, result.name, stores, true);
        renamed.push(projectId);
      } else if (result.name?.trim()) {
        // Someone renamed it since this device last synced: show their name.
        replaceLocalName(projectId, currentName, result.name, stores, false);
      }
    } catch (error) {
      // Leave it for the next load; the old name is still a valid name.
      console.warn(
        '[automationSessionName] Failed to rename an Automation Session:',
        projectId,
        error
      );
    }
  }
  return renamed;
}
