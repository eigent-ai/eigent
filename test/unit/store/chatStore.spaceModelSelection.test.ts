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

import type { AppHost } from '@/host/types';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import { claimSpaceHome, refreshSpaceHome } from '@/lib/spaceHomeClaims';
import { injectHost, useChatStore } from '@/store/chatStore';
import { useCloudModelStore } from '@/store/cloudModelStore';
import { usePageTabStore } from '@/store/pageTabStore';
import { useUsageNoticeStore } from '@/store/usageNoticeStore';
import { ChatTaskStatus } from '@/types/constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modelCredential } from '../helpers/localModels';
const mocks = vi.hoisted(() => ({
  auth: {} as any,
  projectStore: {} as any,
  get: vi.fn(),
  localGet: vi.fn(),
  sse: vi.fn(),
  post: vi.fn(),
  spaces: {} as Record<string, any>,
  updateSpaceOnServer: vi.fn(async () => {}),
  toastWarning: vi.fn(),
  savedModels: {
    rows: (): any[] => [],
    error: null as Error | null,
  },
}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    warning: mocks.toastWarning,
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
// The user's own models are saved on the device. The app window lists them
// without a key and a run names one by reference.
vi.mock('@/lib/modelConfigurationStore', async (importOriginal) => {
  const { localModelList } = await import('../helpers/localModels');
  return {
    ...(await importOriginal<typeof import('@/lib/modelConfigurationStore')>()),
    listLocalModelConfigurations: async () => {
      if (mocks.savedModels.error) throw mocks.savedModels.error;
      return localModelList(mocks.savedModels.rows());
    },
  };
});
vi.mock('@/lib/spaceHomeClaims', () => ({
  claimSpaceHome: vi.fn(async () => {}),
  refreshSpaceHome: vi.fn(async () => {}),
}));
vi.mock('@/api/http', () => ({
  fetchGet: (url: string, ...args: unknown[]) => {
    if (url === '/executions/capabilities')
      return Promise.resolve({ local_single_session: false });
    if (url.endsWith('/execution-route'))
      return Promise.resolve({
        project_id: decodeURIComponent(url.split('/')[2]),
        route: 'legacy',
      });
    return mocks.localGet(url, ...args);
  },
  proxyFetchGet: mocks.get,
  fetchPost: mocks.post,
  fetchPut: vi.fn(),
  fetchDelete: vi.fn(),
  proxyFetchPost: vi.fn(async () => ({ id: 'history' })),
  proxyFetchPut: vi.fn(),
  getBaseURL: vi.fn(async () => 'http://fixture.invalid'),
  waitForBackendReady: vi.fn(async () => true),
  uploadFile: vi.fn(),
  sseTransport: mocks.sse,
}));
vi.mock('@/store/authStore', () => ({
  getAuthStore: () => mocks.auth,
  getWorkerList: () => [],
  useAuthStore: Object.assign(() => mocks.auth, { getState: () => mocks.auth }),
  useWorkerList: () => [],
}));
vi.mock('@/store/projectStore', () => ({
  useProjectStore: { getState: () => mocks.projectStore },
  useProjectRuntimeStore: { getState: () => mocks.projectStore },
}));
vi.mock('@/store/spaceStore', () => ({
  legacySpaceIdForUser: () => 'legacy-local',
  useSpaceStore: {
    getState: () => ({
      getActiveSpace: () => ({ id: 'space-1', userId: 'account-a' }),
      getSpaceById: (id: string) =>
        id === 'space-1' ? { id, userId: 'account-a', kind: 'cloud' } : null,
      updateProjectMeta: vi.fn(),
      spaces: mocks.spaces,
      updateSpace: (id: string, updates: any) => {
        mocks.spaces[id] = {
          ...mocks.spaces[id],
          metadata: { ...mocks.spaces[id]?.metadata, ...updates.metadata },
        };
      },
      updateSpaceOnServer: mocks.updateSpaceOnServer,
    }),
  },
}));
vi.mock('@/lib/events/appEvents', () => ({
  recordTaskSubmitted: vi.fn(),
  recordTaskFailed: vi.fn(),
  recordTaskCompleted: vi.fn(),
  recordFeatureUsed: vi.fn(),
  recordTaskStopped: vi.fn(),
}));
vi.mock('@/lib/runEvents', () => ({
  runEventIngressRegistry: { ensureLocal: vi.fn() },
}));

const cloud = (id: string, type = 'gpt-5.5') => ({
  id,
  display_name: id,
  model_type: type,
  model_platform: 'azure',
  provider_family: 'openai',
  kind: 'chat',
  sort_order: 0,
  capabilities: { request_compatibility: { preferred_transport: 'responses' } },
});
const provider = {
  id: 42,
  provider_name: 'azure',
  model_type: 'deployment',
  api_key: 'synthetic-custom-key',
  endpoint_url: 'https://custom.example.test',
  is_valid: 2,
  encrypted_config: {
    model_config_dict: { temperature: 0.2 },
    api_mode: 'responses',
    api_version: 'fixture-version',
    model_capability: { fixture: 'custom' },
  },
};

/** Calls to the server's model provider routes. A run must make none. */
const providerRouteCalls = () =>
  mocks.get.mock.calls
    .map(([url]) => String(url))
    .filter((url) => /\/api\/v1\/(model-)?providers?(\/|$)/.test(url));

describe('Space default through the real Chat start path', () => {
  let chat: ReturnType<typeof useChatStore>;
  let project: any;
  let installed: any;
  let providers: any[];
  beforeEach(() => {
    vi.clearAllMocks();
    for (const id of Object.keys(mocks.spaces)) delete mocks.spaces[id];
    useUsageNoticeStore.setState({ account: 'account-a', incidents: [] });
    mocks.auth = {
      token: 'synthetic-token',
      email: 'a@example.test',
      user_id: 'account-a',
      language: 'en',
      modelType: 'cloud',
      cloud_model_type: 'global',
      setCloudModelType: vi.fn(),
    };
    useCloudModelStore.setState({
      models: [cloud('global'), cloud('manual')],
      retired: [],
      defaultModelId: 'global',
      status: 'ready',
    });
    chat = useChatStore();
    project = {
      id: 'session-1',
      spaceId: 'space-1',
      mode: 'single-agent',
      metadata: { spaceModelDefaultPending: true },
      createdAt: 1,
    };
    installed = {
      materialization_id: 'installed-1',
      revision_id: 'bundle@1',
      model_profile: 'default',
      model_ref: 'provider://cloud/space-model',
      thinking_effort: 'high',
    };
    providers = [provider];
    mocks.savedModels.rows = () => providers;
    mocks.savedModels.error = null;
    mocks.projectStore = {
      activeProjectId: 'session-1',
      getProjectById: () => project,
      getHistoryId: () => null,
      getProjectModel: () => project.metadata.modelSelection ?? null,
      setProjectModel: vi.fn((_id, selection) => {
        project.metadata.modelSelection = selection;
        project.metadata.spaceModelDefaultPending = false;
        project.metadata.spaceModelAdmissionRunId = null;
      }),
      setProjectModelAdmission: vi.fn(async (_id, runId) => {
        project.metadata.spaceModelAdmissionRunId = runId;
      }),
      appendInitChatStore: () => {
        const taskId = chat.getState().create();
        chat.getState().setActiveTaskId(taskId);
        return { taskId, chatStore: chat };
      },
      getAllChatStores: () => [],
      getChatStore: () => chat,
      setActiveChatStore: vi.fn(),
      setHistoryId: vi.fn(),
      setProjectSpace: vi.fn(),
      getProjectThinkingEffortOverride: () => undefined,
    };
    mocks.localGet.mockImplementation(async (url) =>
      url.includes('/session-model')
        ? {
            space_id: 'space-1',
            project_id: 'session-1',
            accepted: null,
            restore_pending: false,
          }
        : url.includes('/model-selection')
          ? { space_id: 'space-1', selection: installed }
          : {}
    );
    mocks.get.mockImplementation(async (url) => {
      if (url === '/api/v1/cloud-models')
        return {
          models: [
            cloud('space-model', 'gpt-6-astra'),
            cloud('global'),
            cloud('manual'),
          ],
        };
      if (url === '/api/v1/user/key')
        return {
          value: 'synthetic-cloud-key',
          api_url: 'https://cloud.example.test',
        };
      return [];
    });
    mocks.post.mockImplementation(async (url: string) =>
      url.endsWith('/resume') ? { attempt: { attempt_number: 2 } } : {}
    );
    mocks.sse.mockImplementation(async (options) => {
      await options.onopen(
        new Response('', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      );
    });
  });
  const start = (resume = false) =>
    chat
      .getState()
      .startTask(
        chat.getState().create(),
        undefined,
        undefined,
        undefined,
        'fixture question',
        [],
        undefined,
        'session-1',
        'single-agent',
        {
          skipHistoryCreate: true,
          awaitAdmission: true,
          ...(resume ? { resumeRequestId: 'resume-1' } : {}),
        }
      );
  const request = () => mocks.sse.mock.calls.at(-1)![0].body;
  const acceptedSelection = {
    modelType: 'cloud',
    cloud_model_type: 'space-model',
    model_platform: 'azure',
    model_type: 'gpt-6-astra',
    model_ref: 'provider://cloud/space-model',
  };
  const restoreAdmissionReceipt = () => {
    project.metadata = {
      serverSynced: true,
      historyId: 'history-accepted',
      spaceModelAdmissionRunId: 'accepted-run-1',
    };
    mocks.projectStore.getHistoryId = () => 'history-accepted';
  };
  const acceptedResponse = () => ({
    space_id: 'space-1',
    project_id: 'session-1',
    accepted: { run_id: 'accepted-run-1', selection: acceptedSelection },
    restore_pending: false,
  });

  it('starts nothing for a Space on another computer', async () => {
    useSpaceHomeStore.setState({
      device: { id: 'desk_pc', name: 'DESKTOP-7Q', platform: 'win32' },
      usedElsewhere: { 'space-1': true },
    });
    try {
      await expect(start()).rejects.toThrow(
        'This Space lives on another computer. Open Eigent there to run Tasks.'
      );
    } finally {
      useSpaceHomeStore.setState({ device: null, usedElsewhere: {} });
    }

    expect(mocks.localGet).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.sse).not.toHaveBeenCalled();
  });

  it('starts nothing when the Space moved while this app was open', async () => {
    useSpaceHomeStore.setState({
      device: { id: 'desk_pc', name: 'DESKTOP-7Q', platform: 'win32' },
    });
    vi.mocked(refreshSpaceHome).mockImplementationOnce(async () => {
      useSpaceHomeStore.setState({ usedElsewhere: { 'space-1': true } });
    });
    try {
      await expect(start()).rejects.toThrow(
        'This Space lives on another computer. Open Eigent there to run Tasks.'
      );
    } finally {
      useSpaceHomeStore.setState({ device: null, usedElsewhere: {} });
    }

    expect(refreshSpaceHome).toHaveBeenCalledWith('space-1');
    expect(mocks.sse).not.toHaveBeenCalled();
    const { tasks, activeTaskId } = chat.getState();
    expect(tasks[activeTaskId!]).toMatchObject({
      isPending: false,
      status: ChatTaskStatus.FINISHED,
    });
  });

  it('claims the Space once the Brain has taken its Task', async () => {
    await start().catch(() => {});

    expect(mocks.sse).toHaveBeenCalledOnce();
    expect(vi.mocked(claimSpaceHome).mock.calls).toEqual([['space-1']]);
  });

  it('claims nothing when the Brain refuses the Task', async () => {
    mocks.sse.mockRejectedValue(new Error('refused'));
    await start().catch(() => {});

    expect(claimSpaceHome).not.toHaveBeenCalled();
  });

  it.each(
    (['cloud', 'custom'] as const).flatMap((globalModel) =>
      (['credits', 'trial-daily', 'trial-total', 'free-credits'] as const).map(
        (reason) => ({ globalModel, reason })
      )
    )
  )(
    'blocks fresh actual Cloud with current-account $reason before key or admission when global is $globalModel',
    async ({ globalModel, reason }) => {
      mocks.auth.modelType = globalModel;
      useUsageNoticeStore.setState({ incidents: [{ reason }] });

      await expect(start()).rejects.toMatchObject({ usageReason: reason });

      expect(mocks.localGet).toHaveBeenCalledWith(
        '/spaces/space-1/workspace-configuration/model-selection',
        { email: 'a@example.test', user_id: 'account-a' }
      );
      expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.post).not.toHaveBeenCalled();
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
      expect(
        mocks.projectStore.setProjectModelAdmission
      ).not.toHaveBeenCalled();
      expect(project.metadata.spaceModelDefaultPending).toBe(true);
      expect(
        chat.getState().tasks[chat.getState().activeTaskId!]
      ).toMatchObject({ isPending: false, status: ChatTaskStatus.FINISHED });
    }
  );

  it.each(['default', 'absent'] as const)(
    'blocks fresh %s Space selection when it falls back to quota-limited Cloud',
    async (selection) => {
      if (selection === 'absent') installed = null;
      else installed.model_ref = 'provider://default';
      useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

      await expect(start()).rejects.toMatchObject({ usageReason: 'credits' });

      expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.post).not.toHaveBeenCalled();
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
      expect(
        mocks.projectStore.setProjectModelAdmission
      ).not.toHaveBeenCalled();
      expect(project.metadata.spaceModelDefaultPending).toBe(true);
    }
  );

  it.each(['custom', 'local'] as const)(
    'starts fresh actual %s despite the global Cloud credit incident',
    async (category) => {
      const platform = category === 'local' ? 'ollama' : 'azure';
      installed.model_ref = `provider://${category}/${platform}/deployment`;
      providers = [{ ...provider, provider_name: platform }];
      useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

      await start();

      expect(request()).toMatchObject({
        model_type: 'deployment',
        model_platform: platform,
        workspace_model_selection: installed,
      });
      expect(project.metadata.modelSelection).toMatchObject({
        modelType: category,
        model_ref: installed.model_ref,
      });
      expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.sse).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['service', 'model-access'] as const)(
    'does not turn %s into a fresh Cloud account quota block',
    async (reason) => {
      useUsageNoticeStore.setState({
        incidents: [{ reason, modelId: 'space-model' }],
      });

      await start();

      expect(mocks.get).toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.sse).toHaveBeenCalledTimes(1);
      expect(request().model_type).toBe('gpt-6-astra');
    }
  );

  it.each(['account-b', null])(
    'ignores fresh Cloud quota incidents associated with usage account %s',
    async (account) => {
      useUsageNoticeStore.setState({
        account,
        incidents: [{ reason: 'credits' }],
      });

      await start();

      expect(mocks.get).toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.sse).toHaveBeenCalledTimes(1);
      expect(request().model_type).toBe('gpt-6-astra');
    }
  );

  it('checks the current quota after fresh Cloud binding resolution', async () => {
    const originalGet = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (url, params) => {
      const result = await originalGet(url, params);
      if (url === '/api/v1/cloud-models')
        useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });
      return result;
    });

    await expect(start()).rejects.toMatchObject({ usageReason: 'credits' });

    expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.sse).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModelAdmission).not.toHaveBeenCalled();
  });

  it('rechecks fresh default Cloud quota after the catalog fetch before requesting a key', async () => {
    installed.model_ref = 'provider://default';
    useCloudModelStore.setState({
      models: [],
      defaultModelId: '',
      status: 'idle',
    });
    const originalGet = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (url, params) => {
      const result = await originalGet(url, params);
      if (url === '/api/v1/cloud-models')
        useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });
      return result;
    });

    await expect(start()).rejects.toMatchObject({ usageReason: 'credits' });

    expect(
      mocks.get.mock.calls.some(([url]) => url === '/api/v1/cloud-models')
    ).toBe(true);
    expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.sse).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModelAdmission).not.toHaveBeenCalled();
    expect(project.metadata.spaceModelDefaultPending).toBe(true);
  });

  it('clears the fresh receipt without admitting or pinning when quota arrives after the key request', async () => {
    const originalGet = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (url, params) => {
      const result = await originalGet(url, params);
      if (url === '/api/v1/user/key')
        useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });
      return result;
    });

    await expect(start()).rejects.toMatchObject({ usageReason: 'credits' });

    expect(mocks.get).toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.sse).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModelAdmission).toHaveBeenCalledTimes(
      2
    );
    expect(mocks.projectStore.setProjectModelAdmission).toHaveBeenNthCalledWith(
      1,
      'session-1',
      expect.any(String),
      expect.any(Function)
    );
    expect(mocks.projectStore.setProjectModelAdmission).toHaveBeenNthCalledWith(
      2,
      'session-1',
      null,
      expect.any(Function)
    );
    expect(project.metadata.spaceModelAdmissionRunId).toBeNull();
    expect(project.metadata.spaceModelDefaultPending).toBe(true);
    expect(chat.getState().tasks[chat.getState().activeTaskId!]).toMatchObject({
      isPending: false,
      status: ChatTaskStatus.FINISHED,
    });
  });

  it('keeps an existing manual pin outside the fresh guard even with a stale pending marker', async () => {
    project.metadata.modelSelection = {
      modelType: 'cloud',
      cloud_model_type: 'manual',
    };
    useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

    await start();

    expect(mocks.localGet).not.toHaveBeenCalled();
    expect(mocks.get).toHaveBeenCalledWith('/api/v1/user/key');
    expect(request().workspace_model_selection).toBeUndefined();
    expect(project.metadata.modelSelection.cloud_model_type).toBe('manual');
  });

  it('signals the Session layout when the user starts a task', async () => {
    usePageTabStore.setState({ sessionTaskStartedProjectIds: {} });

    await start();

    expect(
      usePageTabStore.getState().sessionTaskStartedProjectIds['session-1']
    ).toBe(true);
  });

  it('keeps established Session starts outside the fresh quota guard', async () => {
    delete project.metadata.spaceModelDefaultPending;
    useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

    await start();

    expect(mocks.localGet).not.toHaveBeenCalled();
    expect(mocks.get).toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.sse).toHaveBeenCalledTimes(1);
    expect(request().workspace_model_selection).toBeUndefined();
  });

  it('keeps a non-Resume accepted receipt retry outside the fresh quota guard', async () => {
    restoreAdmissionReceipt();
    mocks.localGet.mockResolvedValue(acceptedResponse());
    useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

    await start();

    expect(mocks.get).toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.sse).toHaveBeenCalledTimes(1);
    expect(request().workspace_model_selection).toBeUndefined();
    expect(project.metadata.modelSelection).toMatchObject(acceptedSelection);
  });

  it('preserves the existing recovered Cloud cold Resume quota guard', async () => {
    restoreAdmissionReceipt();
    mocks.localGet.mockResolvedValue(acceptedResponse());
    useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

    await expect(start(true)).rejects.toMatchObject({ usageReason: 'credits' });

    expect(project.metadata.modelSelection).toMatchObject(acceptedSelection);
    expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.sse).not.toHaveBeenCalled();
  });

  it.each([
    'account',
    'manual',
    'space',
    'credits',
    'trial-daily',
    'trial-total',
    'free-credits',
  ] as const)(
    'rejects %s arriving while durable Resume admission is in flight',
    async (change) => {
      restoreAdmissionReceipt();
      mocks.localGet.mockResolvedValue(acceptedResponse());
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mocks.post.mockImplementation(async () => {
        await gate;
        return {
          attempt: {
            attempt_number: 2,
            status: 'pending',
            resume_request_id: 'resume-1',
          },
        };
      });
      const outcome = start(true).then(
        () => null,
        (error) => error
      );
      await vi.waitFor(() => expect(mocks.post).toHaveBeenCalledOnce());
      if (change === 'account') mocks.auth.user_id = 'another-account';
      else if (change === 'manual')
        project.metadata.modelSelection = {
          ...acceptedSelection,
          cloud_model_type: 'manual',
        };
      else if (change === 'space') project.spaceId = 'another-space';
      else useUsageNoticeStore.setState({ incidents: [{ reason: change }] });
      release();
      expect(await outcome).toBeInstanceOf(Error);
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.post).toHaveBeenCalledOnce();
      expect(
        chat.getState().tasks[chat.getState().activeTaskId!].isPending
      ).toBe(false);
    }
  );

  it('does not consume or clear a different account quota during Cloud recovery or after Resume ACK', async () => {
    restoreAdmissionReceipt();
    mocks.localGet.mockResolvedValue(acceptedResponse());
    const incidents = [{ reason: 'credits' as const }];
    useUsageNoticeStore.setState({ account: 'account-b', incidents });
    await start(true);
    expect(mocks.sse).toHaveBeenCalledOnce();
    expect(useUsageNoticeStore.getState()).toMatchObject({
      account: 'account-b',
      incidents,
    });
  });

  it.each(['custom', 'local'] as const)(
    'does not block recovered %s when same-account Cloud quota arrives during Resume admission',
    async (category) => {
      const platform = category === 'local' ? 'ollama' : 'azure';
      providers = [{ ...provider, provider_name: platform }];
      restoreAdmissionReceipt();
      mocks.localGet.mockResolvedValue({
        ...acceptedResponse(),
        accepted: {
          run_id: 'accepted-run-1',
          selection: {
            modelType: category,
            provider_id: provider.id,
            model_platform: platform,
            model_type: 'deployment',
            model_ref: `provider://${category}/${platform}/deployment`,
          },
        },
      });
      mocks.post.mockImplementation(async () => {
        useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });
        return { attempt: { attempt_number: 2 } };
      });
      await start(true);
      expect(request()).toMatchObject({
        model_type: 'deployment',
        resume_request_id: 'resume-1',
      });
      expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
      expect(useUsageNoticeStore.getState().incidents).toEqual([
        { reason: 'credits' },
      ]);
    }
  );

  it.each(['custom', 'local'] as const)(
    'preserves recovered %s cold Resume under a global Cloud credit incident',
    async (category) => {
      const platform = category === 'local' ? 'ollama' : 'azure';
      const selection = {
        modelType: category,
        provider_id: provider.id,
        model_platform: platform,
        model_type: 'deployment',
        model_ref: `provider://${category}/${platform}/deployment`,
      };
      providers = [{ ...provider, provider_name: platform }];
      restoreAdmissionReceipt();
      mocks.localGet.mockResolvedValue({
        ...acceptedResponse(),
        accepted: { run_id: 'accepted-run-1', selection },
      });
      useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });

      await start(true);

      expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.sse).toHaveBeenCalledTimes(1);
      expect(request()).toMatchObject({
        model_type: 'deployment',
        model_platform: platform,
        resume_request_id: 'resume-1',
      });
      expect(request().workspace_model_selection).toBeUndefined();
    }
  );

  it.each(['cloud', 'custom', 'local'])(
    'launches the Space %s model when there is no global preferred provider',
    async (category) => {
      mocks.auth.modelType = 'custom';
      mocks.auth.hasModelConfigured = false;
      const platform = category === 'local' ? 'ollama' : 'azure';
      providers =
        category === 'cloud'
          ? []
          : [{ ...provider, provider_name: platform, prefer: false }];
      if (category !== 'cloud')
        installed.model_ref = `provider://${category}/${platform}/deployment`;
      await start();
      expect(request()).toMatchObject({
        model_type: category === 'cloud' ? 'gpt-6-astra' : 'deployment',
        model_platform: platform,
        workspace_model_selection: installed,
      });
      expect(project.metadata.modelSelection).toMatchObject({
        modelType: category,
        model_ref: installed.model_ref,
      });
      expect(mocks.auth.hasModelConfigured).toBe(false);
      expect(providerRouteCalls()).toEqual([]);
    }
  );

  it.each(['missing-cloud', 'default'])(
    'still rejects an unavailable %s selection at launch when the global provider is absent',
    async (selection) => {
      mocks.auth.modelType = 'custom';
      mocks.auth.hasModelConfigured = false;
      providers = [];
      installed.model_ref =
        selection === 'default'
          ? 'provider://default'
          : 'provider://cloud/missing-cloud';
      await expect(start()).rejects.toThrow();
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
      expect(project.metadata.spaceModelDefaultPending).toBe(true);
    }
  );

  it.each([false, true])(
    'recovers a server-restored receipt without local eligibility before retry or Resume (%s)',
    async (resume) => {
      restoreAdmissionReceipt();
      mocks.localGet.mockResolvedValue(acceptedResponse());
      await start(resume);
      expect(mocks.localGet).toHaveBeenCalledWith(
        '/spaces/space-1/workspace-configuration/session-model',
        {
          project_id: 'session-1',
          email: 'a@example.test',
          user_id: 'account-a',
        }
      );
      expect(request().model_type).toBe('gpt-6-astra');
      expect(request().workspace_model_selection).toBeUndefined();
      expect(project.metadata.modelSelection).toMatchObject(acceptedSelection);
      expect(project.metadata.spaceModelAdmissionRunId).toBeNull();
      expect(project.metadata.spaceModelDefaultPending).toBe(false);
      expect(
        mocks.localGet.mock.calls.some(([url]) =>
          url.includes('/model-selection')
        )
      ).toBe(false);
    }
  );

  it.each(['missing', 'restoring', 'rejected'])(
    'does not send or adopt a default for a restored receipt with %s recovery',
    async (result) => {
      restoreAdmissionReceipt();
      mocks.localGet.mockImplementation(async () => {
        if (result === 'rejected') throw new Error('Recovery unavailable');
        return {
          ...acceptedResponse(),
          accepted: null,
          restore_pending: result === 'restoring',
        };
      });
      await expect(start()).rejects.toThrow();
      expect(
        mocks.localGet.mock.calls.every(([url]) =>
          url.includes('/session-model')
        )
      ).toBe(true);
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
      expect(project.metadata.spaceModelAdmissionRunId).toBe('accepted-run-1');
      expect(project.metadata.spaceModelDefaultPending).toBeUndefined();
    }
  );

  it('keeps a manual model ahead of a restored receipt', async () => {
    restoreAdmissionReceipt();
    project.metadata.modelSelection = {
      modelType: 'cloud',
      cloud_model_type: 'manual',
    };
    await start();
    expect(
      mocks.localGet.mock.calls.some(([url]) => url.includes('/session-model'))
    ).toBe(false);
    expect(project.metadata.modelSelection.cloud_model_type).toBe('manual');
    expect(request().workspace_model_selection).toBeUndefined();
  });

  it.each(['manual', 'account', 'space', 'missing-space'])(
    'does not commit a restored receipt recovery after %s changes',
    async (change) => {
      restoreAdmissionReceipt();
      mocks.localGet.mockImplementation(async () => {
        if (change === 'manual')
          project.metadata.modelSelection = {
            modelType: 'cloud',
            cloud_model_type: 'manual',
          };
        if (change === 'account')
          mocks.auth = {
            ...mocks.auth,
            user_id: 'account-b',
            token: 'changed-token',
          };
        if (change === 'space') project.spaceId = 'space-2';
        if (change === 'missing-space') project.spaceId = undefined;
        return acceptedResponse();
      });
      await expect(start()).rejects.toThrow('changed');
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
      expect(project.metadata.modelSelection?.cloud_model_type).toBe(
        change === 'manual' ? 'manual' : undefined
      );
    }
  );

  it.each(
    [false, true].flatMap((resume) =>
      ['account', 'missing', 'unknown'].map((scope) => ({ resume, scope }))
    )
  )(
    'rejects a restored receipt with $scope scope before retry or Resume ($resume)',
    async ({ resume, scope }) => {
      restoreAdmissionReceipt();
      if (scope === 'account')
        mocks.auth = { ...mocks.auth, user_id: 'account-b' };
      if (scope === 'missing') project.spaceId = undefined;
      if (scope === 'unknown') project.spaceId = 'space-2';
      await expect(start(resume)).rejects.toThrow('unavailable');
      expect(mocks.localGet).not.toHaveBeenCalled();
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
    }
  );

  it.each(['cloud', 'custom', 'local'] as const)(
    'sends and pins the complete %s binding for a new Session',
    async (category) => {
      if (category === 'custom')
        installed.model_ref = 'provider://custom/azure/deployment';
      if (category === 'local') {
        installed.model_ref = 'provider://local/ollama/org%2Fmodel%3A8b';
        providers = [
          {
            ...provider,
            provider_name: 'ollama',
            model_type: 'wrapper',
            api_key: '',
            endpoint_url: 'http://localhost:11434/v1',
            encrypted_config: {
              ...provider.encrypted_config,
              model_platform: 'ollama',
              model_type: 'org/model:8b',
            },
          },
        ];
      }
      await start();
      const body = request();
      if (category === 'cloud')
        expect(body).toMatchObject({
          model_type: 'gpt-6-astra',
          model_platform: 'azure',
          api_key: 'synthetic-cloud-key',
          api_url: 'https://cloud.example.test',
          model_config_dict: {},
          extra_params: { api_mode: 'responses' },
        });
      else
        expect(body).toMatchObject({
          model_type: category === 'local' ? 'org/model:8b' : 'deployment',
          model_platform: category === 'local' ? 'ollama' : 'azure',
          // The request names the saved model; it carries no key.
          api_key: '',
          model_credential: modelCredential(42),
          api_url:
            category === 'local'
              ? 'http://localhost:11434/v1'
              : 'https://custom.example.test',
          model_config_dict: { temperature: 0.2 },
          extra_params: {
            api_mode: 'responses',
            api_version: 'fixture-version',
            model_capability: { fixture: 'custom' },
          },
        });
      expect(body.workspace_model_selection).toEqual(installed);
      expect(body.thinking_effort).toBe('high');
      expect(project.metadata.modelSelection).toMatchObject({
        modelType: category,
        model_ref: installed.model_ref,
        model_type: body.model_type,
      });
      expect(JSON.stringify(project.metadata.modelSelection)).not.toMatch(
        /synthetic|api_key|api_url|model_capability/
      );
      expect(mocks.auth.setCloudModelType).not.toHaveBeenCalled();
    }
  );
  it('gives an explicit manual Session model precedence without reading the Space default', async () => {
    project.metadata.modelSelection = {
      modelType: 'cloud',
      cloud_model_type: 'manual',
    };
    await start();
    expect(request().model_type).toBe('gpt-5.5');
    expect(request().workspace_model_selection).toBeUndefined();
    expect(
      mocks.localGet.mock.calls.some(([url]) =>
        url.includes('/model-selection')
      )
    ).toBe(false);
    expect(project.metadata.modelSelection.cloud_model_type).toBe('manual');
  });
  const pinConfiguration = (provider_id: number) => {
    project.metadata.modelSelection = {
      modelType: 'custom',
      provider_id,
      model_platform: 'azure',
      model_type: 'deployment',
    };
  };
  it('starts a pinned Session with its exact saved configuration', async () => {
    providers = [
      provider,
      { ...provider, id: 43, api_key: 'synthetic-second-key' },
    ];
    pinConfiguration(43);
    await start();
    expect(request()).toMatchObject({
      model_type: 'deployment',
      api_key: '',
      model_credential: modelCredential(43),
    });
    expect(JSON.stringify(request())).not.toContain('synthetic-second-key');
    expect(providerRouteCalls()).toEqual([]);
  });
  it('stops a pinned Session whose saved configuration was removed', async () => {
    pinConfiguration(99);
    await expect(start()).rejects.toThrow('model configuration is unavailable');
    expect(providerRouteCalls()).toEqual([]);
    expect(mocks.sse).not.toHaveBeenCalled();
  });
  it('stops before the run when the key of the saved model is not on this device', async () => {
    providers = [{ ...provider, is_valid: 1, key_state: 'needed' }];
    pinConfiguration(42);
    await expect(start()).rejects.toThrow(
      'The key for this model is not saved on this device'
    );
    expect(mocks.sse).not.toHaveBeenCalled();
    expect(providerRouteCalls()).toEqual([]);
  });
  describe('a Session that names a Codex model', () => {
    const codexStatus = vi.fn();
    beforeEach(() => {
      project.metadata = {
        modelSelection: {
          modelType: 'codex_subscription',
          codex_model_type: 'gpt-codex',
        },
      };
      injectHost({
        electronAPI: { codexSubscriptionStatus: codexStatus },
      } as unknown as AppHost);
    });
    afterEach(() => injectHost(null));

    it('says Codex is not connected instead of starting the run', async () => {
      codexStatus.mockResolvedValue({ connected: false });
      await expect(start()).rejects.toThrow(/Codex isn't connected/);
      expect(codexStatus).toHaveBeenCalledWith('a@example.test');
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(
        chat.getState().tasks[chat.getState().activeTaskId!]
      ).toMatchObject({ isPending: false, status: ChatTaskStatus.FINISHED });
    });

    it.each([
      ['Codex is connected', async () => ({ connected: true })],
      ['the status is unknown', () => Promise.reject(new Error('no answer'))],
    ])('starts the run when %s', async (_case, answer) => {
      codexStatus.mockImplementation(answer);
      await start();
      expect(request()).toMatchObject({
        model_type: 'gpt-codex',
        auth_source: 'codex_subscription',
      });
    });
  });

  it('stops a pinned Session when its saved configuration cannot be loaded', async () => {
    mocks.savedModels.error = new Error('unreadable');
    pinConfiguration(42);
    await expect(start()).rejects.toThrow('saved model. Check your connection');
    expect(mocks.sse).not.toHaveBeenCalled();
  });
  describe("a Space's saved model", () => {
    const saveSpace = (modelSelection?: Record<string, unknown>) => {
      mocks.spaces['space-1'] = {
        id: 'space-1',
        sourceType: 'blank',
        metadata: modelSelection ? { modelSelection } : {},
      };
    };
    const savedSpaceModel = () =>
      mocks.spaces['space-1']?.metadata?.modelSelection;

    it('starts a new Session on the Space model instead of the configured or global default', async () => {
      saveSpace({ modelType: 'cloud', cloud_model_type: 'manual' });
      await start();
      expect(project.metadata.modelSelection).toMatchObject({
        modelType: 'cloud',
        cloud_model_type: 'manual',
      });
      expect(request().workspace_model_selection).toBeUndefined();
      expect(
        mocks.localGet.mock.calls.some(([url]) =>
          url.includes('/model-selection')
        )
      ).toBe(false);
      expect(mocks.auth.setCloudModelType).not.toHaveBeenCalled();
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    });

    it('starts a new Session on a saved BYOK model while the global default is Cloud', async () => {
      saveSpace({
        modelType: 'custom',
        provider_id: 42,
        model_platform: 'azure',
        model_type: 'deployment',
      });
      await start();
      expect(request()).toMatchObject({
        model_type: 'deployment',
        api_key: '',
        model_credential: modelCredential(42),
      });
      expect(project.metadata.modelSelection).toMatchObject({
        modelType: 'custom',
        provider_id: 42,
      });
      expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
      expect(mocks.auth.modelType).toBe('cloud');
    });

    it('keeps the Space model after the global default changes', async () => {
      saveSpace({ modelType: 'cloud', cloud_model_type: 'global' });
      mocks.auth.cloud_model_type = 'manual';
      await start();
      expect(project.metadata.modelSelection.cloud_model_type).toBe('global');
    });

    it('starts a new Space on the current global default and saves it as the Space model', async () => {
      saveSpace();
      installed = null;
      mocks.auth.cloud_model_type = 'manual';
      await start();
      expect(project.metadata.modelSelection.cloud_model_type).toBe('manual');
      expect(savedSpaceModel()).toEqual({
        modelType: 'cloud',
        cloud_model_type: 'manual',
      });
      expect(mocks.updateSpaceOnServer).toHaveBeenCalledWith('space-1', {
        metadata: {
          modelSelection: { modelType: 'cloud', cloud_model_type: 'manual' },
        },
      });
    });

    it("does not save a Space configuration's own model as the Space model", async () => {
      saveSpace();
      await start();
      expect(project.metadata.modelSelection.cloud_model_type).toBe(
        'space-model'
      );
      expect(savedSpaceModel()).toBeUndefined();
    });

    it('falls back to the global default, says so, and saves it when the Space model was removed', async () => {
      saveSpace({
        modelType: 'custom',
        provider_id: 7,
        model_platform: 'azure',
        model_type: 'removed',
      });
      installed = null;
      await start();
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "This Space's model is no longer available, so this session uses your default model."
      );
      expect(project.metadata.modelSelection).toMatchObject({
        modelType: 'cloud',
        cloud_model_type: 'global',
      });
      expect(savedSpaceModel()).toEqual({
        modelType: 'cloud',
        cloud_model_type: 'global',
      });
    });

    it('falls back when a saved Cloud model left the catalog without a replacement', async () => {
      saveSpace({ modelType: 'cloud', cloud_model_type: 'withdrawn' });
      installed = null;
      await start();
      expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
      expect(project.metadata.modelSelection.cloud_model_type).toBe('global');
    });

    it('stops instead of falling back when the saved BYOK models cannot be loaded', async () => {
      saveSpace({
        modelType: 'custom',
        provider_id: 42,
        model_platform: 'azure',
        model_type: 'deployment',
      });
      mocks.savedModels.error = new Error('unreadable');
      await expect(start()).rejects.toThrow('unreadable');
      expect(mocks.toastWarning).not.toHaveBeenCalled();
      expect(mocks.sse).not.toHaveBeenCalled();
      expect(project.metadata.spaceModelDefaultPending).toBe(true);
    });
  });

  it('keeps provider://default on the existing user default path', async () => {
    installed.model_ref = 'provider://default';
    await start();
    expect(request().model_type).toBe('gpt-5.5');
    expect(project.metadata.modelSelection.cloud_model_type).toBe('global');
    expect(request().workspace_model_selection).toEqual(installed);
  });
  it('does not adopt Space defaults for legacy/restored Sessions without a new-container marker', async () => {
    delete project.metadata.spaceModelDefaultPending;
    await start();
    expect(request().model_type).toBe('gpt-5.5');
    expect(
      mocks.localGet.mock.calls.some(
        ([url]) =>
          url.includes('/model-selection') || url.includes('/session-model')
      )
    ).toBe(false);
  });
  it('retains the original model for subsequent starts and Resume after the Space default changes', async () => {
    await start();
    const original = request();
    installed = {
      ...installed,
      revision_id: 'bundle@2',
      model_ref: 'provider://custom/azure/deployment',
    };
    await start();
    expect(request()).toMatchObject({
      model_type: original.model_type,
      model_platform: original.model_platform,
      extra_params: original.extra_params,
    });
    expect(request().workspace_model_selection).toBeUndefined();
    await start(true);
    expect(request()).toMatchObject({
      model_type: original.model_type,
      model_platform: original.model_platform,
      resume_request_id: 'resume-1',
    });
    expect(
      mocks.localGet.mock.calls.filter(([url]) =>
        url.includes('/model-selection')
      )
    ).toHaveLength(1);
  });
  it('rejects an account change before a fetched key can be committed or dispatched', async () => {
    const original = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (url, params) => {
      const result = await original(url, params);
      if (url === '/api/v1/user/key')
        mocks.auth = {
          ...mocks.auth,
          user_id: 'account-b',
          token: 'another-token',
        };
      return result;
    });
    await expect(start()).rejects.toThrow('changed');
    expect(mocks.sse).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
  });
  it('does not silently use a global model when the new Session belongs to another account', async () => {
    mocks.auth = { ...mocks.auth, user_id: 'account-b' };
    await expect(start()).rejects.toThrow('unavailable');
    expect(mocks.get).not.toHaveBeenCalledWith('/api/v1/user/key');
    expect(mocks.sse).not.toHaveBeenCalled();
    expect(mocks.projectStore.setProjectModel).not.toHaveBeenCalled();
  });
  it('preserves a manual selection made while the Space policy is loading', async () => {
    mocks.localGet.mockImplementation(async () => {
      project.metadata.modelSelection = {
        modelType: 'cloud',
        cloud_model_type: 'manual',
      };
      return { space_id: 'space-1', selection: installed };
    });
    await expect(start()).rejects.toThrow('changed');
    expect(project.metadata.modelSelection.cloud_model_type).toBe('manual');
    expect(mocks.sse).not.toHaveBeenCalled();
  });
  it('does not pin a Space model when admission rejects a stale materialization', async () => {
    mocks.sse.mockImplementation(async (options) => {
      try {
        await options.onopen(
          new Response(
            JSON.stringify({
              detail: {
                code: 'workspace_model_selection_changed',
                message: 'Space model changed',
              },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } }
          )
        );
      } catch (error) {
        options.onerror(error);
      }
    });
    await expect(start()).rejects.toThrow();
    expect(project.metadata.modelSelection).toBeUndefined();
  });

  it('preserves eligibility after an observed-absent first request is rejected', async () => {
    const configured = installed;
    installed = null;
    mocks.sse.mockImplementationOnce(async (options) => {
      try {
        await options.onopen(
          new Response('{}', {
            status: 409,
            headers: { 'content-type': 'application/json' },
          })
        );
      } catch (error) {
        options.onerror(error);
      }
    });
    await expect(start()).rejects.toThrow();
    expect(request().workspace_model_selection).toBeNull();
    expect(project.metadata.modelSelection).toBeUndefined();
    expect(project.metadata.spaceModelDefaultPending).toBe(true);
    expect(project.metadata.spaceModelAdmissionRunId).toBeNull();
    installed = configured;
    await start();
    expect(request().workspace_model_selection).toEqual(configured);
    expect(request().model_type).toBe('gpt-6-astra');
    expect(project.metadata.spaceModelDefaultPending).toBe(false);
  });

  it.each([false, true])(
    'recovers a lost accepted binding before retry or Resume (%s)',
    async (resume) => {
      mocks.sse.mockImplementationOnce(async (options) => {
        options.beforeRequest?.(); // Actual delivery preceded the lost ACK.
        options.onerror(new Error('Synthetic delivery lost'));
      });
      await expect(start()).rejects.toThrow();
      const original = request();
      expect(project.metadata.spaceModelAdmissionRunId).toBe(original.task_id);
      expect(project.metadata.modelSelection).toBeUndefined();
      expect(project.metadata.spaceModelDefaultPending).toBe(true);
      installed = {
        ...installed,
        revision_id: 'bundle@2',
        model_ref: 'provider://custom/azure/deployment',
      };
      await expect(start()).rejects.toThrow('confirmed');
      expect(mocks.sse).toHaveBeenCalledTimes(1);
      expect(
        mocks.localGet.mock.calls.filter(([url]) =>
          url.includes('/model-selection')
        )
      ).toHaveLength(1);
      mocks.localGet.mockImplementation(async () => ({
        space_id: 'space-1',
        project_id: 'session-1',
        accepted: {
          run_id: original.task_id,
          selection: original.session_model_selection,
        },
        restore_pending: false,
      }));
      await start(resume);
      expect(request().model_type).toBe(original.model_type);
      expect(request().workspace_model_selection).toBeUndefined();
      expect(project.metadata.modelSelection).toMatchObject(
        original.session_model_selection
      );
      expect(project.metadata.spaceModelDefaultPending).toBe(false);
      expect(project.metadata.spaceModelAdmissionRunId).toBeNull();
    }
  );
});
