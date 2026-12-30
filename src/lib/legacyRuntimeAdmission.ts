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

import { fetchGet, fetchPost } from '@/api/http';
import { createHost } from '@/host/createHost';
import { runModelChanged } from '@/lib/runModelSelection';
import { getAuthStore } from '@/store/authStore';
import {
  closeIdleSSEConnectionsForTasks,
  getIdleSSETransportTaskId,
  waitForIdleSSEDisplayTail,
} from '@/store/chatStore';
import type { Project } from '@/store/projectStore';
import i18next from 'i18next';

/** `GET /chat/{project_id}/status` for a Project's compatibility consumer. */
export interface LegacyChatRuntimeStatus {
  has_lock?: boolean;
  status?: string;
  run_id?: string | null;
  consumer_alive?: boolean;
  subscriber_count?: number;
}

/**
 * - `warm`: post to the idle consumer, whose stream this renderer still holds.
 * - `cold`: no consumer remains; start a new Run with its own stream.
 * - `busy`: the consumer is still executing or preparing a Run.
 */
export type FollowUpAdmission = 'warm' | 'cold' | 'busy';

/** The consumer is alive but has not settled into an idle completed Run. */
export const isLegacyRuntimeBusy = (status: LegacyChatRuntimeStatus) =>
  Boolean(
    status.consumer_alive && (status.status !== 'done' || !status.run_id)
  );

/** Stop an idle warm consumer; resolves false if one is still alive. */
export async function retireIdleLegacyRuntime(
  projectId: string,
  runId: string | null | undefined,
  { signal }: { signal?: AbortSignal } = {}
): Promise<boolean> {
  const retired: LegacyChatRuntimeStatus | null = await fetchPost(
    `/chat/${encodeURIComponent(projectId)}/runtime/retire-idle`,
    { run_id: runId },
    undefined,
    { signal }
  );
  return !retired?.consumer_alive;
}

const getLegacyRuntimeStatus = async (
  projectId: string
): Promise<LegacyChatRuntimeStatus> =>
  (await fetchGet(`/chat/${encodeURIComponent(projectId)}/status`)) ?? {};

const getProjectTaskIds = (
  project: Pick<Project, 'chatStores'> | null | undefined
) =>
  Object.values(project?.chatStores ?? {}).flatMap((store) =>
    Object.keys(store.getState().tasks)
  );

/** Retire an idle consumer and close idle streams before a cold admission. */
async function clearIdleRuntimeForColdRun(
  projectId: string,
  status: LegacyChatRuntimeStatus,
  taskIds: string[]
): Promise<void> {
  // Let a completed Run finish rendering the frames Brain already sent.
  await waitForIdleSSEDisplayTail(taskIds);
  if (
    status.consumer_alive &&
    !(await retireIdleLegacyRuntime(projectId, status.run_id))
  ) {
    throw new Error(
      i18next.t('chat.task-admission-failed', {
        defaultValue: 'The task could not be started. Please try again.',
      })
    );
  }
  closeIdleSSEConnectionsForTasks(taskIds);
}

/**
 * A warm follow-up keeps the model its Run started with. Start a new Run when
 * the Session's model changed since, or when the Session is on Codex and Codex
 * was disconnected, so the new Run uses the chosen model or says why it can't.
 */
async function followUpNeedsNewRun(
  projectId: string,
  project: Pick<Project, 'metadata'> | null | undefined
): Promise<boolean> {
  const selection = project?.metadata?.modelSelection;
  if (runModelChanged(projectId, selection)) return true;
  if (selection?.modelType !== 'codex_subscription') return false;
  const email = getAuthStore().email;
  if (!email) return false;
  const status = await createHost()
    .electronAPI?.codexSubscriptionStatus?.(email)
    ?.catch(() => null);
  return Boolean(status && !status.connected);
}

/**
 * Decide how a follow-up enters a Project, shared by every follow-up sender.
 *
 * A warm follow-up runs inside the idle consumer and reaches the UI only
 * through the `/chat` stream that consumer publishes to. A finished Run does
 * not reconnect that stream after sleep or a network change (#1212), while
 * Brain keeps the consumer alive, so `consumer_alive` alone would admit a Run
 * that nobody observes. Post warm only while this renderer holds the idle
 * stream of the consumer's Run and Brain still counts a subscriber. Otherwise
 * retire the idle consumer and close idle streams so the caller can admit the
 * follow-up cold, with its own stream. A busy consumer is left untouched.
 */
export async function prepareFollowUpAdmission(
  projectId: string,
  project: Pick<Project, 'chatStores' | 'metadata'> | null | undefined
): Promise<FollowUpAdmission> {
  const status = await getLegacyRuntimeStatus(projectId);
  if (isLegacyRuntimeBusy(status)) return 'busy';

  const taskIds = getProjectTaskIds(project);
  if (
    status.consumer_alive &&
    (status.subscriber_count ?? 0) > 0 &&
    getIdleSSETransportTaskId(taskIds) === status.run_id &&
    !(await followUpNeedsNewRun(projectId, project))
  )
    return 'warm';

  await clearIdleRuntimeForColdRun(projectId, status, taskIds);
  return 'cold';
}

/**
 * Prepare a Project for a message the composer always starts as a new cold
 * Run: the first task, a Session restored after the window reloaded, or one
 * whose last task failed.
 *
 * Brain keeps a completed Run's idle consumer across a renderer reload and
 * after a failed admission, and rejects a cold Run while that consumer is
 * alive. After a reload nothing in this window observes it. Retire the idle
 * consumer first, as scheduled work does, so the new Run opens its own
 * stream. A busy consumer is left untouched: the caller must not start a Run.
 */
export async function prepareColdAdmission(
  projectId: string,
  project: Pick<Project, 'chatStores'> | null | undefined
): Promise<Exclude<FollowUpAdmission, 'warm'>> {
  let status: LegacyChatRuntimeStatus;
  try {
    status = await getLegacyRuntimeStatus(projectId);
  } catch (error) {
    // Brain may still be starting, and then holds no consumer. The cold
    // admission waits for Brain itself, which still rejects a live consumer.
    console.warn(
      '[RuntimeAdmission] Project runtime status unavailable',
      error
    );
    return 'cold';
  }
  if (isLegacyRuntimeBusy(status)) return 'busy';

  await clearIdleRuntimeForColdRun(
    projectId,
    status,
    getProjectTaskIds(project)
  );
  return 'cold';
}
