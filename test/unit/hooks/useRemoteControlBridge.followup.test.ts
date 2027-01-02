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

// These cases exercise the existing legacy lane. C6 ownership/transport is
// covered separately by sessionExecution and real ASGI IPC integration tests.
const sessionEntryGuard = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined)
);
vi.mock('@/store/sessionExecutionStore', () => ({
  requireLegacyExecution: sessionEntryGuard,
  readSessionExecutionRoute: async (scope: { projectId: string }) => ({
    project_id: scope.projectId,
    route: 'legacy',
  }),
  getSessionExecutionState: (scope: { projectId: string }) => ({
    route: { project_id: scope.projectId, route: 'legacy' },
    managed: false,
  }),
}));

import { fetchGet, fetchPost, getBaseURL } from '@/api/http';
import { __remoteControlBridgeTestHooks } from '@/hooks/useRemoteControlBridge';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import {
  createFollowUpRequest,
  listPendingFollowUpRequests,
  markFollowUpRequestAdmitted,
} from '@/service/followUpQueueApi';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Space of the Session, for the check of where it runs.
const sessionSpace = vi.hoisted(() => ({ current: null as unknown }));
const restoreQueuedMessage = vi.fn();
const removeQueuedMessage = vi.fn();
const startTask = vi.fn();
const legacyStream = vi.hoisted(() => ({
  closeIdleSSEConnectionsForTasks: vi.fn(),
  getIdleSSETransportTaskId: vi.fn(),
  waitForIdleSSEDisplayTail: vi.fn(),
}));

vi.mock('@/store/chatStore', () => legacyStream);

vi.mock('@/api/http', () => ({
  fetchGet: vi.fn(),
  fetchPost: vi.fn(),
  getBaseURL: vi.fn(() => 'http://localhost:5001'),
  getLocalControlCapability: vi.fn(() => 'capability'),
  proxyFetchGet: vi.fn(),
}));

vi.mock('@/service/followUpQueueApi', () => ({
  createFollowUpRequest: vi.fn(),
  getRemoteFollowUpByCommandId: vi.fn(),
  listPendingFollowUpRequests: vi.fn(),
  listPendingRemoteFollowUpRequests: vi.fn(),
  markFollowUpRequestAdmitted: vi.fn(),
  terminalContinuationAdmissionRejection: (error: any) => {
    const detail = error?.response?.data?.detail;
    return detail?.interaction_type === 'continuation_clarification' &&
      detail?.code === 'continuation_clarification_required'
      ? detail
      : null;
  },
}));

vi.mock('@/store/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      projects: { 'project-1': { chatStores: {} } },
      getProjectById: () => ({
        mode: 'single-agent',
        chatStores: {
          primary: { getState: () => ({ tasks: { 'run-1': {} } }) },
        },
      }),
      getChatStore: () => ({ getState: () => ({ startTask }) }),
      appendInitChatStore: () => null,
      restoreQueuedMessage,
      removeQueuedMessage,
    }),
  },
}));

vi.mock('@/store/spaceStore', () => ({
  useSpaceStore: {
    getState: () => ({
      getProjectMeta: () => ({ spaceId: 'space-1' }),
      getSpaceById: () => sessionSpace.current,
      upsertSpaces: vi.fn(),
      upsertProjectMetas: vi.fn(),
      resetForUser: vi.fn(),
      ensureLegacySpace: vi.fn(),
    }),
  },
  projectMetaFromServer: vi.fn(),
}));

vi.mock('@/store/authStore', () => ({
  getAuthStore: () => ({ logout: vi.fn() }),
}));

describe('Remote Control durable follow-up admission', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createFollowUpRequest).mockResolvedValue({
      request_id: 'run-2',
      project_id: 'project-1',
      content: 'continue the report',
      attachment_paths: [],
      delivery_mode: 'wait',
      status: 'pending',
      source: 'remote_control',
      source_command_id: 'command-1',
      created_at: 1,
      updated_at: 1,
    });
    vi.mocked(listPendingFollowUpRequests).mockResolvedValue([
      {
        request_id: 'run-2',
        project_id: 'project-1',
        content: 'continue the report',
        attachment_paths: [],
        delivery_mode: 'wait',
        status: 'pending',
        source: 'remote_control',
        source_command_id: 'command-1',
        created_at: 1,
        updated_at: 1,
      },
    ]);
    vi.mocked(fetchGet).mockResolvedValue({
      has_lock: true,
      status: 'processing',
      consumer_alive: true,
    });
    vi.mocked(fetchPost).mockResolvedValue({
      retired: true,
      consumer_alive: false,
    });
    vi.mocked(markFollowUpRequestAdmitted).mockResolvedValue({} as never);
    startTask.mockResolvedValue(undefined);
    legacyStream.getIdleSSETransportTaskId.mockReturnValue(null);
  });

  it('rejects managed ownership before remote legacy submission', async () => {
    sessionEntryGuard.mockRejectedValueOnce(
      new Error('managed_execution_required')
    );
    await expect(
      __remoteControlBridgeTestHooks.executeRemoteCommand(
        {
          id: 'blocked',
          session_id: 'session-1',
          user_id: 1,
          source_channel: 'remote_control',
          type: 'user_message',
          target_project_id: 'project-1',
          next_task_id: 'run-2',
          payload: { content: 'blocked' },
        },
        'token',
        vi.fn()
      )
    ).rejects.toThrow('managed_execution_required');
    expect(createFollowUpRequest).not.toHaveBeenCalled();
    expect(fetchPost).not.toHaveBeenCalled();
    expect(startTask).not.toHaveBeenCalled();
  });

  it('persists an active-Run phone message instead of calling /chat directly', async () => {
    const schedule = vi.fn();
    const command = {
      id: 'command-1',
      session_id: 'session-1',
      user_id: 1,
      source_channel: 'remote_control',
      type: 'user_message',
      target_project_id: 'project-1',
      next_task_id: 'run-2',
      payload: { content: 'continue the report' },
    };

    const ack = await __remoteControlBridgeTestHooks.executeRemoteCommand(
      command,
      'token',
      schedule
    );

    expect(createFollowUpRequest).toHaveBeenCalledWith({
      projectId: 'project-1',
      requestId: 'run-2',
      content: 'continue the report',
      attachmentPaths: [],
      source: 'remote_control',
      sourceCommandId: 'command-1',
    });
    expect(schedule).toHaveBeenCalledWith(command);
    expect(fetchPost).not.toHaveBeenCalledWith(
      '/chat/project-1',
      expect.anything()
    );
    expect(ack).toMatchObject({
      status: 'acknowledged',
      result: { follow_up_request_id: 'run-2', queued: true },
    });
  });

  it('reconstructs an enqueue acknowledgement from its durable queue row', () => {
    expect(
      __remoteControlBridgeTestHooks.ackFromDurableFollowUp('command-1', {
        request_id: 'run-2',
        project_id: 'project-1',
        content: 'continue the report',
        attachment_paths: [],
        delivery_mode: 'wait',
        status: 'admitted',
        admitted_run_id: 'run-2',
        source: 'remote_control',
        source_command_id: 'command-1',
        created_at: 1,
        updated_at: 2,
      })
    ).toMatchObject({
      status: 'acknowledged',
      replayed_from_cache: true,
      result: {
        follow_up_request_id: 'run-2',
        queued: false,
        follow_up_status: 'admitted',
        admitted_run_id: 'run-2',
      },
    });
  });

  it('relies on Brain atomic admission after an idle Project stream opens', async () => {
    vi.mocked(fetchGet).mockResolvedValue({ has_lock: false, status: 'idle' });
    const command = {
      id: 'command-1',
      session_id: 'session-1',
      user_id: 1,
      source_channel: 'remote_control',
      type: 'user_message',
      target_project_id: 'project-1',
      next_task_id: 'run-2',
      payload: { content: 'continue the report' },
    };

    await __remoteControlBridgeTestHooks.executeRemoteCommand(command, 'token');

    expect(startTask).toHaveBeenCalledWith(
      'run-2',
      undefined,
      undefined,
      undefined,
      'continue the report',
      [],
      undefined,
      'project-1',
      'single-agent',
      expect.objectContaining({ preserveTaskId: true, awaitAdmission: true })
    );
    expect(markFollowUpRequestAdmitted).not.toHaveBeenCalled();
    expect(removeQueuedMessage).toHaveBeenCalledWith('project-1', 'run-2');
  });

  it('keeps the durable row pending when idle admission is rejected', async () => {
    vi.mocked(fetchGet).mockResolvedValue({ has_lock: false, status: 'idle' });
    startTask.mockRejectedValueOnce(new Error('admission rejected'));
    const command = {
      id: 'command-1',
      session_id: 'session-1',
      user_id: 1,
      source_channel: 'remote_control',
      type: 'user_message',
      target_project_id: 'project-1',
      next_task_id: 'run-2',
      payload: { content: 'continue the report' },
    };

    await expect(
      __remoteControlBridgeTestHooks.executeRemoteCommand(command, 'token')
    ).rejects.toThrow('admission rejected');
    expect(markFollowUpRequestAdmitted).not.toHaveBeenCalled();
    expect(removeQueuedMessage).not.toHaveBeenCalled();
  });

  it('removes the renderer row after a durable continuation clarification', async () => {
    vi.mocked(fetchGet).mockResolvedValue({ has_lock: false, status: 'idle' });
    const error: any = new Error('Say what should continue');
    error.response = {
      data: {
        detail: {
          code: 'continuation_clarification_required',
          message: 'Say what should continue',
          interaction_type: 'continuation_clarification',
          project_state_version: 2,
        },
      },
    };
    startTask.mockRejectedValueOnce(error);
    const command = {
      id: 'command-1',
      session_id: 'session-1',
      user_id: 1,
      source_channel: 'remote_control',
      type: 'user_message',
      target_project_id: 'project-1',
      next_task_id: 'run-2',
      payload: { content: 'continue the report' },
    };

    await expect(
      __remoteControlBridgeTestHooks.executeRemoteCommand(command, 'token')
    ).rejects.toThrow('Say what should continue');
    expect(markFollowUpRequestAdmitted).not.toHaveBeenCalled();
    expect(removeQueuedMessage).toHaveBeenCalledWith('project-1', 'run-2');
  });

  describe('with a Space on another Eigent', () => {
    const command = (type: string, payload: Record<string, unknown> = {}) => ({
      id: 'command-1',
      session_id: 'session-1',
      user_id: 1,
      source_channel: 'remote_control',
      type,
      target_project_id: 'project-1',
      next_task_id: 'run-2',
      payload,
    });

    it('sends its commands and the account to the Eigent in this app only', async () => {
      // Where requests about that Space go. The bridge must not follow it.
      vi.mocked(getBaseURL).mockImplementation(
        async (_url?: string, connectionId?: string) =>
          connectionId === 'local'
            ? 'http://localhost:5001'
            : 'https://office.example'
      );
      const request = vi.fn(
        async () =>
          new Response(JSON.stringify({ has_lock: true }), {
            headers: { 'content-type': 'application/json' },
          })
      );
      vi.stubGlobal('fetch', request);

      await __remoteControlBridgeTestHooks
        .executeRemoteCommand(command('pause'), 'account-token')
        .catch(() => undefined);

      const calls = request.mock.calls as unknown as [string, RequestInit][];
      expect(calls.length).toBeGreaterThan(0);
      for (const [url, init] of calls) {
        expect(url).toMatch(/^http:\/\/localhost:5001\//);
        expect(new Headers(init.headers).get('Authorization')).toBe(
          'Bearer account-token'
        );
      }
      vi.unstubAllGlobals();
    });

    it('refuses a message instead of running it here', async () => {
      useSpaceHomeStore.setState({
        device: { id: 'desk_here', name: 'Studio iMac', platform: 'darwin' },
        brains: { brain_office: { connectionId: 'office', name: 'Office' } },
      });
      sessionSpace.current = {
        id: 'space-1',
        sourceType: 'blank',
        metadata: { homeDevice: { id: 'brain_office', name: 'Office' } },
      };

      await expect(
        __remoteControlBridgeTestHooks.executeRemoteCommand(
          command('user_message', { content: 'continue the report' }),
          'account-token'
        )
      ).rejects.toMatchObject({ code: 'BRIDGE_SPACE_ELSEWHERE' });
      expect(createFollowUpRequest).not.toHaveBeenCalled();
      expect(startTask).not.toHaveBeenCalled();
      sessionSpace.current = null;
    });
  });

  describe('after the previous Run finished', () => {
    const command = {
      id: 'command-1',
      session_id: 'session-1',
      user_id: 1,
      source_channel: 'remote_control',
      type: 'user_message',
      target_project_id: 'project-1',
      next_task_id: 'run-2',
      payload: { content: 'continue the report' },
    };
    const mockIdleConsumer = (subscriberCount: number) =>
      vi.mocked(fetchGet).mockResolvedValue({
        has_lock: true,
        status: 'done',
        run_id: 'run-1',
        consumer_alive: true,
        subscriber_count: subscriberCount,
      });

    it('starts cold when the desktop no longer holds that Run stream', async () => {
      mockIdleConsumer(0);

      await __remoteControlBridgeTestHooks.executeRemoteCommand(
        command,
        'token'
      );

      expect(fetchPost).toHaveBeenCalledWith(
        '/chat/project-1/runtime/retire-idle',
        { run_id: 'run-1' },
        undefined,
        { signal: undefined }
      );
      expect(legacyStream.closeIdleSSEConnectionsForTasks).toHaveBeenCalledWith(
        ['run-1']
      );
      expect(startTask).toHaveBeenCalledWith(
        'run-2',
        undefined,
        undefined,
        undefined,
        'continue the report',
        [],
        undefined,
        'project-1',
        'single-agent',
        expect.objectContaining({ preserveTaskId: true, awaitAdmission: true })
      );
      expect(fetchPost).not.toHaveBeenCalledWith(
        '/chat/project-1',
        expect.anything()
      );
    });

    it('stays warm while the desktop still holds that Run stream', async () => {
      mockIdleConsumer(1);
      legacyStream.getIdleSSETransportTaskId.mockImplementation(
        (taskIds: string[]) => (taskIds.includes('run-1') ? 'run-1' : null)
      );

      await __remoteControlBridgeTestHooks.executeRemoteCommand(
        command,
        'token'
      );

      expect(fetchPost).toHaveBeenCalledWith('/chat/project-1', {
        question: 'continue the report',
        task_id: 'run-2',
        attaches: [],
        target: undefined,
      });
      expect(fetchPost).not.toHaveBeenCalledWith(
        '/chat/project-1/runtime/retire-idle',
        expect.anything(),
        undefined,
        expect.anything()
      );
      expect(startTask).not.toHaveBeenCalled();
    });
  });
});
