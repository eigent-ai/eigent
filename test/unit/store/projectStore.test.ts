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

import { retainSessionPane } from '@/lib/sessionPaneLifetime';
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

import { partitionLegacyMessageEvidence } from '@/components/ChatBox/EventTimeline/legacyReplyEvidence';
import { getAccountEnvironmentKey } from '@/lib/authEnvironment';
import { PROJECT_CACHE_SCHEMA_VERSION } from '@/lib/projectCache';
import { normalizeLocalRunEvent } from '@/lib/projector';
import { selectPendingHumanControlCount } from '@/lib/projector/control';
import { runProjectionStore } from '@/lib/runEvents/projectionStore';
import { createSyncedProjectInSpace } from '@/lib/spaceProject';
import { settleTaskElapsedMs } from '@/lib/taskDuration';
import { refreshSessionNavStatuses } from '@/service/sessionNavStatus';
import type {
  ProjectPayload,
  ProjectUpdatePayload,
  ServerProject,
} from '@/service/spaceApi';
import { getAuthStore } from '@/store/authStore';
import { useCloudModelStore } from '@/store/cloudModelStore';
import { getSessionPreviewSlice, usePageTabStore } from '@/store/pageTabStore';
import {
  getProjectEventStore,
  resetProjectEventStoresForTests,
} from '@/store/projectEventStore';
import {
  useProjectStore,
  waitForPendingStaleRuntimeEviction,
} from '@/store/projectStore';
import { SPACE_SCHEMA_VERSION, useSpaceStore } from '@/store/spaceStore';
import {
  ChatTaskStatus,
  normalizeThinkingEffort,
  ThinkingEffort,
} from '@/types/constants';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { v104GuiInputEvents } from '../../fixtures/v104GuiInput';

const {
  closeIdleSSEConnectionsForTasksMock,
  countIdleRelayedSSEConnectionsMock,
  deleteCachedProjectMock,
  fetchGetMock,
  fetchPostMock,
  getCachedProjectMock,
  hasActiveSSEConnectionMock,
  hasSSETransportForTasksMock,
  putCachedProjectMock,
  proxyFetchGetMock,
  proxyCreateSpaceProjectMock,
  proxyFetchSpaceProjectsMock,
  proxyUpdateSpaceProjectMock,
  sseTransportMock,
  replayMock,
  waitForIdleSSEDisplayTailMock,
} = vi.hoisted(() => ({
  closeIdleSSEConnectionsForTasksMock: vi.fn(),
  countIdleRelayedSSEConnectionsMock: vi.fn(),
  deleteCachedProjectMock: vi.fn(),
  fetchGetMock: vi.fn(),
  fetchPostMock: vi.fn(),
  getCachedProjectMock: vi.fn(),
  hasActiveSSEConnectionMock: vi.fn(),
  hasSSETransportForTasksMock: vi.fn(),
  putCachedProjectMock: vi.fn(),
  proxyFetchGetMock: vi.fn(),
  proxyCreateSpaceProjectMock: vi.fn(),
  proxyFetchSpaceProjectsMock: vi.fn(),
  proxyUpdateSpaceProjectMock: vi.fn().mockResolvedValue({}),
  sseTransportMock: vi.fn(),
  replayMock: vi.fn(),
  waitForIdleSSEDisplayTailMock: vi.fn(),
}));

vi.mock('@/api/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/http')>();
  return {
    ...actual,
    fetchGet: fetchGetMock,
    fetchPost: fetchPostMock,
    proxyFetchGet: proxyFetchGetMock,
    sseTransport: sseTransportMock,
    waitForBackendReady: vi.fn(async () => true),
    getBaseURL: vi.fn(async () => 'http://fixture.invalid'),
  };
});

vi.mock('@/lib/projectCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/projectCache')>();
  return {
    ...actual,
    deleteCachedProject: deleteCachedProjectMock,
    getCachedProject: getCachedProjectMock,
    putCachedProject: putCachedProjectMock,
  };
});

vi.mock('@/service/spaceApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/service/spaceApi')>();
  return {
    ...actual,
    proxyUpdateSpaceProject: proxyUpdateSpaceProjectMock,
    proxyCreateSpaceProject: proxyCreateSpaceProjectMock,
    proxyFetchSpaceProjects: proxyFetchSpaceProjectsMock,
  };
});

vi.mock('@/store/chatStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/store/chatStore')>();
  return {
    ...actual,
    createChatStoreInstance: (
      ...args: Parameters<typeof actual.createChatStoreInstance>
    ) => {
      const store = actual.createChatStoreInstance(...args);
      store.setState({ replay: replayMock } as any);
      return store;
    },
    closeIdleSSEConnectionsForTasks: closeIdleSSEConnectionsForTasksMock,
    countIdleRelayedSSEConnections: countIdleRelayedSSEConnectionsMock,
    hasActiveSSEConnection: hasActiveSSEConnectionMock,
    hasSSETransportForTasks: hasSSETransportForTasksMock,
    waitForIdleSSEDisplayTail: waitForIdleSSEDisplayTailMock,
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('projectStore runtime shape', () => {
  it('uses the cache schema that reconstructs input receipt provenance', () => {
    expect(PROJECT_CACHE_SCHEMA_VERSION).toBe(11);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    closeIdleSSEConnectionsForTasksMock.mockReset();
    resetProjectEventStoresForTests();
    runProjectionStore.clear();
    deleteCachedProjectMock.mockResolvedValue(undefined);
    getCachedProjectMock.mockResolvedValue(null);
    putCachedProjectMock.mockResolvedValue(undefined);
    hasActiveSSEConnectionMock.mockReturnValue(false);
    hasSSETransportForTasksMock.mockReturnValue(false);
    countIdleRelayedSSEConnectionsMock.mockReturnValue(0);
    waitForIdleSSEDisplayTailMock.mockResolvedValue(undefined);
    fetchGetMock.mockResolvedValue({ runs: [] });
    fetchPostMock.mockResolvedValue({
      retired: false,
      consumer_alive: false,
    });
    proxyFetchGetMock.mockResolvedValue({ tasks: [] });
    proxyCreateSpaceProjectMock.mockReset();
    proxyFetchSpaceProjectsMock.mockReset();
    proxyUpdateSpaceProjectMock
      .mockReset()
      .mockImplementation(async (spaceId, id, payload) =>
        payload.model_admission_revision
          ? {
              id,
              space_id: spaceId,
              metadata: {
                ...payload.metadata,
                spaceModelAdmissionRevision: payload.model_admission_revision,
              },
            }
          : {}
      );
    sseTransportMock.mockReset();
    replayMock.mockResolvedValue(undefined);
    useProjectStore.setState({
      activeProjectId: null,
      projects: {},
      navLeadByProjectId: {},
      historyLoadingProjectIds: {},
      historyLoadIncompleteProjectIds: {},
      staleProjectIds: new Set(),
      composerThinkingEffort: undefined,
    });
    globalThis.electronAPI = {
      ...globalThis.electronAPI,
      terminalDispose: vi.fn().mockResolvedValue({ success: true }),
    };
    usePageTabStore.setState({
      sessionPreviewProjectId: null,
      sessionPreviewByProject: {},
    });
    useSpaceStore.setState({
      activeSpaceId: 'space_test',
      spaces: {
        space_test: {
          id: 'space_test',
          name: 'Test Space',
          sourceType: 'blank',
          status: 'active',
          schemaVersion: SPACE_SCHEMA_VERSION,
          createdAt: 1,
          updatedAt: 1,
        },
      },
      lastVisitedProjectBySpace: {},
      projectsBySpaceId: {},
      projectIdIndex: {},
      projectsSyncedAt: {},
    });
  });

  it.each([true, false])(
    'reconciles the persisted admission receipt after server sync and history restore (accepted: %s)',
    async (accepted) => {
      const { useAuthStore } = await import('@/store/authStore');
      const originalAuth = useAuthStore.getState();
      const originalCatalog = useCloudModelStore.getState();
      const network = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(
          new Error('Real network is forbidden in this fixture')
        );
      useAuthStore.setState({
        email: 'fixture@example.test',
        user_id: 7,
        token: 'synthetic-token',
        modelType: 'cloud',
        cloud_model_type: 'global',
      });
      const original = {
        modelType: 'cloud' as const,
        cloud_model_type: 'original',
        model_platform: 'azure',
        model_type: 'gpt-6-astra',
      };
      useCloudModelStore.setState({
        models: [
          {
            id: 'global',
            display_name: 'Global fixture',
            model_type: 'gpt-5.5',
            model_platform: 'azure',
            provider_family: 'openai',
            kind: 'chat',
          },
          {
            id: 'original',
            display_name: 'Accepted fixture',
            model_type: 'gpt-6-astra',
            model_platform: 'azure',
            provider_family: 'openai',
            kind: 'chat',
          },
        ],
        retired: [],
        defaultModelId: 'global',
        status: 'ready',
      });
      try {
        let serverProject!: ServerProject;
        proxyCreateSpaceProjectMock.mockImplementation(
          async (spaceId: string, payload: ProjectPayload) => {
            serverProject = {
              ...payload,
              id: payload.id!,
              user_id: '7',
              space_id: spaceId,
              status: 'active',
              created_at: '2026-09-18T00:00:00Z',
              updated_at: '2026-09-18T00:00:00Z',
            };
            return serverProject;
          }
        );
        proxyUpdateSpaceProjectMock.mockImplementation(
          async (
            _spaceId: string,
            _projectId: string,
            payload: ProjectUpdatePayload
          ) => {
            // Model the server's shallow metadata merge using the actual API
            // payloads. Do not inject the local eligibility marker into them.
            serverProject = {
              ...serverProject,
              ...payload,
              metadata: {
                ...serverProject.metadata,
                ...payload.metadata,
                ...(payload.model_admission_revision
                  ? {
                      spaceModelAdmissionRevision:
                        payload.model_admission_revision,
                    }
                  : {}),
              },
            };
            return serverProject;
          }
        );
        const { projectId } = await createSyncedProjectInSpace({
          projectStore: useProjectStore.getState(),
          spaceId: 'space_test',
          name: 'Fresh fixture Session',
          mode: 'single-agent',
        });
        expect(proxyCreateSpaceProjectMock.mock.calls[0][1].metadata).toEqual({
          serverSynced: true,
        });
        expect(
          useProjectStore.getState().projects[projectId].metadata
            ?.spaceModelDefaultPending
        ).toBe(true);
        useProjectStore.getState().setHistoryId(projectId, 'history-1');
        await useProjectStore
          .getState()
          .setProjectModelAdmission(projectId, 'accepted-run-1');
        expect(
          proxyUpdateSpaceProjectMock.mock.calls.at(-1)![2].metadata
        ).toEqual({ spaceModelAdmissionRunId: 'accepted-run-1' });
        expect(serverProject.metadata).toEqual({
          spaceModelAdmissionRevision: expect.any(String),
          serverSynced: true,
          spaceModelAdmissionRunId: 'accepted-run-1',
        });

        useProjectStore.setState({ projects: {}, activeProjectId: null });
        proxyFetchSpaceProjectsMock.mockImplementation(async () => [
          serverProject,
        ]);
        await useSpaceStore.getState().syncProjectsFromServer('space_test', []);
        expect(proxyFetchSpaceProjectsMock).toHaveBeenCalledWith('space_test');
        const synced = useProjectStore.getState().projects[projectId];
        expect(synced.metadata?.spaceModelAdmissionRunId).toBe(
          'accepted-run-1'
        );
        expect(synced.metadata?.spaceModelDefaultPending).toBeUndefined();
        expect(
          useProjectStore.getState().getProjectModel(projectId)
        ).toBeNull();

        fetchGetMock.mockImplementation(async (url: string) => {
          if (url.endsWith('/session-model'))
            return {
              space_id: 'space_test',
              project_id: projectId,
              accepted: accepted
                ? { run_id: 'accepted-run-1', selection: original }
                : null,
              restore_pending: false,
            };
          if (url.endsWith('/model-selection')) {
            throw new Error(
              'An existing receipt must not acquire a new Space default'
            );
          }
          return {
            runs: [
              {
                run_id: 'accepted-run-1',
                status: accepted ? 'completed' : 'pending',
              },
            ],
          };
        });
        await useProjectStore
          .getState()
          .loadProjectFromHistory(
            ['accepted-run-1'],
            'First fixture question',
            projectId,
            'history-1',
            'Existing fixture Session',
            'space_test'
          );
        expect(replayMock).toHaveBeenCalled();
        const recoveryCalls = () =>
          fetchGetMock.mock.calls.filter(([url]) =>
            url.endsWith('/session-model')
          );
        expect(recoveryCalls()).toHaveLength(1);
        expect(recoveryCalls()[0][1]).toEqual({
          project_id: projectId,
          email: 'fixture@example.test',
          user_id: 7,
        });
        const restored = useProjectStore.getState().projects[projectId];
        if (accepted) {
          expect(useProjectStore.getState().getProjectModel(projectId)).toEqual(
            original
          );
          expect(restored.metadata?.spaceModelAdmissionRunId).toBeNull();
          expect(restored.metadata?.spaceModelDefaultPending).toBe(false);
        } else {
          expect(
            useProjectStore.getState().getProjectModel(projectId)
          ).toBeNull();
          expect(restored.metadata?.spaceModelAdmissionRunId).toBe(
            'accepted-run-1'
          );
          expect(restored.metadata?.spaceModelDefaultPending).not.toBe(true);
        }

        proxyFetchGetMock.mockImplementation(async (url: string) =>
          url === '/api/v1/user/key'
            ? {
                value: 'synthetic-cloud-key',
                api_url: 'https://cloud.example.test',
              }
            : []
        );
        sseTransportMock.mockImplementation(async (options) => {
          await options.onopen(
            new Response('', {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            })
          );
        });
        const chat = useProjectStore.getState().getChatStore(projectId)!;
        const start = chat
          .getState()
          .startTask(
            chat.getState().create(),
            undefined,
            undefined,
            undefined,
            'Next fixture question',
            [],
            undefined,
            projectId,
            'single-agent',
            { skipHistoryCreate: true, awaitAdmission: true }
          );
        if (accepted) {
          await start;
          const request = sseTransportMock.mock.calls.find(
            ([options]) => options.body?.project_id === projectId
          )![0].body;
          expect(request.model_platform).toBe('azure');
          expect(request.model_type).toBe('gpt-6-astra');
          expect(request.workspace_model_selection).toBeUndefined();
          expect(useProjectStore.getState().getProjectModel(projectId)).toEqual(
            original
          );
          expect(recoveryCalls()).toHaveLength(1);
        } else {
          await expect(start).rejects.toThrow('has not been confirmed');
          expect(recoveryCalls()).toHaveLength(2);
          expect(sseTransportMock).not.toHaveBeenCalled();
          expect(
            proxyFetchGetMock.mock.calls.some(
              ([url]) => url === '/api/v1/user/key'
            )
          ).toBe(false);
          expect(
            useProjectStore.getState().getProjectModel(projectId)
          ).toBeNull();
          expect(
            useProjectStore.getState().projects[projectId].metadata
              ?.spaceModelAdmissionRunId
          ).toBe('accepted-run-1');
          expect(
            useProjectStore.getState().projects[projectId].metadata
              ?.spaceModelDefaultPending
          ).not.toBe(true);
        }
        expect(
          fetchGetMock.mock.calls.some(([url]) =>
            url.endsWith('/model-selection')
          )
        ).toBe(false);
        expect(useAuthStore.getState().cloud_model_type).toBe('global');
        expect(network).not.toHaveBeenCalled();
      } finally {
        useAuthStore.setState(originalAuth);
        useCloudModelStore.setState(originalCatalog);
        network.mockRestore();
      }
    }
  );

  it.each([
    'Run',
    'in-place receipt',
    'Space',
    'model',
    'account',
    'token',
  ] as const)(
    'refuses stale receipt cleanup before actual proxy fetch after %s changes',
    async (change) => {
      const store = useProjectStore.getState();
      const id = store.createProject(
        'Fresh session',
        undefined,
        'guarded-receipt'
      );
      await store.setProjectModelAdmission(id, 'old-run');
      const api =
        await vi.importActual<typeof import('@/service/spaceApi')>(
          '@/service/spaceApi'
        );
      proxyUpdateSpaceProjectMock.mockImplementation(
        api.proxyUpdateSpaceProject
      );
      const network = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected network'));
      let account = 'account-a';
      let token = 'synthetic-a';
      try {
        const clearing = store.setProjectModelAdmission(id, null, () => {
          if (account !== 'account-a' || token !== 'synthetic-a')
            throw new Error('Receipt account changed');
        });
        // The local clear happened, but the proxy still awaits base URL.
        expect(
          useProjectStore.getState().projects[id].metadata
            ?.spaceModelAdmissionRunId
        ).toBeNull();
        const current = useProjectStore.getState().projects[id];
        const model = {
          modelType: 'cloud' as const,
          cloud_model_type: 'manual',
        };
        if (change === 'account') account = 'account-b';
        if (change === 'token') token = 'synthetic-b';
        if (change === 'in-place receipt')
          current.metadata!.spaceModelAdmissionRunId = 'new-run';
        if (change === 'Run' || change === 'Space' || change === 'model')
          useProjectStore.setState({
            projects: {
              [id]: {
                ...current,
                ...(change === 'Space' ? { spaceId: 'space-other' } : {}),
                metadata: {
                  ...current.metadata,
                  ...(change === 'Run'
                    ? { spaceModelAdmissionRunId: 'new-run' }
                    : {}),
                  ...(change === 'model'
                    ? { modelSelection: model, spaceModelDefaultPending: false }
                    : {}),
                },
              },
            },
          });
        await expect(clearing).rejects.toThrow(/changed/);
        expect(network).not.toHaveBeenCalled();
        const final = useProjectStore.getState().projects[id];
        if (change === 'Run' || change === 'in-place receipt')
          expect(final.metadata?.spaceModelAdmissionRunId).toBe('new-run');
        if (change === 'Space') expect(final.spaceId).toBe('space-other');
        if (change === 'model')
          expect(final.metadata?.modelSelection).toEqual(model);
      } finally {
        network.mockRestore();
      }
    }
  );

  it('rebases an unsent assignment onto the returned empty revision without changing its Run', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    const api =
      await vi.importActual<typeof import('@/service/spaceApi')>(
        '@/service/spaceApi'
      );
    proxyUpdateSpaceProjectMock.mockImplementation(api.proxyUpdateSpaceProject);
    const bodies: any[] = [];
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_url, init) => {
        const body = JSON.parse(init!.body as string);
        bodies.push(body);
        return new Response(
          JSON.stringify({
            id,
            space_id: 'space_test',
            metadata:
              bodies.length === 1
                ? {
                    spaceModelAdmissionRunId: null,
                    spaceModelAdmissionRevision: 'empty-version',
                  }
                : {
                    ...body.metadata,
                    spaceModelAdmissionRevision: body.model_admission_revision,
                  },
          }),
          { headers: { 'content-type': 'application/json' } }
        );
      });
    try {
      await store.setProjectModelAdmission(id, 'candidate', () => {});
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toEqual({
        ...bodies[0],
        expected_model_admission_revision: 'empty-version',
      });
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBe('candidate');
    } finally {
      network.mockRestore();
    }
  });

  it.each([false, true])(
    'retains another owner on a version conflict (manual model=%s)',
    async (manual) => {
      const store = useProjectStore.getState();
      const id = store.createProject('Fresh session');
      const api =
        await vi.importActual<typeof import('@/service/spaceApi')>(
          '@/service/spaceApi'
        );
      proxyUpdateSpaceProjectMock.mockImplementation(
        api.proxyUpdateSpaceProject
      );
      const model = { modelType: 'cloud' as const, cloud_model_type: 'manual' };
      const remote = {
        spaceModelAdmissionRunId: 'unknown-ack-run',
        spaceModelAdmissionRevision: 'other-version',
        ...(manual ? { modelSelection: model } : {}),
      };
      const network = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(
          async () =>
            new Response(
              JSON.stringify({ id, space_id: 'space_test', metadata: remote }),
              { headers: { 'content-type': 'application/json' } }
            )
        );
      try {
        await expect(
          store.setProjectModelAdmission(id, 'candidate', () => {})
        ).rejects.toThrow(/changed/);
        expect(network).toHaveBeenCalledOnce();
        expect(useProjectStore.getState().projects[id].metadata).toMatchObject(
          remote
        );
        if (manual) expect(store.getProjectModel(id)).toEqual(model);
        else {
          await expect(
            store.setProjectModelAdmission(id, 'blind-new-run', () => {})
          ).rejects.toThrow(/changed/);
          expect(network).toHaveBeenCalledOnce();
        }
      } finally {
        network.mockRestore();
      }
    }
  );

  it.each(['old-run', 'new-run'])(
    'refuses to borrow an abandoned proof from another revision for %s',
    async (targetRun) => {
      const store = useProjectStore.getState();
      const id = store.createProject('Fresh session');
      proxyUpdateSpaceProjectMock.mockRejectedValueOnce(
        new Error('Lost receipt response')
      );
      await expect(
        store.setProjectModelAdmission(id, 'old-run')
      ).rejects.toThrow();
      const current = useProjectStore.getState().projects[id];
      const synced = {
        ...current,
        metadata: {
          ...current.metadata,
          spaceModelAdmissionRevision: 'another-accepted-generation',
        },
      };
      useProjectStore.setState({ projects: { [id]: synced } });
      proxyUpdateSpaceProjectMock.mockClear();
      await expect(
        store.setProjectModelAdmission(id, targetRun)
      ).rejects.toThrow(/changed/);
      expect(proxyUpdateSpaceProjectMock).not.toHaveBeenCalled();
      expect(useProjectStore.getState().projects[id]).toBe(synced);
    }
  );

  it('refuses to replace a same-Run generation whose delivery is not known unsent', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    await store.setProjectModelAdmission(id, 'unknown-ack-run');
    const current = useProjectStore.getState().projects[id];
    proxyUpdateSpaceProjectMock.mockClear();
    await expect(
      store.setProjectModelAdmission(id, 'unknown-ack-run')
    ).rejects.toThrow(/changed/);
    expect(proxyUpdateSpaceProjectMock).not.toHaveBeenCalled();
    expect(useProjectStore.getState().projects[id]).toBe(current);
  });

  it.each(['failed-run', 'new-run'])(
    'allows a proven-unsent generation to retry as %s',
    async (targetRun) => {
      const store = useProjectStore.getState();
      const id = store.createProject('Fresh session');
      proxyUpdateSpaceProjectMock.mockRejectedValueOnce(
        new Error('Lost receipt response')
      );
      await expect(
        store.setProjectModelAdmission(id, 'failed-run')
      ).rejects.toThrow();
      const previousRevision =
        useProjectStore.getState().projects[id].metadata!
          .spaceModelAdmissionRevision;
      await store.setProjectModelAdmission(id, targetRun);
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(2);
      expect(proxyUpdateSpaceProjectMock.mock.calls[1][2]).toMatchObject({
        metadata: { spaceModelAdmissionRunId: targetRun },
        expected_model_admission_run_id: 'failed-run',
        expected_model_admission_revision: previousRevision,
      });
      const current = useProjectStore.getState().projects[id].metadata!;
      expect(current.spaceModelAdmissionRunId).toBe(targetRun);
      expect(current.spaceModelAdmissionRevision).not.toBe(previousRevision);
    }
  );

  it('allows a new generation of the same Run after explicit release', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    await store.setProjectModelAdmission(id, 'reused-run');
    const firstRevision =
      useProjectStore.getState().projects[id].metadata!
        .spaceModelAdmissionRevision;
    await store.setProjectModelAdmission(id, null);
    const clearedRevision =
      useProjectStore.getState().projects[id].metadata!
        .spaceModelAdmissionRevision;
    await store.setProjectModelAdmission(id, 'reused-run');
    expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(3);
    expect(proxyUpdateSpaceProjectMock.mock.calls[2][2]).toMatchObject({
      metadata: { spaceModelAdmissionRunId: 'reused-run' },
      expected_model_admission_run_id: null,
      expected_model_admission_revision: clearedRevision,
    });
    const current = useProjectStore.getState().projects[id].metadata!;
    expect(current.spaceModelAdmissionRunId).toBe('reused-run');
    expect(
      new Set([
        firstRevision,
        clearedRevision,
        current.spaceModelAdmissionRevision,
      ]).size
    ).toBe(3);
  });

  it('does not mark another generation abandoned when clearing the same Run ID', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    await store.setProjectModelAdmission(id, 'accepted-run');
    const accepted = useProjectStore.getState().projects[id];
    useProjectStore.setState({
      projects: {
        [id]: {
          ...accepted,
          metadata: {
            ...accepted.metadata,
            spaceModelAdmissionRevision: 'later-generation',
          },
        },
      },
    });
    proxyUpdateSpaceProjectMock.mockRejectedValueOnce(
      new Error('Cleanup failed')
    );
    await expect(store.setProjectModelAdmission(id, null)).rejects.toThrow();
    // Reconcile back to the original unknown-ACK generation. Clearing a later
    // generation must not have converted its old record into an unsent proof.
    useProjectStore.setState({ projects: { [id]: accepted } });
    proxyUpdateSpaceProjectMock.mockClear();
    await expect(
      store.setProjectModelAdmission(id, 'replacement')
    ).rejects.toThrow(/changed/);
    expect(proxyUpdateSpaceProjectMock).not.toHaveBeenCalled();
    expect(useProjectStore.getState().projects[id]).toBe(accepted);
  });

  it('bounds version conflicts and allows cleanup followed by a legitimate same-Session retry', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    const api =
      await vi.importActual<typeof import('@/service/spaceApi')>(
        '@/service/spaceApi'
      );
    proxyUpdateSpaceProjectMock.mockImplementation(api.proxyUpdateSpaceProject);
    let calls = 0;
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_url, init) => {
        const body = JSON.parse(init!.body as string);
        calls++;
        const metadata =
          calls <= 4
            ? {
                spaceModelAdmissionRunId: null,
                spaceModelAdmissionRevision: `empty-${Math.min(calls, 3)}`,
              }
            : {
                ...body.metadata,
                spaceModelAdmissionRevision: body.model_admission_revision,
              };
        return new Response(
          JSON.stringify({ id, space_id: 'space_test', metadata }),
          { headers: { 'content-type': 'application/json' } }
        );
      });
    try {
      await expect(
        store.setProjectModelAdmission(id, 'failed-candidate', () => {})
      ).rejects.toThrow(/changed/);
      expect(calls).toBe(3);
      await store.setProjectModelAdmission(id, null, () => {});
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBeNull();
      await store.setProjectModelAdmission(id, 'retried-candidate', () => {});
      expect(calls).toBe(5);
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBe('retried-candidate');
    } finally {
      network.mockRestore();
    }
  });

  it('refuses a late assignment response after the local owner changes', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    const api =
      await vi.importActual<typeof import('@/service/spaceApi')>(
        '@/service/spaceApi'
      );
    proxyUpdateSpaceProjectMock.mockImplementation(api.proxyUpdateSpaceProject);
    const response = deferred<Response>();
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockReturnValue(response.promise);
    try {
      const assignment = store.setProjectModelAdmission(
        id,
        'obsolete',
        () => {}
      );
      const outcome = assignment.then(
        () => null,
        (error) => error
      );
      await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
      const body = JSON.parse(network.mock.calls[0][1]!.body as string);
      const current = useProjectStore.getState().projects[id];
      useProjectStore.setState({
        projects: {
          [id]: {
            ...current,
            metadata: {
              ...current.metadata,
              spaceModelAdmissionRunId: 'new-owner',
              spaceModelAdmissionRevision: 'new-version',
            },
          },
        },
      });
      response.resolve(
        new Response(
          JSON.stringify({
            id,
            space_id: 'space_test',
            metadata: {
              ...body.metadata,
              spaceModelAdmissionRevision: body.model_admission_revision,
            },
          }),
          { headers: { 'content-type': 'application/json' } }
        )
      );
      expect(await outcome).toBeInstanceOf(Error);
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBe('new-owner');
    } finally {
      network.mockRestore();
    }
  });

  it('does not persist an unowned receipt clear', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    proxyUpdateSpaceProjectMock.mockClear();
    await store.setProjectModelAdmission(id, null);
    expect(proxyUpdateSpaceProjectMock).not.toHaveBeenCalled();
  });

  it('keeps the old cleanup precondition frozen while a new receipt is delivered', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    await store.setProjectModelAdmission(id, 'old-run');
    const api =
      await vi.importActual<typeof import('@/service/spaceApi')>(
        '@/service/spaceApi'
      );
    proxyUpdateSpaceProjectMock.mockImplementation(api.proxyUpdateSpaceProject);
    const oldResponse = deferred<Response>();
    const newResponse = deferred<Response>();
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(oldResponse.promise)
      .mockReturnValueOnce(newResponse.promise);
    try {
      const cleanup = store
        .setProjectModelAdmission(id, null, () => {})
        .then(
          () => null,
          (error) => error
        );
      await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
      const newer = store.setProjectModelAdmission(id, 'new-run', () => {});
      await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(2));
      const [oldUrl, oldInit] = network.mock.calls[0];
      const [newUrl, newInit] = network.mock.calls[1];
      expect(String(oldUrl)).toBe(String(newUrl));
      expect(String(newUrl)).toMatch(/\/model-admission\/transition$/);
      expect(JSON.parse(oldInit!.body as string)).toEqual({
        metadata: { spaceModelAdmissionRunId: null },
        expected_model_admission_run_id: 'old-run',
        expected_model_admission_revision: expect.any(String),
        model_admission_revision: expect.any(String),
      });
      expect(JSON.parse(newInit!.body as string)).toEqual({
        metadata: { spaceModelAdmissionRunId: 'new-run' },
        expected_model_admission_run_id: null,
        expected_model_admission_revision: expect.any(String),
        model_admission_revision: expect.any(String),
      });
      newResponse.resolve(
        new Response(
          JSON.stringify({
            id,
            space_id: 'space_test',
            metadata: {
              spaceModelAdmissionRunId: 'new-run',
              spaceModelAdmissionRevision: JSON.parse(newInit!.body as string)
                .model_admission_revision,
            },
          }),
          { headers: { 'content-type': 'application/json' } }
        )
      );
      await newer;
      oldResponse.resolve(
        new Response('{}', { headers: { 'content-type': 'application/json' } })
      );
      expect(await cleanup).toBeInstanceOf(Error);
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBe('new-run');
    } finally {
      network.mockRestore();
    }
  });

  it('never falls back after an unsupported transition and permits a later supported retry', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject('Fresh session');
    await store.setProjectModelAdmission(id, 'old-run');
    const api =
      await vi.importActual<typeof import('@/service/spaceApi')>(
        '@/service/spaceApi'
      );
    proxyUpdateSpaceProjectMock.mockImplementation(api.proxyUpdateSpaceProject);
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 })
      )
      .mockImplementationOnce(async (_url, init) => {
        const payload = JSON.parse(init!.body as string);
        return new Response(
          JSON.stringify({
            id,
            space_id: 'space_test',
            metadata: {
              ...payload.metadata,
              spaceModelAdmissionRevision: payload.model_admission_revision,
            },
          }),
          { headers: { 'content-type': 'application/json' } }
        );
      });
    try {
      await expect(
        store.setProjectModelAdmission(id, null, () => {})
      ).rejects.toThrow();
      expect(network).toHaveBeenCalledOnce();
      expect(String(network.mock.calls[0][0])).toMatch(
        /\/model-admission\/transition$/
      );
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBeNull();
      await store.setProjectModelAdmission(id, 'new-run', () => {});
      expect(network).toHaveBeenCalledTimes(2);
      expect(JSON.parse(network.mock.calls[1][1]!.body as string)).toEqual({
        metadata: { spaceModelAdmissionRunId: 'new-run' },
        expected_model_admission_run_id: null,
        expected_model_admission_revision: expect.any(String),
        model_admission_revision: expect.any(String),
      });
    } finally {
      network.mockRestore();
    }
  });

  it('keeps newer receipt ownership after an already-delivered cleanup later fails', async () => {
    const store = useProjectStore.getState();
    const id = store.createProject(
      'Fresh session',
      undefined,
      'cleanup-failure'
    );
    await store.setProjectModelAdmission(id, 'old-run');
    const api =
      await vi.importActual<typeof import('@/service/spaceApi')>(
        '@/service/spaceApi'
      );
    proxyUpdateSpaceProjectMock.mockImplementation(api.proxyUpdateSpaceProject);
    const response = deferred<Response>();
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockReturnValue(response.promise);
    try {
      const clearing = store.setProjectModelAdmission(id, null, () => {});
      const outcome = clearing.then(
        () => null,
        (error) => error
      );
      await vi.waitFor(() => expect(network).toHaveBeenCalledOnce());
      const init = network.mock.calls[0][1]!;
      expect(JSON.parse(init.body as string)).toEqual({
        metadata: { spaceModelAdmissionRunId: null },
        expected_model_admission_run_id: 'old-run',
        expected_model_admission_revision: expect.any(String),
        model_admission_revision: expect.any(String),
      });
      const current = useProjectStore.getState().projects[id];
      useProjectStore.setState({
        projects: {
          [id]: {
            ...current,
            metadata: {
              ...current.metadata,
              spaceModelAdmissionRunId: 'new-run',
            },
          },
        },
      });
      response.reject(new Error('Synthetic cleanup delivery failure'));
      expect(await outcome).toBeInstanceOf(Error);
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelAdmissionRunId
      ).toBe('new-run');
      expect(
        useProjectStore.getState().projects[id].metadata
          ?.spaceModelDefaultPending
      ).toBe(true);
    } finally {
      network.mockRestore();
    }
  });

  it('keeps the Space model pending for a locally created Automation across reload before its first Task', async () => {
    const store = useProjectStore.getState();
    const create = (name: string) =>
      store.createProject(name, '', undefined, undefined, undefined, false);
    const id = create('Monthly digest');
    const other = create('Weekly digest');
    const admitted = create('Daily digest');
    const pinned = { modelType: 'cloud', cloud_model_type: 'chosen' };
    // Reload drops the runtime, leaving just this device's saved Space list.
    useProjectStore.setState({ projects: {}, activeProjectId: null });
    const automation = {
      id,
      user_id: '7',
      space_id: 'space_test',
      name: 'Finance digest',
      status: 'active',
      metadata: { createdFrom: 'trigger' },
    };
    proxyFetchSpaceProjectsMock.mockResolvedValueOnce([
      automation,
      {
        ...automation,
        id: other,
        metadata: { ...automation.metadata, modelSelection: pinned },
      },
      {
        ...automation,
        id: admitted,
        metadata: {
          ...automation.metadata,
          spaceModelAdmissionRunId: 'first-run',
        },
      },
      { ...automation, id: 'another-device' },
    ]);

    await useSpaceStore.getState().syncProjectsFromServer('space_test', []);

    const projects = useProjectStore.getState().projects;
    expect(projects[id].name).toBe('Finance digest');
    expect(projects[id].metadata?.spaceModelDefaultPending).toBe(true);
    expect(
      useSpaceStore.getState().getProjectMeta(id)?.metadata
        ?.spaceModelDefaultPending
    ).toBe(true);
    expect(projects[other].metadata?.spaceModelDefaultPending).toBeUndefined();
    expect(store.getProjectModel(other)).toEqual(pinned);
    expect(
      projects[admitted].metadata?.spaceModelDefaultPending
    ).toBeUndefined();
    expect(projects[admitted].metadata?.spaceModelAdmissionRunId).toBe(
      'first-run'
    );
    expect(
      projects['another-device'].metadata?.spaceModelDefaultPending
    ).toBeUndefined();
  });

  it('limits Space default eligibility to fresh Session containers and clears it when pinned', () => {
    const store = useProjectStore.getState();
    const fresh = store.createProject(
      'Fresh session',
      undefined,
      'fresh-model-session'
    );
    expect(
      useProjectStore.getState().projects[fresh].metadata
        ?.spaceModelDefaultPending
    ).toBe(true);
    store.setProjectModel(fresh, {
      modelType: 'cloud',
      cloud_model_type: 'fixture',
    });
    expect(
      useProjectStore.getState().projects[fresh].metadata
        ?.spaceModelDefaultPending
    ).toBe(false);
    expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledWith(
      'space_test',
      fresh,
      {
        metadata: {
          modelSelection: { modelType: 'cloud', cloud_model_type: 'fixture' },
          spaceModelDefaultPending: false,
          spaceModelAdmissionRunId: null,
        },
      },
      { expectedAccountKey: expect.any(String) }
    );
    const restored = store.createProject(
      'Restored session',
      undefined,
      'restored-model-session',
      undefined,
      'existing-history'
    );
    expect(
      useProjectStore.getState().projects[restored].metadata
        ?.spaceModelDefaultPending
    ).toBeUndefined();
    const historical = store.createProject(
      'Historical session',
      undefined,
      'historical-model-session',
      undefined,
      undefined,
      false,
      { createdAt: 1 }
    );
    expect(
      useProjectStore.getState().projects[historical].metadata
        ?.spaceModelDefaultPending
    ).toBeUndefined();
  });

  it.each([true, false])(
    'reconciles a restored pending Session only with durable acceptance (%s)',
    async (accepted) => {
      const id = useProjectStore
        .getState()
        .createProject('Fresh session', undefined, 'lost-admission');
      useProjectStore.getState().setHistoryId(id, 'history-1');
      await useProjectStore
        .getState()
        .setProjectModelAdmission(id, 'accepted-run-1');
      const original = {
        modelType: 'cloud',
        cloud_model_type: 'original',
        model_platform: 'azure',
        model_type: 'gpt-5.5',
      };
      fetchGetMock.mockImplementation(async (url) =>
        url.includes('/session-model')
          ? {
              space_id: 'space_test',
              project_id: id,
              accepted: accepted
                ? { run_id: 'accepted-run-1', selection: original }
                : null,
              restore_pending: false,
            }
          : { runs: [{ run_id: 'accepted-run-1', status: 'pending' }] }
      );
      useProjectStore.setState({ projects: {}, activeProjectId: null });
      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['accepted-run-1'],
          'Existing question',
          id,
          'history-1',
          'Existing session',
          'space_test'
        );
      const restored = useProjectStore.getState().projects[id];
      expect(replayMock).toHaveBeenCalled();
      if (accepted) {
        expect(useProjectStore.getState().getProjectModel(id)).toEqual(
          original
        );
        expect(restored.metadata?.spaceModelDefaultPending).toBe(false);
        expect(restored.metadata?.spaceModelAdmissionRunId).toBeNull();
      } else {
        expect(useProjectStore.getState().getProjectModel(id)).toBeNull();
        expect(restored.metadata?.spaceModelDefaultPending).toBe(true);
        expect(restored.metadata?.spaceModelAdmissionRunId).toBe(
          'accepted-run-1'
        );
      }
    }
  );

  it('disposes the preview shell when its project is removed', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Terminal Project', undefined, 'project_terminal');
    const pageTabs = usePageTabStore.getState();
    pageTabs.setSessionPreviewProject(projectId);
    pageTabs.toggleSessionPreview();
    pageTabs.choosePreviewTabType(
      getSessionPreviewSlice(usePageTabStore.getState()).activeTabId!,
      'terminal'
    );
    const terminal = getSessionPreviewSlice(usePageTabStore.getState()).tabs[0];
    const shellId = terminal.type === 'terminal' ? terminal.shellId : undefined;

    useProjectStore.getState().removeProject(projectId);

    expect(globalThis.electronAPI.terminalDispose).toHaveBeenCalledWith(
      shellId
    );
    expect(
      usePageTabStore.getState().sessionPreviewByProject[projectId]
    ).toBeUndefined();
  });

  it('preserves the event-store instance when replay overwrites the same Project id', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Original', undefined, 'project_same_id');
    const eventStore = getProjectEventStore(projectId);
    const initialIncarnation = eventStore.getIncarnation();
    const listener = vi.fn();
    eventStore.subscribe(listener);

    useProjectStore
      .getState()
      .replayProject(['task-replay'], 'Replay', projectId);

    expect(getProjectEventStore(projectId)).toBe(eventStore);
    expect(eventStore.getIncarnation()).toBe(initialIncarnation + 1);
    expect(listener).toHaveBeenCalled();
  });

  it('appends project runs into the same primary chat store', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Test Project', undefined, 'project_test');
    const initialProject = useProjectStore.getState().projects[projectId];
    const initialChatId = initialProject.activeChatId;

    const firstRun = useProjectStore
      .getState()
      .appendInitChatStore(projectId, 'task_a');
    const secondRun = useProjectStore
      .getState()
      .appendInitChatStore(projectId, 'task_b');

    const project = useProjectStore.getState().projects[projectId];
    expect(Object.keys(project.chatStores)).toEqual([initialChatId]);
    expect(project.activeChatId).toBe(initialChatId);
    expect(firstRun?.chatStore).toBe(secondRun?.chatStore);

    const tasks = firstRun?.chatStore.getState().tasks ?? {};
    expect(tasks.task_a).toBeDefined();
    expect(tasks.task_b).toBeDefined();
    expect(firstRun?.chatStore.getState().activeTaskId).toBe('task_b');
  });

  it('keeps Send now exclusive without changing trigger queue entries', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Queue Project', undefined, 'project_queue');
    const store = useProjectStore.getState();
    store.addQueuedMessage(projectId, 'First', [], 'follow-1');
    store.addQueuedMessage(projectId, 'Second', [], 'follow-2');
    store.addQueuedMessage(
      projectId,
      'Scheduled',
      [],
      'trigger-1',
      'execution-1'
    );

    store.prioritizeQueuedMessage(projectId, 'follow-1');
    store.prioritizeQueuedMessage(projectId, 'follow-2');

    const queued =
      useProjectStore.getState().projects[projectId].queuedMessages;
    expect(queued.map(({ task_id, sendNow }) => [task_id, sendNow])).toEqual([
      ['follow-1', false],
      ['follow-2', true],
      ['trigger-1', undefined],
    ]);
  });

  it('reuses an optimistically seeded follow-up run without erasing it', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Test Project', undefined, 'project_seeded_followup');
    const seeded = useProjectStore
      .getState()
      .appendInitChatStore(projectId, 'run_followup');
    expect(seeded).not.toBeNull();

    seeded?.chatStore.getState().addMessages('run_followup', {
      id: 'followup-message',
      role: 'user',
      content: 'Use the CSV format',
    });
    seeded?.chatStore.getState().setIsPending('run_followup', true);

    const confirmed = useProjectStore
      .getState()
      .appendInitChatStore(projectId, 'run_followup');

    expect(confirmed?.taskId).toBe('run_followup');
    expect(confirmed?.chatStore).toBe(seeded?.chatStore);
    expect(confirmed?.chatStore.getState().tasks.run_followup).toMatchObject({
      isPending: true,
      messages: [
        expect.objectContaining({
          id: 'followup-message',
          content: 'Use the CSV format',
        }),
      ],
    });
    expect(
      Object.keys(confirmed?.chatStore.getState().tasks ?? {}).filter(
        (taskId) => taskId === 'run_followup'
      )
    ).toHaveLength(1);
  });

  it('stores and returns the per-project model selection', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Test Project', undefined, 'project_model_test');

    expect(useProjectStore.getState().getProjectModel(projectId)).toBeNull();

    useProjectStore.getState().setProjectModel(projectId, {
      modelType: 'cloud',
      cloud_model_type: 'model_a',
      model_platform: 'platform_a',
      model_type: 'model_a',
    });

    const selection = useProjectStore.getState().getProjectModel(projectId);
    expect(selection).toEqual({
      modelType: 'cloud',
      cloud_model_type: 'model_a',
      model_platform: 'platform_a',
      model_type: 'model_a',
    });

    // The pin must also reach the persisted space meta so it survives an
    // app restart (the runtime project store is not persisted).
    const meta = useSpaceStore.getState().getProjectMeta(projectId);
    expect(meta?.metadata?.modelSelection).toEqual(selection);
  });

  it('falls back to the space meta when the runtime project is gone', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Test Project', undefined, 'project_meta_fallback');

    useProjectStore.getState().setProjectModel(projectId, {
      modelType: 'custom',
      provider_id: 7,
      model_platform: 'platform_b',
      model_type: 'model_b',
    });

    // Simulate a restart: runtime projects are wiped, space meta persists.
    useProjectStore.setState({ activeProjectId: null, projects: {} });

    const selection = useProjectStore.getState().getProjectModel(projectId);
    expect(selection).toEqual({
      modelType: 'custom',
      provider_id: 7,
      model_platform: 'platform_b',
      model_type: 'model_b',
    });
  });

  it('persists the requested thinking effort per project', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Effort Project', undefined, 'project_effort_test');

    expect(useProjectStore.getState().getProjectThinkingEffort(projectId)).toBe(
      ThinkingEffort.MEDIUM
    );
    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();

    useProjectStore
      .getState()
      .setProjectThinkingEffort(projectId, ThinkingEffort.MAX);

    expect(useProjectStore.getState().getProjectThinkingEffort(projectId)).toBe(
      ThinkingEffort.MAX
    );
    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBe(ThinkingEffort.MAX);
    expect(
      useSpaceStore.getState().getProjectMeta(projectId)?.metadata
        ?.thinkingEffort
    ).toBe(ThinkingEffort.MAX);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);

    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();
    expect(
      useSpaceStore.getState().getProjectMeta(projectId)?.metadata
        ?.thinkingEffort
    ).toBeNull();
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenLastCalledWith(
        'space_test',
        projectId,
        { metadata: { thinkingEffort: null } },
        { expectedAccountKey: expect.any(String) }
      );
    });

    // Runtime state is ephemeral; the persisted null sentinel must continue
    // to mean "inherit the Bundle" after a restart.
    useProjectStore.setState({ activeProjectId: null, projects: {} });
    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();
  });

  it('serializes effort writes and rolls the latest failure back to the confirmed value', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Retry Effort',
        undefined,
        'project_effort_retry',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const firstRequest = deferred<never>();
    const secondRequest = deferred<never>();
    const thirdRequest = deferred<never>();
    proxyUpdateSpaceProjectMock
      .mockImplementationOnce(() => firstRequest.promise)
      .mockImplementationOnce(() => secondRequest.promise)
      .mockImplementationOnce(() => thirdRequest.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    useProjectStore
      .getState()
      .setProjectThinkingEffort(projectId, ThinkingEffort.MAX);
    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);

    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    firstRequest.reject(new Error('first offline'));
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(2);
    });
    secondRequest.reject(new Error('second offline'));
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(3);
    });
    thirdRequest.reject(new Error('third offline'));

    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBe(ThinkingEffort.HIGH);
    });
    expect(
      useSpaceStore.getState().getProjectMeta(projectId)?.metadata
        ?.thinkingEffort
    ).toBe(ThinkingEffort.HIGH);
    expect(
      proxyUpdateSpaceProjectMock.mock.calls.map((call) => call[2])
    ).toEqual([
      { metadata: { thinkingEffort: null } },
      { metadata: { thinkingEffort: ThinkingEffort.MAX } },
      { metadata: { thinkingEffort: null } },
    ]);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);

    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(4);
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBeUndefined();
    });
  });

  it('preserves the latest effort through server hydration and PATCH success', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Hydrated Effort',
        undefined,
        'project_effort_hydration_success',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const request = deferred<Record<string, never>>();
    proxyUpdateSpaceProjectMock.mockImplementationOnce(() => request.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });

    useProjectStore.getState().upsertProjectsFromServer([
      {
        id: projectId,
        user_id: 'user_test',
        space_id: 'space_test',
        name: 'Hydrated Effort',
        status: 'active',
        metadata: { thinkingEffort: ThinkingEffort.HIGH },
      },
    ]);
    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();

    request.resolve({});

    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBeUndefined();
      expect(
        useSpaceStore.getState().getProjectMeta(projectId)?.metadata
          ?.thinkingEffort
      ).toBeNull();
    });
  });

  it('rejects a hydration snapshot older than an acknowledged effort write', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Acknowledged Effort',
        undefined,
        'project_effort_acknowledged',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const request = deferred<{ updated_at: string }>();
    proxyUpdateSpaceProjectMock.mockImplementationOnce(() => request.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    request.resolve({ updated_at: '2026-08-27T14:00:02.000Z' });
    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBeUndefined();
    });

    useProjectStore.getState().upsertProjectsFromServer([
      {
        id: projectId,
        user_id: 'user_test',
        space_id: 'space_test',
        name: 'Acknowledged Effort',
        status: 'active',
        metadata: { thinkingEffort: ThinkingEffort.HIGH },
        updated_at: '2026-08-27T14:00:01.000Z',
      },
    ]);

    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();
    expect(
      useSpaceStore.getState().getProjectMeta(projectId)?.metadata
        ?.thinkingEffort
    ).toBeNull();

    useProjectStore.getState().upsertProjectsFromServer([
      {
        id: projectId,
        user_id: 'user_test',
        space_id: 'space_test',
        name: 'Acknowledged Effort',
        status: 'active',
        metadata: { thinkingEffort: null },
        updated_at: '2026-08-27T14:00:02.000Z',
      },
    ]);

    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();
  });

  it('uses hydrated effort as the rollback baseline for queued failures', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Hydrated Rollback',
        undefined,
        'project_effort_hydration_failure',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const firstRequest = deferred<never>();
    const secondRequest = deferred<never>();
    proxyUpdateSpaceProjectMock
      .mockImplementationOnce(() => firstRequest.promise)
      .mockImplementationOnce(() => secondRequest.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    useProjectStore.getState().upsertProjectsFromServer([
      {
        id: projectId,
        user_id: 'user_test',
        space_id: 'space_test',
        name: 'Hydrated Rollback',
        status: 'active',
        metadata: { thinkingEffort: ThinkingEffort.MEDIUM },
      },
    ]);
    useProjectStore
      .getState()
      .setProjectThinkingEffort(projectId, ThinkingEffort.MAX);

    firstRequest.reject(new Error('first offline'));
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(2);
    });
    secondRequest.reject(new Error('second offline'));

    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBe(ThinkingEffort.MEDIUM);
      expect(
        useSpaceStore.getState().getProjectMeta(projectId)?.metadata
          ?.thinkingEffort
      ).toBe(ThinkingEffort.MEDIUM);
    });
  });

  it('rolls a failed effort write back through Space after runtime eviction', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Evicted Effort',
        undefined,
        'project_effort_evicted',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const request = deferred<never>();
    proxyUpdateSpaceProjectMock.mockImplementationOnce(() => request.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    useProjectStore.getState()._evictProjectRuntime(projectId);
    expect(useProjectStore.getState().projects[projectId]).toBeUndefined();
    expect(
      useSpaceStore.getState().getProjectMeta(projectId)?.metadata
        ?.thinkingEffort
    ).toBeNull();

    request.reject(new Error('offline'));

    await vi.waitFor(() => {
      expect(
        useSpaceStore.getState().getProjectMeta(projectId)?.metadata
          ?.thinkingEffort
      ).toBe(ThinkingEffort.HIGH);
    });
    useProjectStore.getState().setActiveProject(projectId);
    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBe(ThinkingEffort.HIGH);
  });

  it('reconciles a failed effort write after same-id runtime recreation', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Original Effort',
        undefined,
        'project_effort_recreated_failure',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const request = deferred<never>();
    proxyUpdateSpaceProjectMock.mockImplementationOnce(() => request.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    useProjectStore
      .getState()
      .removeProject(projectId, { preserveEventStore: true });
    useProjectStore
      .getState()
      .createProject(
        'Recreated Effort',
        undefined,
        projectId,
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: null } }
      );

    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();

    request.reject(new Error('offline'));

    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBe(ThinkingEffort.HIGH);
      expect(
        useSpaceStore.getState().getProjectMeta(projectId)?.metadata
          ?.thinkingEffort
      ).toBe(ThinkingEffort.HIGH);
    });
  });

  it('reconciles a failed effort write after server hydration restores the runtime', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Hydrated Recreation',
        undefined,
        'project_effort_hydrated_recreation',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const request = deferred<never>();
    proxyUpdateSpaceProjectMock.mockImplementationOnce(() => request.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    useProjectStore
      .getState()
      .removeProject(projectId, { preserveEventStore: true });
    useProjectStore.getState().upsertProjectsFromServer([
      {
        id: projectId,
        user_id: 'user_test',
        space_id: 'space_test',
        name: 'Hydrated Recreation',
        status: 'active',
        metadata: { thinkingEffort: ThinkingEffort.HIGH },
      },
    ]);

    expect(
      useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
    ).toBeUndefined();

    request.reject(new Error('offline'));

    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBe(ThinkingEffort.HIGH);
      expect(
        useSpaceStore.getState().getProjectMeta(projectId)?.metadata
          ?.thinkingEffort
      ).toBe(ThinkingEffort.HIGH);
    });
  });

  it('keeps remove-and-recreate effort writes on one serialized queue', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject(
        'Original Effort',
        undefined,
        'project_effort_recreated',
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: ThinkingEffort.HIGH } }
      );
    const firstRequest = deferred<Record<string, never>>();
    const secondRequest = deferred<Record<string, never>>();
    proxyUpdateSpaceProjectMock
      .mockImplementationOnce(() => firstRequest.promise)
      .mockImplementationOnce(() => secondRequest.promise);

    useProjectStore.getState().setProjectThinkingEffort(projectId, undefined);
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);
    });
    useProjectStore
      .getState()
      .removeProject(projectId, { preserveEventStore: true });
    useProjectStore
      .getState()
      .createProject(
        'Recreated Effort',
        undefined,
        projectId,
        undefined,
        undefined,
        true,
        { metadata: { thinkingEffort: null } }
      );
    useProjectStore
      .getState()
      .setProjectThinkingEffort(projectId, ThinkingEffort.MAX);
    expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(1);

    firstRequest.reject(new Error('default offline'));
    await vi.waitFor(() => {
      expect(proxyUpdateSpaceProjectMock).toHaveBeenCalledTimes(2);
    });
    secondRequest.reject(new Error('max offline'));

    await vi.waitFor(() => {
      expect(
        useProjectStore.getState().getProjectThinkingEffortOverride(projectId)
      ).toBe(ThinkingEffort.HIGH);
      expect(
        useSpaceStore.getState().getProjectMeta(projectId)?.metadata
          ?.thinkingEffort
      ).toBe(ThinkingEffort.HIGH);
    });
  });

  it('keeps a composer thinking-effort draft for Workspace and New session', () => {
    expect(
      useProjectStore.getState().getComposerThinkingEffort()
    ).toBeUndefined();

    useProjectStore.getState().setComposerThinkingEffort(ThinkingEffort.MEDIUM);

    expect(useProjectStore.getState().getComposerThinkingEffort()).toBe(
      ThinkingEffort.MEDIUM
    );

    useProjectStore.getState().setComposerThinkingEffort(ThinkingEffort.HIGH);

    expect(useProjectStore.getState().getComposerThinkingEffort()).toBe(
      ThinkingEffort.HIGH
    );
    expect(useProjectStore.getState().composerThinkingEffort).toBe(
      ThinkingEffort.HIGH
    );

    useProjectStore.getState().setComposerThinkingEffort(undefined);

    expect(
      useProjectStore.getState().getComposerThinkingEffort()
    ).toBeUndefined();
  });

  it('normalizes persisted legacy thinking effort aliases', () => {
    expect(normalizeThinkingEffort('light')).toBe(ThinkingEffort.LOW);
    expect(normalizeThinkingEffort('extra_high')).toBe(ThinkingEffort.XHIGH);
    expect(normalizeThinkingEffort('ultra')).toBe(ThinkingEffort.MAX);
    expect(normalizeThinkingEffort('unsupported')).toBe(ThinkingEffort.MEDIUM);
  });

  it('keeps a stale runtime while any pane still renders the Session', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Visible Session', undefined, 'visible-session');
    useProjectStore.setState({ staleProjectIds: new Set([projectId]) });
    const releaseFirst = retainSessionPane(projectId);
    const releaseSecond = retainSessionPane(projectId);
    try {
      useProjectStore.getState()._evictStaleOnTransition('another-session');
      releaseFirst();
      useProjectStore.getState()._evictStaleOnTransition('another-session');
      expect(useProjectStore.getState().projects[projectId]).toBeDefined();
      expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
    } finally {
      releaseSecond();
    }
  });

  it('keeps stale project runtime while one of its tasks has an active SSE stream', () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Stale Project', undefined, 'project_stale_live');

    useProjectStore.getState().appendInitChatStore(projectId, 'task_live');
    useProjectStore.setState({
      staleProjectIds: new Set([projectId]),
    });
    hasActiveSSEConnectionMock.mockImplementation((taskIds: string[]) =>
      taskIds.includes('task_live')
    );

    useProjectStore.getState()._evictStaleOnTransition('project_next');

    expect(useProjectStore.getState().projects[projectId]).toBeDefined();
    expect(useProjectStore.getState().staleProjectIds.has(projectId)).toBe(
      true
    );
    expect(hasActiveSSEConnectionMock).toHaveBeenCalledWith(
      expect.arrayContaining(['task_live'])
    );
    expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
  });

  it('closes an idle SSE before evicting a stale project runtime', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Stale Project', undefined, 'project_stale_safe');
    const nextProjectId = useProjectStore
      .getState()
      .createProject(
        'Next Project',
        undefined,
        'project_stale_safe_next',
        undefined,
        undefined,
        false
      );

    useProjectStore.getState().appendInitChatStore(projectId, 'task_finished');
    useProjectStore.setState({
      staleProjectIds: new Set([projectId]),
    });
    hasActiveSSEConnectionMock.mockReturnValue(false);
    closeIdleSSEConnectionsForTasksMock.mockImplementation(() => {
      expect(useProjectStore.getState().projects[projectId]).toBeDefined();
    });

    useProjectStore.getState().setActiveProject(nextProjectId);

    expect(useProjectStore.getState().projects[projectId]).toBeDefined();
    await vi.waitFor(() =>
      expect(useProjectStore.getState().projects[projectId]).toBeUndefined()
    );
    expect(useProjectStore.getState().staleProjectIds.has(projectId)).toBe(
      false
    );
    expect(useSpaceStore.getState().getProjectMeta(projectId)).toBeDefined();
    expect(hasActiveSSEConnectionMock).toHaveBeenCalledWith(
      expect.arrayContaining(['task_finished'])
    );
    expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
      expect.arrayContaining(['task_finished'])
    );
  });

  it.each([true, false])(
    'waits for the display tail before retirement or eviction when consumer_alive is %s',
    async (consumerAlive) => {
      const projectId = useProjectStore
        .getState()
        .createProject('Stale', undefined, 'stale_display');
      const nextId = useProjectStore
        .getState()
        .createProject(
          'Next',
          undefined,
          'stale_display_next',
          undefined,
          undefined,
          false
        );
      useProjectStore
        .getState()
        .appendInitChatStore(projectId, 'completed-run');
      useProjectStore.setState({ staleProjectIds: new Set([projectId]) });
      fetchGetMock.mockResolvedValue({
        status: 'done',
        run_id: 'completed-run',
        consumer_alive: consumerAlive,
      });
      const display = deferred<void>();
      waitForIdleSSEDisplayTailMock.mockReturnValueOnce(display.promise);

      useProjectStore.getState().setActiveProject(nextId);
      await vi.waitFor(() =>
        expect(waitForIdleSSEDisplayTailMock).toHaveBeenCalledOnce()
      );
      expect(fetchPostMock).not.toHaveBeenCalled();
      expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
      expect(useProjectStore.getState().projects[projectId]).toBeDefined();
      display.resolve();
      await waitForPendingStaleRuntimeEviction(projectId);
      expect(fetchPostMock).toHaveBeenCalledTimes(consumerAlive ? 1 : 0);
      expect(useProjectStore.getState().projects[projectId]).toBeUndefined();
    }
  );

  it.each([
    'reactivated',
    'logical active',
    'pending admission',
    'replaced Run',
  ])(
    'does not retire or evict a Project that became %s during display drain',
    async (change) => {
      const projectId = useProjectStore
        .getState()
        .createProject('Stale', undefined, 'stale_display_changed');
      const nextId = useProjectStore
        .getState()
        .createProject(
          'Next',
          undefined,
          'stale_display_changed_next',
          undefined,
          undefined,
          false
        );
      const appended = useProjectStore
        .getState()
        .appendInitChatStore(projectId, 'completed-run')!;
      useProjectStore.setState({ staleProjectIds: new Set([projectId]) });
      fetchGetMock.mockResolvedValue({
        status: 'done',
        run_id: 'completed-run',
        consumer_alive: true,
      });
      const display = deferred<void>();
      waitForIdleSSEDisplayTailMock.mockReturnValueOnce(display.promise);
      useProjectStore.getState().setActiveProject(nextId);
      await vi.waitFor(() =>
        expect(waitForIdleSSEDisplayTailMock).toHaveBeenCalledOnce()
      );
      if (change === 'reactivated')
        useProjectStore.getState().setActiveProject(projectId);
      if (change === 'logical active')
        hasActiveSSEConnectionMock.mockReturnValue(true);
      if (change === 'pending admission')
        appended.chatStore.getState().setIsPending('completed-run', true);
      if (change === 'replaced Run')
        useProjectStore.getState().appendInitChatStore(projectId, 'new-run');
      display.resolve();
      await waitForPendingStaleRuntimeEviction(projectId);
      expect(fetchPostMock).not.toHaveBeenCalled();
      expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
      expect(useProjectStore.getState().projects[projectId]).toBeDefined();
    }
  );

  it('retires a backend consumer after its renderer transport is gone', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Stale Project', undefined, 'project_stale_backend');
    const nextProjectId = useProjectStore
      .getState()
      .createProject(
        'Next Project',
        undefined,
        'project_next',
        undefined,
        undefined,
        false
      );

    useProjectStore.getState().appendInitChatStore(projectId, 'task_finished');
    useProjectStore.setState({
      staleProjectIds: new Set([projectId]),
    });
    fetchGetMock.mockResolvedValue({
      status: 'done',
      run_id: 'task_finished',
      consumer_alive: true,
      subscriber_count: 1,
    });
    const retirement = deferred<{
      retired: boolean;
      consumer_alive: boolean;
    }>();
    fetchPostMock.mockReturnValue(retirement.promise);

    useProjectStore.getState().setActiveProject(nextProjectId);

    expect(useProjectStore.getState().projects[projectId]).toBeDefined();
    expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
    retirement.resolve({ retired: true, consumer_alive: false });

    await vi.waitFor(() =>
      expect(useProjectStore.getState().projects[projectId]).toBeUndefined()
    );
    expect(fetchPostMock).toHaveBeenCalledWith(
      '/chat/project_stale_backend/runtime/retire-idle',
      { run_id: 'task_finished' }
    );
    expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
      expect.arrayContaining(['task_finished'])
    );
  });

  it('lets a reactivated Project wait for an older stale retirement', async () => {
    const projectId = useProjectStore
      .getState()
      .createProject('Stale Project', undefined, 'project_reactivated');
    const nextProjectId = useProjectStore
      .getState()
      .createProject(
        'Next Project',
        undefined,
        'project_reactivated_next',
        undefined,
        undefined,
        false
      );

    useProjectStore.getState().appendInitChatStore(projectId, 'run_finished');
    useProjectStore.setState({ staleProjectIds: new Set([projectId]) });
    fetchGetMock.mockResolvedValue({
      status: 'done',
      run_id: 'run_finished',
      consumer_alive: true,
    });
    const retirement = deferred<{
      retired: boolean;
      consumer_alive: boolean;
    }>();
    fetchPostMock.mockReturnValue(retirement.promise);

    useProjectStore.getState().setActiveProject(nextProjectId);
    await vi.waitFor(() => expect(fetchPostMock).toHaveBeenCalledTimes(1));
    useProjectStore.getState().setActiveProject(projectId);

    let waitFinished = false;
    const admissionBarrier = waitForPendingStaleRuntimeEviction(projectId).then(
      () => {
        waitFinished = true;
      }
    );
    await Promise.resolve();
    expect(waitFinished).toBe(false);

    retirement.resolve({ retired: true, consumer_alive: false });
    await admissionBarrier;

    expect(useProjectStore.getState().activeProjectId).toBe(projectId);
    expect(useProjectStore.getState().projects[projectId]).toBeDefined();
    expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
  });

  it('retries an older stale runtime on a later Project transition', async () => {
    const staleProjectId = useProjectStore
      .getState()
      .createProject('Stale Project', undefined, 'project_stale_retry');
    const nextProjectId = useProjectStore
      .getState()
      .createProject(
        'Next Project',
        undefined,
        'project_stale_retry_next',
        undefined,
        undefined,
        false
      );
    const laterProjectId = useProjectStore
      .getState()
      .createProject(
        'Later Project',
        undefined,
        'project_stale_retry_later',
        undefined,
        undefined,
        false
      );

    useProjectStore
      .getState()
      .appendInitChatStore(staleProjectId, 'task_finished');
    useProjectStore.setState({
      staleProjectIds: new Set([staleProjectId]),
    });
    fetchGetMock
      .mockRejectedValueOnce(new Error('runtime status temporarily offline'))
      .mockResolvedValue({
        status: 'done',
        run_id: 'task_finished',
        consumer_alive: false,
      });

    useProjectStore.getState().setActiveProject(nextProjectId);

    await vi.waitFor(() => expect(fetchGetMock).toHaveBeenCalledTimes(1));
    expect(useProjectStore.getState().projects[staleProjectId]).toBeDefined();
    expect(useProjectStore.getState().staleProjectIds.has(staleProjectId)).toBe(
      true
    );

    // The old Project is not reopened. A later unrelated transition sweeps
    // all inactive stale runtimes and retries the failed status request.
    useProjectStore.getState().setActiveProject(laterProjectId);

    await vi.waitFor(() =>
      expect(
        useProjectStore.getState().projects[staleProjectId]
      ).toBeUndefined()
    );
    expect(fetchGetMock).toHaveBeenCalledTimes(2);
    expect(useProjectStore.getState().activeProjectId).toBe(laterProjectId);
    expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
      expect.arrayContaining(['task_finished'])
    );
  });

  describe('idle stream reclaim', () => {
    const finishedSession = (projectId: string) => {
      const runId = `${projectId}-run`;
      useProjectStore
        .getState()
        .createProject('Finished', undefined, projectId);
      const { chatStore } = useProjectStore
        .getState()
        .appendInitChatStore(projectId, runId)!;
      chatStore.getState().addMessages(runId, {
        id: `${runId}-prompt`,
        role: 'user',
        content: 'Build the report',
      });
      chatStore.getState().setStatus(runId, ChatTaskStatus.FINISHED);
      // The window still holds this finished Run's idle `/chat` stream.
      hasSSETransportForTasksMock.mockImplementation((taskIds: string[]) =>
        taskIds.includes(runId)
      );
      const nextProjectId = useProjectStore
        .getState()
        .createProject(
          'Next',
          undefined,
          `${projectId}-next`,
          undefined,
          undefined,
          false
        );
      return { chatStore, runId, nextProjectId };
    };
    const settle = async () => {
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
    };

    it('releases the idle stream of a finished Session after its display drains', async () => {
      const { runId, nextProjectId } = finishedSession('reclaim_finished');
      const display = deferred<void>();
      waitForIdleSSEDisplayTailMock.mockReturnValueOnce(display.promise);

      useProjectStore.getState().setActiveProject(nextProjectId);

      expect(waitForIdleSSEDisplayTailMock).toHaveBeenCalledWith(
        expect.arrayContaining([runId])
      );
      await settle();
      expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();

      display.resolve();
      await vi.waitFor(() =>
        expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
          expect.arrayContaining([runId]),
          { keepRelayed: true }
        )
      );
      // Only the stream goes away: the Session stays loaded, and Brain's idle
      // consumer is left for the next follow-up admission to retire.
      expect(
        useProjectStore.getState().projects.reclaim_finished
      ).toBeDefined();
      expect(fetchPostMock).not.toHaveBeenCalled();
      expect(fetchGetMock).not.toHaveBeenCalledWith(
        '/chat/reclaim_finished/status'
      );
    });

    it('keeps relayed idle streams while they fit the budget', async () => {
      const { runId, nextProjectId } = finishedSession('reclaim_relayed');
      countIdleRelayedSSEConnectionsMock.mockReturnValue(15);

      useProjectStore.getState().setActiveProject(nextProjectId);

      expect(hasSSETransportForTasksMock).toHaveBeenCalledWith(
        expect.arrayContaining([runId]),
        { keepRelayed: true }
      );
      await vi.waitFor(() =>
        expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
          expect.arrayContaining([runId]),
          { keepRelayed: true }
        )
      );
    });

    it('releases relayed idle streams past the budget', async () => {
      const { runId, nextProjectId } = finishedSession('reclaim_over_budget');
      countIdleRelayedSSEConnectionsMock.mockReturnValue(16);

      useProjectStore.getState().setActiveProject(nextProjectId);

      await vi.waitFor(() =>
        expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
          expect.arrayContaining([runId]),
          { keepRelayed: false }
        )
      );
    });

    it.each([
      'a running Run',
      'a logically active stream',
      'a pending admission',
      'a queued follow-up',
      'a follow-up awaiting confirmation',
      'a question waiting for an answer',
      'a Run waiting for approval',
      'a pending approval request',
    ])('keeps the stream of a Session with %s', async (work) => {
      const { chatStore, runId, nextProjectId } =
        finishedSession('reclaim_busy');
      const state = chatStore.getState();
      if (work === 'a running Run')
        state.setStatus(runId, ChatTaskStatus.RUNNING);
      if (work === 'a logically active stream')
        hasActiveSSEConnectionMock.mockReturnValue(true);
      if (work === 'a pending admission') state.setIsPending(runId, true);
      if (work === 'a queued follow-up')
        useProjectStore.getState().restoreQueuedMessage('reclaim_busy', {
          task_id: 'queued-follow-up',
          content: 'Then summarize it',
          timestamp: 1,
          attaches: [],
        });
      if (work === 'a follow-up awaiting confirmation')
        state.setNextTaskId('warm-follow-up');
      if (work === 'a question waiting for an answer')
        state.setActiveAsk(runId, 'developer_agent');
      if (work === 'a Run waiting for approval')
        runProjectionStore.upsertRunSummaries('reclaim_busy', [
          {
            project_id: 'reclaim_busy',
            run_id: 'approval-run',
            status: 'waiting_for_user',
            version: 2,
            origin: 'local',
            updated_at: 2,
          },
        ]);
      if (work === 'a pending approval request') {
        const eventStore = getProjectEventStore('reclaim_busy');
        eventStore.enqueue(
          normalizeLocalRunEvent(
            {
              schema_version: 1,
              event_id: 'approval-requested-1',
              project_id: 'reclaim_busy',
              run_id: 'approval-run',
              run_sequence: 1,
              run_version: 1,
              event_type: 'approval.requested',
              payload: {
                interaction_id: 'approval-1',
                interaction_type: 'approval',
              },
              created_at: 1,
            },
            'reclaim_busy'
          )
        );
        eventStore.flushNow();
        expect(
          selectPendingHumanControlCount(eventStore.getSnapshot().control)
        ).toBe(1);
      }

      useProjectStore.getState().setActiveProject(nextProjectId);
      await settle();

      expect(waitForIdleSSEDisplayTailMock).not.toHaveBeenCalled();
      expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
    });

    it.each(['returns to it', 'starts new work in it'])(
      'keeps the stream when the user %s before the display drains',
      async (change) => {
        const { chatStore, runId, nextProjectId } =
          finishedSession('reclaim_changed');
        const display = deferred<void>();
        waitForIdleSSEDisplayTailMock.mockReturnValueOnce(display.promise);
        useProjectStore.getState().setActiveProject(nextProjectId);
        expect(waitForIdleSSEDisplayTailMock).toHaveBeenCalledOnce();

        if (change === 'returns to it')
          useProjectStore.getState().setActiveProject('reclaim_changed');
        else chatStore.getState().setIsPending(runId, true);
        display.resolve();
        await settle();

        expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
      }
    );

    it('releases a background Session when its Run finishes there', async () => {
      const { runId, nextProjectId } = finishedSession('reclaim_background');
      useProjectStore.setState({ activeProjectId: nextProjectId });

      useProjectStore
        .getState()
        .reclaimIdleStreams(nextProjectId, ['reclaim_background']);
      await vi.waitFor(() =>
        expect(closeIdleSSEConnectionsForTasksMock).toHaveBeenCalledWith(
          expect.arrayContaining([runId]),
          { keepRelayed: true }
        )
      );

      closeIdleSSEConnectionsForTasksMock.mockClear();
      useProjectStore.setState({ activeProjectId: 'reclaim_background' });
      useProjectStore
        .getState()
        .reclaimIdleStreams('reclaim_background', ['reclaim_background']);
      await settle();
      expect(closeIdleSSEConnectionsForTasksMock).not.toHaveBeenCalled();
    });
  });

  it('replays stale cached history during the same project open', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: 1,
        cachedAt: 100,
        serverUpdatedAt: 100,
        taskIds: ['task_stale'],
        tasks: {
          task_stale: {
            taskState: {
              status: 'running',
              messages: [],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_stale'],
          'long-running prompt',
          'project_stale_cache',
          'history_stale',
          'Stale cache project',
          'space_test',
          { task_stale: 'long-running prompt' },
          200
        );

      expect(deleteCachedProjectMock).toHaveBeenCalledWith({
        userId: 10,
        projectId: 'project_stale_cache',
      });
      expect(replayMock).toHaveBeenCalledWith(
        'task_stale',
        'long-running prompt',
        0,
        'project_stale_cache'
      );
      expect(
        useProjectStore.getState().staleProjectIds.has('project_stale_cache')
      ).toBe(false);
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('does not let a stale sidebar history request steal the active Project', async () => {
    const activeProjectId = useProjectStore
      .getState()
      .createProject('Current Project', undefined, 'project_current');

    await useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_old'],
        'old prompt',
        'project_old',
        'history_old',
        'Old Project',
        'space_test',
        { task_old: 'old prompt' },
        null,
        { requireActiveSelection: true }
      );

    expect(useProjectStore.getState().activeProjectId).toBe(activeProjectId);
    expect(useProjectStore.getState().projects.project_old).toBeUndefined();
    expect(fetchGetMock).not.toHaveBeenCalled();
    expect(replayMock).not.toHaveBeenCalled();
  });

  it('does not block cloud history on a busy local RunJournal read', async () => {
    vi.useFakeTimers();
    try {
      fetchGetMock.mockReturnValueOnce(new Promise(() => undefined));

      const load = useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_cloud'],
          'restored cloud prompt',
          'project_cloud',
          'history_cloud',
          'Cloud history project',
          'space_test',
          { task_cloud: 'restored cloud prompt' },
          null
        );

      await vi.advanceTimersByTimeAsync(2_000);
      await load;

      expect(replayMock).toHaveBeenCalledWith(
        'task_cloud',
        'restored cloud prompt',
        0,
        'project_cloud'
      );
      expect(
        useProjectStore.getState().historyLoadingProjectIds.project_cloud
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a cancelled history shell instead of treating it as loaded', async () => {
    let resolveRuns: ((value: { runs: never[] }) => void) | undefined;
    fetchGetMock.mockImplementationOnce(
      () =>
        new Promise<{ runs: never[] }>((resolve) => {
          resolveRuns = resolve;
        })
    );

    const firstLoad = useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_retry'],
        'retry prompt',
        'project_retry',
        'history_retry',
        'Retry Project',
        'space_test'
      );
    await vi.waitFor(() => expect(resolveRuns).toBeDefined());

    await useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_retry'],
        'retry prompt',
        'project_retry',
        'history_retry',
        'Retry Project',
        'space_test'
      );
    expect(fetchGetMock).toHaveBeenCalledTimes(1);

    useProjectStore
      .getState()
      .createProject('Other Project', undefined, 'project_other');
    resolveRuns?.({ runs: [] });
    await firstLoad;

    expect(
      useProjectStore.getState().historyLoadIncompleteProjectIds.project_retry
    ).toBe(true);
    expect(
      useProjectStore.getState().peekActiveChatStore('project_retry')
    ).toBeDefined();

    replayMock.mockImplementationOnce(async (taskId: string) => {
      const project = useProjectStore.getState().projects.project_retry;
      const chatStore = project.chatStores[project.activeChatId!];
      chatStore.getState().create(taskId, 'replay');
      chatStore.getState().addMessages(taskId, {
        id: 'retry-user-message',
        role: 'user',
        content: 'retry prompt',
      });
    });

    await useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_retry'],
        'retry prompt',
        'project_retry',
        'history_retry',
        'Retry Project',
        'space_test'
      );

    expect(
      useProjectStore.getState().historyLoadIncompleteProjectIds.project_retry
    ).toBeUndefined();
    expect(replayMock).toHaveBeenCalledWith(
      'task_retry',
      'retry prompt',
      0,
      'project_retry'
    );
  });

  it('replays canonical local Run history when its cache anchor is stale', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_local',
            status: 'completed',
            created_at: 100,
            updated_at: 300,
            total_attempt_elapsed_ms: 613_328,
          },
        ],
      });
      replayMock.mockImplementationOnce(async (taskId: string) => {
        const project = useProjectStore.getState().projects.project_local;
        const chatStore = project.chatStores[project.activeChatId];
        chatStore.getState().create(taskId, 'replay');
        chatStore.getState().addMessages(taskId, {
          id: 'user-1',
          role: 'user',
          content: 'long-running prompt',
        });
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: 2,
        cachedAt: 200,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 250,
        taskIds: ['task_local'],
        tasks: {
          task_local: {
            taskState: {
              status: 'running',
              messages: [],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_local'],
          'long-running prompt',
          'project_local',
          'history_local',
          'Local canonical project',
          'space_test',
          { task_local: 'long-running prompt' },
          200
        );

      expect(fetchGetMock).toHaveBeenCalledWith(
        '/runs',
        {
          project_id: 'project_local',
          limit: 100,
        },
        undefined,
        {
          signal: expect.any(AbortSignal),
          expectedAccountKey: getAccountEnvironmentKey(getAuthStore()),
        }
      );
      expect(getCachedProjectMock).toHaveBeenCalledWith({
        userId: 10,
        projectId: 'project_local',
      });
      expect(deleteCachedProjectMock).toHaveBeenCalledWith({
        userId: 10,
        projectId: 'project_local',
      });
      expect(replayMock).toHaveBeenCalledWith(
        'task_local',
        'long-running prompt',
        0,
        'project_local',
        'local_durable',
        { detachAfterCatchUp: false }
      );
      const project = useProjectStore.getState().projects.project_local;
      const task =
        project.chatStores[project.activeChatId].getState().tasks.task_local;
      expect(task.elapsed).toBe(613_328);
      expect(task.durableRunStatus).toBe('completed');
      expect(putCachedProjectMock).toHaveBeenCalledWith(
        { userId: 10, projectId: 'project_local' },
        expect.objectContaining({
          serverUpdatedAt: 200,
          localCanonicalUpdatedAt: 300,
          taskIds: ['task_local'],
        })
      );
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('continues a running durable replay from its canonical attempt duration', async () => {
    fetchGetMock.mockResolvedValue({
      runs: [
        {
          run_id: 'task_running',
          status: 'running',
          created_at: 100,
          updated_at: 300,
          total_attempt_elapsed_ms: 1_908_000,
        },
      ],
    });
    let releaseReplay: (() => void) | undefined;
    replayMock.mockImplementationOnce((taskId: string) => {
      const project = useProjectStore.getState().projects.project_running;
      const chatStore = project.chatStores[project.activeChatId];
      const chatState = chatStore.getState();
      chatState.create(taskId, 'replay');
      chatState.setStatus(taskId, 'running');
      // Mirror the replay TODO reducer that previously restarted the clock.
      chatState.setTaskTime(taskId, Date.now());
      return new Promise<void>((resolve) => {
        releaseReplay = resolve;
      });
    });

    const beforeLoad = Date.now();
    const loadPromise = useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_running'],
        'long-running prompt',
        'project_running',
        'history_running',
        'Running project',
        'space_test',
        { task_running: 'long-running prompt' },
        200
      );

    await vi.waitFor(() => expect(releaseReplay).toBeDefined());
    const project = useProjectStore.getState().projects.project_running;
    const chatState = project.chatStores[project.activeChatId].getState();
    const task = chatState.tasks.task_running;
    expect(task.elapsed).toBe(1_908_000);
    expect(task.taskTime).toBeGreaterThanOrEqual(beforeLoad);
    expect(task.taskTime).toBeLessThanOrEqual(Date.now());
    const [hours, minutes, seconds] = chatState
      .getFormattedTaskTime('task_running')
      .split(':')
      .map(Number);
    expect(hours * 3600 + minutes * 60 + seconds).toBeGreaterThanOrEqual(1_908);
    expect(replayMock).toHaveBeenCalledWith(
      'task_running',
      'long-running prompt',
      0,
      'project_running',
      'local_durable',
      { detachAfterCatchUp: true }
    );

    releaseReplay?.();
    await loadPromise;
  });

  it('replays a schema-10 input-history cache despite matching server and local freshness', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    const oldCache = {
      schemaVersion: 10,
      cachedAt: 400,
      serverUpdatedAt: 200,
      localCanonicalUpdatedAt: 300,
      taskIds: ['cached-input-run'],
      tasks: {
        'cached-input-run': {
          taskState: {
            status: 'finished',
            durableRunStatus: 'completed',
            messages: [
              { id: 'cached-reply', role: 'user', content: 'report.csv' },
              { id: 'cached-mirror', role: 'user', content: 'report.csv' },
              {
                id: 'cached-final',
                role: 'agent',
                content: 'Old cached final',
              },
            ],
            taskInfo: [],
            taskRunning: [],
            taskAssigning: [],
          },
        },
      },
    };
    const request = <T>(result: T): IDBRequest<T> => {
      const value = { result } as IDBRequest<T>;
      queueMicrotask(() => value.onsuccess?.call(value, new Event('success')));
      return value;
    };
    const discard = vi.fn(() => request(undefined));
    vi.stubGlobal('indexedDB', {
      open: () =>
        request({
          transaction: () => ({
            objectStore: () => ({
              get: () => request(oldCache),
              delete: discard,
            }),
          }),
        }),
    });
    try {
      const realCache =
        await vi.importActual<typeof import('@/lib/projectCache')>(
          '@/lib/projectCache'
        );
      getCachedProjectMock.mockImplementationOnce(realCache.getCachedProject);
      fetchGetMock.mockResolvedValue({
        runs: [
          { run_id: 'cached-input-run', status: 'completed', updated_at: 300 },
        ],
      });
      sseTransportMock.mockImplementationOnce(async (options) => {
        for (const event of v104GuiInputEvents()) {
          await options.onmessage({
            event: 'run_event',
            id: String(event.sequence),
            data: JSON.stringify({
              ...event,
              run_id: 'cached-input-run',
              project_id: 'cached-input-project',
            }),
          });
        }
      });
      // Keep the suite's replay spy, but exercise the real SSE projection
      // in the store that loadProjectFromHistory created for this Session.
      replayMock.mockImplementationOnce(
        async (taskId, _question, time, projectId, source) => {
          const project = useProjectStore.getState().projects[projectId];
          const store = project.chatStores[project.activeChatId];
          store.getState().create(taskId, 'replay');
          await store
            .getState()
            .startTask(
              taskId,
              'replay',
              undefined,
              time,
              undefined,
              undefined,
              undefined,
              projectId,
              undefined,
              { replaySource: source }
            );
        }
      );
      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['cached-input-run'],
          'Create a report',
          'cached-input-project',
          'cached-input-history',
          'Input history',
          'space_test',
          { 'cached-input-run': 'Create a report' },
          200
        );
      expect(discard).toHaveBeenCalledWith('10|cached-input-project');
      expect(replayMock).toHaveBeenCalledWith(
        'cached-input-run',
        'Create a report',
        0,
        'cached-input-project',
        'local_durable',
        { detachAfterCatchUp: false }
      );
      const project =
        useProjectStore.getState().projects['cached-input-project'];
      const messages = Object.values(
        project.chatStores[project.activeChatId].getState().tasks
      ).flatMap((task) => task.messages);
      expect(
        messages.some(
          (message) =>
            message.id === 'cached-reply' || message.id === 'cached-mirror'
        )
      ).toBe(false);
      const presented = partitionLegacyMessageEvidence(messages);
      expect(
        presented.messages.filter((message) => message.role === 'user')
      ).toEqual([
        expect.objectContaining({
          content: 'report.csv',
          interactionResponseSource: 'canonical',
          interactionResponseTo: 'gui-question',
        }),
      ]);
      expect(presented.evidence).toEqual([
        expect.objectContaining({
          content: 'report.csv',
          interactionResponseSource: 'legacy',
        }),
      ]);
    } finally {
      const { closeSSEConnectionsForTasks } = await import('@/store/chatStore');
      closeSSEConnectionsForTasks(['cached-input-run']);
      sseTransportMock.mockReset();
      vi.unstubAllGlobals();
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('reanchors a cached running clock without counting the offline gap', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_cached_running',
            status: 'running',
            updated_at: 300,
            total_attempt_elapsed_ms: 1_908_000,
          },
        ],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: PROJECT_CACHE_SCHEMA_VERSION,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: ['task_cached_running'],
        tasks: {
          task_cached_running: {
            taskState: {
              status: 'running',
              durableRunStatus: 'running',
              elapsed: 12_000,
              taskTime: 100,
              messages: [
                { id: 'user-1', role: 'user', content: 'cached prompt' },
              ],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      const beforeLoad = Date.now();
      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_cached_running'],
          'cached prompt',
          'project_cached_running',
          'history_cached_running',
          'Cached running project',
          'space_test',
          { task_cached_running: 'cached prompt' },
          200
        );

      expect(replayMock).not.toHaveBeenCalled();
      const project =
        useProjectStore.getState().projects.project_cached_running;
      const task =
        project.chatStores[project.activeChatId].getState().tasks
          .task_cached_running;
      expect(task.elapsed).toBe(1_908_000);
      expect(task.taskTime).toBeGreaterThanOrEqual(beforeLoad);
      expect(task.taskTime).toBeLessThanOrEqual(Date.now());
      expect(putCachedProjectMock).toHaveBeenCalledWith(
        { userId: 10, projectId: 'project_cached_running' },
        expect.objectContaining({
          tasks: expect.objectContaining({
            task_cached_running: {
              taskState: expect.objectContaining({
                elapsed: 1_908_000,
                taskTime: 0,
                durableRunStatus: 'running',
              }),
            },
          }),
        })
      );
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('holds a cached clock while its Run waits for the user and continues it after the answer', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-10-01T10:00:32.000Z'));
    const projectId = 'project_cached_waiting';
    const runId = 'task_cached_waiting';
    const summary = (status: string, version: number) => ({
      project_id: projectId,
      run_id: runId,
      status,
      version,
      origin: 'local' as const,
      updated_at: 300,
      // Worked 2s before the approval request.
      total_attempt_elapsed_ms: 2_000,
    });
    try {
      fetchGetMock.mockResolvedValue({
        project_id: projectId,
        runs: [summary('waiting_for_user', 4)],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: PROJECT_CACHE_SCHEMA_VERSION,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: [runId],
        tasks: {
          [runId]: {
            taskState: {
              status: 'running',
              durableRunStatus: 'waiting_for_user',
              elapsed: 0,
              taskTime: 100,
              messages: [
                { id: 'user-1', role: 'user', content: 'cached prompt' },
              ],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          [runId],
          'cached prompt',
          projectId,
          'history_cached_waiting',
          'Cached waiting project',
          'space_test',
          { [runId]: 'cached prompt' },
          200
        );

      expect(replayMock).not.toHaveBeenCalled();
      const chatStore = () => {
        const project = useProjectStore.getState().projects[projectId];
        return project.chatStores[project.activeChatId];
      };
      const shownMs = () =>
        settleTaskElapsedMs(chatStore().getState().tasks[runId], Date.now());
      expect(chatStore().getState().tasks[runId]).toMatchObject({
        elapsed: 2_000,
        taskTime: 0,
      });
      vi.setSystemTime(Date.now() + 30_000);
      expect(shownMs()).toBe(2_000);

      // A Run read after the answer reports the Run working again.
      runProjectionStore.upsertRunSummaries(projectId, [summary('running', 5)]);
      expect(chatStore().getState().tasks[runId].taskTime).toBe(Date.now());
      vi.setSystemTime(Date.now() + 3_000);
      expect(shownMs()).toBe(5_000);
    } finally {
      vi.useRealTimers();
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('projects waiting_for_user before an attached durable replay stream settles', async () => {
    fetchGetMock.mockResolvedValue({
      runs: [
        {
          run_id: 'task_waiting_approval',
          status: 'waiting_for_user',
          created_at: 100,
          updated_at: 300,
          total_attempt_elapsed_ms: null,
        },
      ],
    });
    let releaseReplay: (() => void) | undefined;
    replayMock.mockImplementationOnce((taskId: string) => {
      const project = useProjectStore.getState().projects.project_waiting;
      const chatStore = project.chatStores[project.activeChatId];
      chatStore.getState().create(taskId, 'replay');
      chatStore.getState().setStatus(taskId, 'finished');
      return new Promise<void>((resolve) => {
        releaseReplay = resolve;
      });
    });

    const loadPromise = useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_waiting_approval'],
        'approval prompt',
        'project_waiting',
        'history_waiting',
        'Waiting project',
        'space_test',
        { task_waiting_approval: 'approval prompt' },
        200
      );

    await vi.waitFor(() => expect(releaseReplay).toBeDefined());
    const project = useProjectStore.getState().projects.project_waiting;
    const task =
      project.chatStores[project.activeChatId].getState().tasks
        .task_waiting_approval;
    expect(task.type).toBe('replay');
    expect(task.status).toBe('finished');
    expect(task.durableRunStatus).toBe('waiting_for_user');

    releaseReplay?.();
    await loadPromise;
  });

  it('keeps the newer hydration checkpoint when an earlier sidebar read returns late', async () => {
    const projectId = 'hydration-race';
    const runId = 'hydration-run';
    const sidebarRead = deferred<unknown>();
    const canonical = {
      project_id: projectId,
      run_id: runId,
      status: 'interrupted',
      version: 3,
      updated_at: 300,
    };
    fetchGetMock.mockImplementation((_url, params) =>
      params.limit === 1
        ? sidebarRead.promise
        : Promise.resolve({ project_id: projectId, runs: [canonical] })
    );
    const refresh = refreshSessionNavStatuses(
      [projectId],
      getAccountEnvironmentKey(getAuthStore()),
      () => true
    );
    replayMock.mockImplementationOnce(async (taskId: string) => {
      const project = useProjectStore.getState().projects[projectId];
      const chat = project.chatStores[project.activeChatId];
      chat.getState().create(taskId, 'replay');
      chat.getState().setStatus(taskId, 'finished');
    });
    await useProjectStore
      .getState()
      .loadProjectFromHistory(
        [runId],
        'prompt',
        projectId,
        'history-race',
        'History',
        'space_test',
        { [runId]: 'prompt' },
        200
      );
    const project = useProjectStore.getState().projects[projectId];
    const chat = project.chatStores[project.activeChatId];
    expect(chat.getState().tasks[runId].durableRunStatus).toBe('interrupted');
    expect(useProjectStore.getState().navLeadByProjectId[projectId].kind).toBe(
      'warning'
    );
    sidebarRead.resolve({
      project_id: projectId,
      runs: [{ ...canonical, status: 'running', version: 2, updated_at: 200 }],
    });
    await refresh;
    expect(chat.getState().tasks[runId].durableRunStatus).toBe('interrupted');
    expect(useProjectStore.getState().navLeadByProjectId[projectId].kind).toBe(
      'warning'
    );
    expect(runProjectionStore.getRun(projectId, runId)?.runVersion).toBe(3);
    // A genuine Resume with a newer version still advances the navigation.
    runProjectionStore.upsertRunSummaries(projectId, [
      { ...canonical, status: 'running', version: 4 },
    ]);
    expect(useProjectStore.getState().navLeadByProjectId[projectId].kind).toBe(
      'running'
    );
  });

  it('projects cloud-restored duration and interrupted status without attempt rows', async () => {
    fetchGetMock.mockResolvedValue({
      runs: [
        {
          run_id: 'task_cloud_interrupted',
          status: 'interrupted',
          origin: 'cloud_restore',
          created_at: 1_786_101_992.187,
          updated_at: 1_786_102_022.109,
          total_attempt_elapsed_ms: null,
        },
      ],
    });
    replayMock.mockImplementationOnce(async (taskId: string) => {
      const project = useProjectStore.getState().projects.project_cloud;
      const chatStore = project.chatStores[project.activeChatId];
      chatStore.getState().create(taskId, 'replay');
      chatStore.getState().setStatus(taskId, 'finished');
    });

    await useProjectStore
      .getState()
      .loadProjectFromHistory(
        ['task_cloud_interrupted'],
        'cloud prompt',
        'project_cloud',
        'history_cloud',
        'Cloud history',
        'space_test',
        { task_cloud_interrupted: 'cloud prompt' },
        200
      );

    const project = useProjectStore.getState().projects.project_cloud;
    const task =
      project.chatStores[project.activeChatId].getState().tasks
        .task_cloud_interrupted;
    expect(task.elapsed).toBeCloseTo(29_922, 0);
    expect(task.durableRunStatus).toBe('interrupted');
    expect(
      useProjectStore.getState().navLeadByProjectId.project_cloud.kind
    ).toBe('warning');
  });

  it('hydrates a canonical local snapshot when its SQLite anchor matches', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_cached_local',
            status: 'completed',
            updated_at: 300,
            total_attempt_elapsed_ms: 613_328,
          },
        ],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: 2,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: ['task_cached_local'],
        tasks: {
          task_cached_local: {
            taskState: {
              status: 'finished',
              elapsed: 613_328,
              taskTime: 0,
              hasMessages: true,
              messages: [
                { id: 'user-1', role: 'user', content: 'cached prompt' },
                {
                  id: 'agent-1',
                  role: 'agent',
                  content: 'Cached canonical result',
                },
              ],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_cached_local'],
          'cached prompt',
          'project_cached_local',
          'history_cached_local',
          'Cached local project',
          'space_test',
          { task_cached_local: 'cached prompt' },
          200
        );

      expect(deleteCachedProjectMock).not.toHaveBeenCalled();
      expect(replayMock).not.toHaveBeenCalled();
      const project = useProjectStore.getState().projects.project_cached_local;
      const task =
        project.chatStores[project.activeChatId].getState().tasks
          .task_cached_local;
      expect(task.elapsed).toBe(613_328);
      expect(task.messages).toHaveLength(2);
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('rejects a freshness-anchored cache whose task message projection is empty', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_incomplete_cache',
            status: 'waiting_for_user',
            updated_at: 300,
          },
        ],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: PROJECT_CACHE_SCHEMA_VERSION,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: ['task_incomplete_cache'],
        tasks: {
          task_incomplete_cache: {
            taskState: {
              status: 'running',
              durableRunStatus: 'waiting_for_user',
              hasMessages: true,
              messages: [],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_incomplete_cache'],
          'approval prompt',
          'project_incomplete_cache',
          'history_incomplete_cache',
          'Incomplete cache project',
          'space_test',
          { task_incomplete_cache: 'approval prompt' },
          200
        );

      expect(deleteCachedProjectMock).toHaveBeenCalledWith({
        userId: 10,
        projectId: 'project_incomplete_cache',
      });
      expect(replayMock).toHaveBeenCalledWith(
        'task_incomplete_cache',
        'approval prompt',
        0,
        'project_incomplete_cache',
        'local_durable',
        { detachAfterCatchUp: true }
      );
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('replays a completed local Run when its cache contains only the seeded user prompt', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_partial_completed_cache',
            status: 'completed',
            updated_at: 300,
            total_attempt_elapsed_ms: 10_000,
          },
        ],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: PROJECT_CACHE_SCHEMA_VERSION,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: ['task_partial_completed_cache'],
        tasks: {
          task_partial_completed_cache: {
            taskState: {
              status: 'finished',
              durableRunStatus: 'completed',
              messages: [
                { id: 'user-1', role: 'user', content: 'cached prompt' },
              ],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });
      replayMock.mockImplementationOnce(async (taskId: string) => {
        const project =
          useProjectStore.getState().projects.project_partial_completed_cache;
        const chatStore = project.chatStores[project.activeChatId];
        chatStore.getState().create(taskId, 'replay');
        chatStore.getState().addMessages(taskId, {
          id: 'agent-final',
          role: 'agent',
          content: 'Replayed canonical result',
        });
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_partial_completed_cache'],
          'cached prompt',
          'project_partial_completed_cache',
          'history_partial_completed_cache',
          'Partial completed cache',
          'space_test',
          { task_partial_completed_cache: 'cached prompt' },
          200
        );

      expect(deleteCachedProjectMock).toHaveBeenCalledWith({
        userId: 10,
        projectId: 'project_partial_completed_cache',
      });
      expect(replayMock).toHaveBeenCalledWith(
        'task_partial_completed_cache',
        'cached prompt',
        0,
        'project_partial_completed_cache',
        'local_durable',
        { detachAfterCatchUp: false }
      );
      const project =
        useProjectStore.getState().projects.project_partial_completed_cache;
      const task =
        project.chatStores[project.activeChatId].getState().tasks
          .task_partial_completed_cache;
      expect(task.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ content: 'Replayed canonical result' }),
        ])
      );
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('replays a failed local Run when its cache contains only the seeded user prompt', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_partial_failed_cache',
            status: 'failed',
            updated_at: 300,
            total_attempt_elapsed_ms: 12_000,
          },
        ],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: PROJECT_CACHE_SCHEMA_VERSION,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: ['task_partial_failed_cache'],
        tasks: {
          task_partial_failed_cache: {
            taskState: {
              status: 'finished',
              durableRunStatus: 'failed',
              messages: [
                { id: 'user-1', role: 'user', content: 'cached prompt' },
              ],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_partial_failed_cache'],
          'cached prompt',
          'project_partial_failed_cache',
          'history_partial_failed_cache',
          'Partial failed cache',
          'space_test',
          { task_partial_failed_cache: 'cached prompt' },
          200
        );

      expect(deleteCachedProjectMock).toHaveBeenCalledWith({
        userId: 10,
        projectId: 'project_partial_failed_cache',
      });
      expect(replayMock).toHaveBeenCalledWith(
        'task_partial_failed_cache',
        'cached prompt',
        0,
        'project_partial_failed_cache',
        'local_durable',
        { detachAfterCatchUp: false }
      );
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('repairs zero duration in a current cache from the canonical local Run', async () => {
    const { useAuthStore } = await import('@/store/authStore');
    const previousUserId = useAuthStore.getState().user_id;
    useAuthStore.setState({ user_id: 10 });
    try {
      fetchGetMock.mockResolvedValue({
        runs: [
          {
            run_id: 'task_cached_zero_duration',
            status: 'completed',
            created_at: 100,
            updated_at: 300,
            total_attempt_elapsed_ms: 570_577,
          },
        ],
      });
      getCachedProjectMock.mockResolvedValue({
        schemaVersion: 5,
        cachedAt: 400,
        serverUpdatedAt: 200,
        localCanonicalUpdatedAt: 300,
        taskIds: ['task_cached_zero_duration'],
        tasks: {
          task_cached_zero_duration: {
            taskState: {
              status: 'finished',
              elapsed: 0,
              taskTime: 123,
              messages: [
                { id: 'user-1', role: 'user', content: 'cached prompt' },
                {
                  id: 'agent-1',
                  role: 'agent',
                  content: 'Cached completed result',
                },
              ],
              taskInfo: [],
              taskRunning: [],
              taskAssigning: [],
            },
          },
        },
      });

      await useProjectStore
        .getState()
        .loadProjectFromHistory(
          ['task_cached_zero_duration'],
          'cached prompt',
          'project_cached_zero_duration',
          'history_cached_zero_duration',
          'Cached zero-duration project',
          'space_test',
          { task_cached_zero_duration: 'cached prompt' },
          200
        );

      expect(deleteCachedProjectMock).not.toHaveBeenCalled();
      expect(replayMock).not.toHaveBeenCalled();
      const project =
        useProjectStore.getState().projects.project_cached_zero_duration;
      const task =
        project.chatStores[project.activeChatId].getState().tasks
          .task_cached_zero_duration;
      expect(task.elapsed).toBe(570_577);
      expect(task.taskTime).toBe(0);
      expect(task.durableRunStatus).toBe('completed');
      expect(putCachedProjectMock).toHaveBeenCalledWith(
        { userId: 10, projectId: 'project_cached_zero_duration' },
        expect.objectContaining({
          serverUpdatedAt: 200,
          localCanonicalUpdatedAt: 300,
          tasks: expect.objectContaining({
            task_cached_zero_duration: {
              taskState: expect.objectContaining({
                elapsed: 570_577,
                taskTime: 0,
                durableRunStatus: 'completed',
              }),
            },
          }),
        })
      );
    } finally {
      useAuthStore.setState({ user_id: previousUserId });
    }
  });

  it('merges missing history into a background remote Project without stealing focus', async () => {
    const activeProjectId = useProjectStore
      .getState()
      .createProject('Active Project', undefined, 'project_active');
    const remoteProjectId = useProjectStore
      .getState()
      .createProject(
        'Remote Project',
        undefined,
        'project_remote',
        undefined,
        'history_remote',
        false,
        {
          spaceId: 'space_test',
          metadata: { remoteHistoryHydrationPending: true },
        }
      );
    const remoteRun = useProjectStore
      .getState()
      .appendInitChatStore(remoteProjectId, 'task_remote');
    const chatStore = remoteRun?.chatStore;
    expect(chatStore).toBeDefined();
    chatStore?.getState().addMessages('task_remote', {
      id: 'msg_remote',
      role: 'user',
      content: 'remote prompt',
    });

    const replay = vi.fn(async (taskId: string, question: string) => {
      const state = chatStore!.getState();
      state.create(taskId, 'replay');
      state.addMessages(taskId, {
        id: `msg_${taskId}`,
        role: 'user',
        content: question,
      });
      state.setActiveTaskId(taskId);
    });
    chatStore?.setState({ replay } as any);

    await useProjectStore.getState().mergeProjectHistory(
      remoteProjectId,
      [
        { task_id: 'task_old', question: 'old prompt' },
        { task_id: 'task_remote', question: 'remote prompt' },
      ],
      'fallback prompt'
    );

    expect(useProjectStore.getState().activeProjectId).toBe(activeProjectId);
    expect(replay).toHaveBeenCalledTimes(1);
    expect(replay).toHaveBeenCalledWith(
      'task_old',
      'old prompt',
      0,
      remoteProjectId
    );
    expect(chatStore?.getState().tasks.task_old).toBeDefined();
    expect(chatStore?.getState().tasks.task_remote).toBeDefined();
    expect(Object.keys(chatStore?.getState().tasks ?? {}).slice(0, 2)).toEqual([
      'task_old',
      'task_remote',
    ]);
    expect(chatStore?.getState().activeTaskId).toBe('task_remote');
    expect(
      useProjectStore.getState().projects[remoteProjectId].metadata
        ?.remoteHistoryHydrationPending
    ).toBe(false);
  });

  it('does not start a second remote history merge while one is already loading', async () => {
    const remoteProjectId = useProjectStore
      .getState()
      .createProject(
        'Remote Project',
        undefined,
        'project_remote_loading',
        undefined,
        'history_remote',
        false,
        {
          spaceId: 'space_test',
          metadata: { remoteHistoryHydrationPending: true },
        }
      );
    const chatStore = useProjectStore.getState().getChatStore(remoteProjectId);
    const replay = vi.fn(async () => undefined);
    chatStore?.setState({ replay } as any);
    useProjectStore.getState().setHistoryLoadingProject(remoteProjectId, true);

    await useProjectStore
      .getState()
      .mergeProjectHistory(
        remoteProjectId,
        [{ task_id: 'task_old', question: 'old prompt' }],
        'fallback prompt'
      );

    expect(replay).not.toHaveBeenCalled();
    expect(
      useProjectStore.getState().projects[remoteProjectId].metadata
        ?.remoteHistoryHydrationPending
    ).toBe(true);
    expect(
      useProjectStore.getState().historyLoadingProjectIds[remoteProjectId]
    ).toBe(true);
  });
});
