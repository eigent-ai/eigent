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

import Workspace from '@/components/Workspace';
import { useWorkspaceComposerRequests } from '@/components/Workspace/composerRequests';
import { getAccountEnvironmentKey } from '@/lib/authEnvironment';
import { notifyError, reportError } from '@/lib/notifyError';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import { createSyncedProjectInSpace } from '@/lib/spaceProject';
import { errorCopy } from '@/lib/usageErrors';
import { getAuthStore } from '@/store/authStore';
import {
  resetSessionDrafts,
  sessionDraftKey,
  useSessionDraftStore,
} from '@/store/sessionDraftStore';
import { isSessionStarting } from '@/store/sessionStartStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  acknowledgeUsageNotice,
  setUsageAccount,
  setUsageModelType,
  useUsageNoticeStore,
} from '@/store/usageNoticeStore';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const oldSetAttaches = vi.fn();
  const newSetAttaches = vi.fn();
  const newStartTask = vi.fn().mockResolvedValue(undefined);
  const newChatState = {
    activeTaskId: 'new-task',
    tasks: {
      'new-task': {
        attaches: [],
      },
    },
    setHasMessages: vi.fn(),
    setAttaches: newSetAttaches,
    startTask: newStartTask,
    setHasWaitComfirm: vi.fn(),
  };
  const oldChatState = {
    activeTaskId: 'old-task',
    tasks: {
      'old-task': {
        attaches: [{ fileName: 'old.txt', filePath: '/old.txt' }],
        messages: [],
        hasMessages: false,
        status: 'pending',
        taskAssigning: [],
      },
    },
    setAttaches: oldSetAttaches,
  };
  const projectState = {
    activeProjectId: 'old-project' as string | null,
    projects: {
      'old-project': {
        id: 'old-project',
        metadata: {},
        mode: 'workforce',
      },
    },
    navLeadByProjectId: {},
    isEmptyProject: vi.fn(() => false),
    setActiveProject: vi.fn(),
    getComposerThinkingEffort: vi.fn<() => 'high' | undefined>(() => 'high'),
    getActiveChatStore: vi.fn(() => ({
      getState: () => newChatState,
    })),
  };
  const spaceState = {
    activeSpaceId: 'space-1',
    spaces: {
      'space-1': {
        id: 'space-1',
        sourceType: 'blank',
        rootPath: undefined as string | undefined,
        status: 'active',
        metadata: undefined as Record<string, unknown> | undefined,
      },
    },
    projectsBySpaceId: {},
    projectIdIndex: {} as Record<string, string>,
    projectsSyncedAt: { 'space-1': 1 } as Record<string, number>,
    getProjectMeta: vi.fn(() => null),
    setActiveSpace: vi.fn(),
  };
  const pageState = {
    shellPlace: 'space',
    activeWorkspaceTab: 'workforce',
    workspaceChatFocusRequestId: 0,
    customAgentFolderPathByProjectId: {},
    setActiveWorkspaceTab: vi.fn((tab: string) => {
      pageState.activeWorkspaceTab = tab;
    }),
    handOffNewSessionDraft: vi.fn(),
    markSessionTaskStarted: vi.fn(),
    openBrowserPreview: vi.fn(),
    sessionPreviewOpeningByProject: {},
    previewBrowserViewportByProject: {},
  };

  return {
    selectFile: vi.fn(),
    capability: false,
    spaceModelRef: null as string | null,
    managedSubmit: vi.fn(),
    modelType: 'local',
    auth: {
      token: 'fixture-a',
      user_id: 101 as number | null,
      email: undefined as string | undefined,
    },
    fetchGitStatus: vi.fn(),
    modelConfig: { hasModel: true, cloudUsageLimitReached: false },
    newChatState,
    newStartTask,
    newSetAttaches,
    oldChatState,
    oldSetAttaches,
    pageState,
    projectState,
    spaceState,
    sessionPane: undefined as
      { projectId: string | null; previewScopeId: string | null } | undefined,
  };
});

vi.mock('@/hooks/useSessionPane', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useSessionPane')>()),
  useSessionPane: () => mocks.sessionPane,
}));

vi.mock('@/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/http')>()),
  fetchGet: vi.fn(async (url: string) =>
    url === '/executions/capabilities'
      ? { local_single_session: mocks.capability }
      : {
          space_id: 'space-1',
          selection: mocks.spaceModelRef
            ? { model_ref: mocks.spaceModelRef }
            : null,
        }
  ),
}));
vi.mock('@/service/sessionMessage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/service/sessionMessage')>()),
  submitWorkspaceSessionDraft: mocks.managedSubmit,
}));

vi.mock('@/service/workspaceGitApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/service/workspaceGitApi')>()),
  fetchWorkspaceGitStatus: mocks.fetchGitStatus,
}));

vi.mock('@/hooks/useChatStoreAdapter', () => ({
  default: () => ({
    chatStore: mocks.oldChatState,
    projectStore: mocks.projectState,
  }),
}));

vi.mock('@/hooks/useModelConfigCheck', () => ({
  useModelConfigCheck: () => mocks.modelConfig,
}));

vi.mock('@/lib/notifyError', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/notifyError')>();
  return { ...actual, notifyError: vi.fn(actual.notifyError) };
});

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

vi.mock('@/host', () => ({
  useHost: () => ({ electronAPI: { selectFile: mocks.selectFile } }),
}));

vi.mock('@/store/authStore', () => ({
  getAuthStore: () => ({
    ...mocks.auth,
    modelType: mocks.modelType,
    language: 'en',
    setLanguage: vi.fn(),
  }),
  useAuthStore: (selector?: (state: any) => unknown) => {
    const state = {
      ...mocks.auth,
      modelType: mocks.modelType,
      setWorkerList: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
  useWorkerList: () => [],
}));

vi.mock('@/store/pageTabStore', () => {
  const usePageTabStore = Object.assign(
    (selector: (state: typeof mocks.pageState) => unknown) =>
      selector(mocks.pageState),
    { getState: () => mocks.pageState }
  );
  return { usePageTabStore };
});

vi.mock('@/store/projectRuntimeStore', () => {
  const useProjectRuntimeStore = Object.assign(
    (selector: (state: typeof mocks.projectState) => unknown) =>
      selector(mocks.projectState),
    { getState: () => mocks.projectState }
  );
  return { useProjectRuntimeStore };
});

vi.mock('@/store/spaceStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/store/spaceStore')>();
  const useSpaceStore = Object.assign(
    (selector: (state: typeof mocks.spaceState) => unknown) =>
      selector(mocks.spaceState),
    { getState: () => mocks.spaceState, subscribe: () => () => {} }
  );
  return {
    ...actual,
    useSpaceStore,
  };
});

vi.mock('@/lib/spaceProject', () => ({
  createSyncedProjectInSpace: vi.fn(),
}));

vi.mock('@/api/connectors', () => ({
  fetchConnectorProviders: async () => ({ connected_count: 1 }),
}));

vi.mock('@/components/ChatBox/BottomBox', () => ({
  default: ({
    inputProps,
    sessionModeSelectInteractive,
    modelSelectProjectId,
    modelSelectDisabled,
    usageLimitBanner,
  }: {
    inputProps: any;
    sessionModeSelectInteractive?: boolean;
    modelSelectProjectId?: string | null;
    modelSelectDisabled?: boolean;
    usageLimitBanner?: { message: string } | null;
  }) => (
    <div>
      <div
        data-testid="workspace-bottom-box-footer-props"
        data-interactive={String(Boolean(sessionModeSelectInteractive))}
        data-project-id={modelSelectProjectId ?? ''}
        data-model-disabled={String(Boolean(modelSelectDisabled))}
      />
      {usageLimitBanner && <div role="alert">{usageLimitBanner.message}</div>}
      {inputProps.leadingActions}
      {inputProps.files.map((file: { filePath: string; fileName: string }) => (
        <span key={file.filePath}>{file.fileName}</span>
      ))}
      <input
        ref={inputProps.textareaRef}
        aria-label="workspace-message"
        disabled={inputProps.disabled}
        value={inputProps.value}
        onChange={(event) => inputProps.onChange(event.target.value)}
      />
      <button
        type="button"
        onClick={() =>
          inputProps.onFilesChange([
            { fileName: 'draft.txt', filePath: '/draft.txt' },
          ])
        }
      >
        Attach draft
      </button>
      <button
        type="button"
        onClick={inputProps.onSend}
        disabled={inputProps.disabled}
      >
        Send
      </button>
    </div>
  ),
}));

vi.mock('@/components/AddWorker', () => ({
  AddWorker: () => null,
}));
const renderWorkspace = (props: ComponentProps<typeof Workspace> = {}) =>
  render(
    <MemoryRouter>
      <Workspace {...props} />
    </MemoryRouter>
  );

// Matches the local Session that createSyncedProjectInSpace creates and selects.
function addCreatedSession() {
  (mocks.projectState.projects as Record<string, unknown>)['new-project'] = {
    id: 'new-project',
    metadata: {},
    mode: 'single',
  };
  mocks.projectState.activeProjectId = 'new-project';
}

const sessionDraftText = (projectId: string) =>
  useSessionDraftStore.getState().drafts[
    sessionDraftKey(getAccountEnvironmentKey(getAuthStore()), projectId)
  ]?.text;

describe('Workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.modelType = 'local';
    mocks.capability = false;
    mocks.spaceModelRef = null;
    mocks.spaceState.spaces['space-1'].rootPath = undefined;
    mocks.managedSubmit.mockResolvedValue('managed-session');
    mocks.auth = { token: 'fixture-a', user_id: 101, email: undefined };
    mocks.fetchGitStatus.mockResolvedValue({ blocked_operations: [] });
    mocks.modelConfig = { hasModel: true, cloudUsageLimitReached: false };
    mocks.spaceState.activeSpaceId = 'space-1';
    mocks.pageState.activeWorkspaceTab = 'workforce';
    mocks.pageState.workspaceChatFocusRequestId = 0;
    mocks.projectState.activeProjectId = 'old-project';
    delete (mocks.projectState.projects as Record<string, unknown>)[
      'new-project'
    ];
    resetSessionDrafts();
    setUsageAccount(null);
    setUsageAccount('101');
    setUsageModelType('local');
    useUsageNoticeStore.setState({
      incidents: [],
      refreshing: false,
      refreshError: null,
    });
    mocks.spaceState.projectsBySpaceId = {};
    vi.mocked(createSyncedProjectInSpace).mockImplementation(
      async ({ onLocalProjectCreated }) => {
        // Match createSyncedProjectInSpace's default setActive behavior.
        addCreatedSession();
        const result = { projectId: 'new-project', spaceId: 'space-1' };
        onLocalProjectCreated?.(result);
        return result;
      }
    );
    mocks.projectState.getComposerThinkingEffort.mockReturnValue('high');
    mocks.newStartTask.mockResolvedValue(undefined);
  });

  it('shows where the Space is instead of a composer on another computer', () => {
    mocks.pageState.activeWorkspaceTab = 'new-project';
    mocks.spaceState.spaces['space-1'].metadata = {
      homeDevice: { id: 'desk_mac', name: 'Studio iMac', platform: 'darwin' },
    };
    useSpaceHomeStore.setState({
      device: { id: 'desk_pc', name: 'DESKTOP-7Q', platform: 'win32' },
    });
    try {
      renderWorkspace({ variant: 'new-project' });

      expect(screen.getByRole('note')).toHaveTextContent(
        'This Space lives on Studio iMac'
      );
      expect(screen.queryByLabelText('workspace-message')).toBeNull();
    } finally {
      mocks.spaceState.spaces['space-1'].metadata = undefined;
      useSpaceHomeStore.setState({ device: null });
    }
  });

  it('applies corrected thinking effort after a pre-delivery failure', async () => {
    mocks.capability = true;
    mocks.spaceState.spaces['space-1'].rootPath = '/synthetic/local-space';
    mocks.managedSubmit.mockRejectedValueOnce(
      new Error('creation response unavailable')
    );
    renderWorkspace();
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Unsent request' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.managedSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Send')).not.toBeDisabled());
    expect(
      screen.getByTestId('workspace-bottom-box-footer-props')
    ).toHaveAttribute('data-model-disabled', 'false');
    mocks.projectState.getComposerThinkingEffort.mockReturnValue('low' as any);
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.managedSubmit).toHaveBeenCalledTimes(2));
    const sent = mocks.managedSubmit.mock.calls[1][0];
    expect(sent.thinkingEffort).toBe('low');
    expect(sent.intent.deliveryAttempted).toBe(false);
  });

  it.each([null, 'newer-session'])(
    'keeps a newer selection %s and its composer when an older managed request is accepted',
    async (newSelection) => {
      mocks.capability = true;
      mocks.spaceState.spaces['space-1'].rootPath = '/synthetic/local-space';
      mocks.pageState.activeWorkspaceTab = 'new-project';
      let accept!: (id: string) => void;
      mocks.managedSubmit.mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            accept = resolve;
          })
      );
      const view = renderWorkspace({ variant: 'new-project' });
      fireEvent.click(await screen.findByRole('checkbox'));
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'First managed request' },
      });
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(mocks.managedSubmit).toHaveBeenCalledTimes(1));
      mocks.projectState.activeProjectId = newSelection;
      mocks.pageState.workspaceChatFocusRequestId += 1;
      view.rerender(
        <MemoryRouter>
          <Workspace variant="new-project" />
        </MemoryRouter>
      );
      expect(screen.getByLabelText('workspace-message')).not.toBeDisabled();
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'New draft' },
      });
      await act(async () => accept('old-managed-session'));
      expect(mocks.projectState.setActiveProject).not.toHaveBeenCalled();
      expect(mocks.pageState.setActiveWorkspaceTab).not.toHaveBeenCalled();
      expect(screen.getByLabelText('workspace-message')).toHaveValue(
        'New draft'
      );
    }
  );

  it('does not release a newer submission lock when the old acceptance finishes', async () => {
    mocks.capability = true;
    mocks.spaceState.spaces['space-1'].rootPath = '/synthetic/local-space';
    const completions: ((id: string) => void)[] = [];
    mocks.managedSubmit.mockImplementation(
      () => new Promise<string>((resolve) => completions.push(resolve))
    );
    const view = renderWorkspace({ variant: 'new-project' });
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'First' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(completions).toHaveLength(1));
    mocks.projectState.activeProjectId = null;
    mocks.pageState.workspaceChatFocusRequestId += 1;
    view.rerender(
      <MemoryRouter>
        <Workspace variant="new-project" />
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Second' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(completions).toHaveLength(2));
    await act(async () => completions[0]('old-managed-session'));
    expect(screen.getByText('Send')).toBeDisabled();
    expect(screen.getByLabelText('workspace-message')).toHaveValue('Second');
    expect(mocks.projectState.setActiveProject).not.toHaveBeenCalled();
    await act(async () => completions[1]('new-managed-session'));
    expect(mocks.projectState.setActiveProject).toHaveBeenCalledTimes(1);
    expect(mocks.projectState.setActiveProject).toHaveBeenCalledWith(
      'new-managed-session'
    );
    expect(screen.getByLabelText('workspace-message')).toHaveValue('');
    expect(screen.getByText('Send')).not.toBeDisabled();
  });

  it('requires explicit opt-in and retries the same managed draft without a legacy start', async () => {
    mocks.capability = true;
    mocks.spaceState.spaces['space-1'].rootPath = '/synthetic/local-space';
    mocks.managedSubmit.mockImplementationOnce(async (draft) => {
      draft.intent.deliveryAttempted = true;
      throw new Error('synthetic lost acknowledgement');
    });
    renderWorkspace();
    const optIn = await screen.findByRole('checkbox');
    expect(optIn).not.toBeChecked();
    fireEvent.click(optIn);
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Managed draft' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.managedSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Send')).not.toBeDisabled());
    expect(screen.getByLabelText('workspace-message')).toHaveValue(
      'Managed draft'
    );
    const draft = mocks.managedSubmit.mock.calls[0][0];
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.managedSubmit).toHaveBeenCalledTimes(2));
    expect(mocks.managedSubmit.mock.calls[1][0]).toBe(draft);
    expect(mocks.newStartTask).not.toHaveBeenCalled();
    expect(createSyncedProjectInSpace).not.toHaveBeenCalled();
    expect(mocks.projectState.setActiveProject).toHaveBeenCalledWith(
      'managed-session'
    );
  });

  it('uses the local default for opted-in execution despite a quota-blocked Space Cloud model', async () => {
    mocks.capability = true;
    mocks.spaceModelRef = 'provider://cloud/space-model';
    mocks.spaceState.spaces['space-1'].rootPath = '/synthetic/local-space';
    useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });
    renderWorkspace();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      errorCopy('credits')
    );
    expect(screen.getByLabelText('workspace-message')).toBeDisabled();
    fireEvent.click(await screen.findByRole('checkbox'));
    await waitFor(() =>
      expect(screen.getByLabelText('workspace-message')).toBeEnabled()
    );
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Use my local model' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.managedSubmit).toHaveBeenCalledOnce());
    expect(mocks.newStartTask).not.toHaveBeenCalled();
    expect(createSyncedProjectInSpace).not.toHaveBeenCalled();
  });

  it('retains an unsupported attached draft before creating a managed Session', async () => {
    mocks.capability = true;
    mocks.spaceState.spaces['space-1'].rootPath = '/synthetic/local-space';
    renderWorkspace();
    const optIn = await screen.findByRole('checkbox');
    fireEvent.click(screen.getByText('Attach draft'));
    fireEvent.click(optIn);
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Keep text and attachment' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByText('draft.txt')).toBeInTheDocument();
    expect(screen.getByLabelText('workspace-message')).toHaveValue(
      'Keep text and attachment'
    );
    expect(mocks.managedSubmit).not.toHaveBeenCalled();
    expect(mocks.newStartTask).not.toHaveBeenCalled();
    expect(createSyncedProjectInSpace).not.toHaveBeenCalled();
  });

  it.each([
    ['workspace', 'max-w-[600px]'],
    ['new-project', 'max-w-[736px]'],
  ] as const)('sizes the %s composer column', (variant, widthClass) => {
    renderWorkspace({ variant });

    expect(
      document.querySelector('[data-workspace-input-section]')
        ?.firstElementChild
    ).toHaveClass(widthClass);
  });

  it('attaches files picked through the Space panel request', async () => {
    mocks.selectFile.mockResolvedValue({
      success: true,
      files: [{ fileName: 'brief.pdf', filePath: '/brief.pdf' }],
    });
    renderWorkspace();

    act(() => {
      useWorkspaceComposerRequests.getState().requestAttachFiles();
    });

    expect(await screen.findByText('brief.pdf')).toBeInTheDocument();
    expect(mocks.selectFile).toHaveBeenCalledTimes(1);
  });

  it('creates a fresh project and sends only Workspace draft attachments', async () => {
    renderWorkspace();

    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Start fresh work' },
    });
    fireEvent.click(screen.getByText('Attach draft'));
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => {
      expect(createSyncedProjectInSpace).toHaveBeenCalledTimes(1);
    });
    expect(createSyncedProjectInSpace).toHaveBeenCalledWith(
      expect.objectContaining({
        spaceId: 'space-1',
        name: 'Start fresh work',
        metadata: expect.objectContaining({
          createdFrom: 'workspace_direct_chat',
          thinkingEffort: 'high',
        }),
      })
    );
    expect(mocks.newStartTask).toHaveBeenCalledWith(
      'new-task',
      undefined,
      undefined,
      undefined,
      'Start fresh work',
      [{ fileName: 'draft.txt', filePath: '/draft.txt' }],
      undefined,
      'new-project',
      'single-agent',
      { awaitAdmission: true }
    );
    expect(mocks.oldSetAttaches).not.toHaveBeenCalled();
  });

  it('opens the Session on Send while creation and startup are pending', async () => {
    let created!: () => void;
    vi.mocked(createSyncedProjectInSpace).mockImplementation(
      ({ onLocalProjectCreated }) => {
        mocks.projectState.activeProjectId = 'new-project';
        const result = { projectId: 'new-project', spaceId: 'space-1' };
        onLocalProjectCreated?.(result);
        return new Promise((resolve) => {
          created = () => resolve(result);
        });
      }
    );
    let accept!: () => void;
    mocks.newStartTask.mockReturnValue(
      new Promise<void>((resolve) => {
        accept = resolve;
      })
    );
    renderWorkspace();
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Open right away' },
    });
    fireEvent.click(screen.getByText('Attach draft'));
    fireEvent.click(screen.getByText('Send'));

    // The server has not accepted the Session yet.
    await waitFor(() =>
      expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenCalledWith(
        'project'
      )
    );
    expect(mocks.newStartTask).not.toHaveBeenCalled();
    // An unstarted Session would send the user back to this composer.
    expect(mocks.newChatState.setHasMessages).toHaveBeenCalledWith(
      'new-task',
      true
    );
    expect(
      mocks.newChatState.setHasMessages.mock.invocationCallOrder[0]
    ).toBeLessThan(
      mocks.pageState.setActiveWorkspaceTab.mock.invocationCallOrder[0]
    );
    // Activity opens for a started Session, as it does after a full start.
    expect(mocks.pageState.markSessionTaskStarted).toHaveBeenCalledWith(
      'new-project'
    );
    expect(
      mocks.pageState.markSessionTaskStarted.mock.invocationCallOrder[0]
    ).toBeLessThan(
      mocks.pageState.setActiveWorkspaceTab.mock.invocationCallOrder[0]
    );
    expect(screen.getByLabelText('workspace-message')).toHaveValue('');
    expect(screen.queryByText('draft.txt')).not.toBeInTheDocument();
    // The opened Session's own composer waits for this start.
    expect(isSessionStarting('new-project')).toBe(true);

    await act(async () => created());
    await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
    expect(mocks.newStartTask.mock.calls[0][5]).toEqual([
      { fileName: 'draft.txt', filePath: '/draft.txt' },
    ]);
    expect(isSessionStarting('new-project')).toBe(true);
    await act(async () => accept());
    expect(isSessionStarting('new-project')).toBe(false);
    expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenCalledTimes(1);
    expect(mocks.newSetAttaches).toHaveBeenLastCalledWith('new-task', []);
  });

  it.each([
    ['new-project', true],
    ['workforce', false],
  ] as const)(
    'hands New session Preview and Summary to the started Session only from %s',
    async (tab, handsOff) => {
      mocks.pageState.activeWorkspaceTab = tab;
      mocks.pageState.handOffNewSessionDraft.mockClear();
      renderWorkspace({
        variant: tab === 'new-project' ? 'new-project' : 'workspace',
      });
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Start with my tabs' },
      });
      fireEvent.click(screen.getByText('Send'));

      await waitFor(() =>
        expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenCalledWith(
          'project'
        )
      );
      if (handsOff) {
        expect(mocks.pageState.handOffNewSessionDraft).toHaveBeenCalledWith(
          'new-project'
        );
        expect(
          mocks.pageState.handOffNewSessionDraft.mock.invocationCallOrder[0]
        ).toBeLessThan(
          mocks.pageState.setActiveWorkspaceTab.mock.invocationCallOrder[0]
        );
      } else {
        expect(mocks.pageState.handOffNewSessionDraft).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['workforce', 'new-project'])(
    'stays in the new Session from %s when its start fails',
    async (tab) => {
      mocks.pageState.activeWorkspaceTab = tab;
      mocks.newStartTask.mockRejectedValue(new Error('Usage limit reached'));
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      renderWorkspace({
        variant: tab === 'new-project' ? 'new-project' : 'workspace',
      });
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Retry this work' },
      });
      fireEvent.click(screen.getByText('Attach draft'));
      fireEvent.click(screen.getByText('Send'));

      await waitFor(() =>
        expect(notifyError).toHaveBeenCalledWith(
          expect.objectContaining({ message: 'Usage limit reached' })
        )
      );
      expect(
        mocks.pageState.setActiveWorkspaceTab.mock.calls.map(([next]) => next)
      ).toEqual(['project']);
      expect(mocks.projectState.activeProjectId).toBe('new-project');
      // The message waits in the Session's composer for a retry.
      expect(sessionDraftText('new-project')).toBe('Retry this work');
      expect(screen.getByLabelText('workspace-message')).toHaveValue('');
      consoleError.mockRestore();
    }
  );

  it('keeps newer text in the Session composer when its start fails', async () => {
    let reject!: (error: Error) => void;
    mocks.newStartTask.mockReturnValue(
      new Promise<void>((_resolve, rejectPromise) => {
        reject = rejectPromise;
      })
    );
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    renderWorkspace();
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'First attempt' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
    act(() => {
      useSessionDraftStore.setState({
        drafts: {
          [sessionDraftKey(
            getAccountEnvironmentKey(getAuthStore()),
            'new-project'
          )]: { text: 'Typed in the Session', reviewHandoffIds: [] },
        },
      });
    });

    await act(async () => reject(new Error('Usage limit reached')));
    expect(sessionDraftText('new-project')).toBe('Typed in the Session');
    consoleError.mockRestore();
  });

  it('returns the draft to the next composer when the server rejects the Session', async () => {
    mocks.pageState.activeWorkspaceTab = 'new-project';
    let reject!: (error: Error) => void;
    vi.mocked(createSyncedProjectInSpace).mockImplementation(
      ({ onLocalProjectCreated, onLocalProjectRejected }) => {
        addCreatedSession();
        const result = { projectId: 'new-project', spaceId: 'space-1' };
        onLocalProjectCreated?.(result);
        return new Promise((_resolve, rejectPromise) => {
          reject = (error) => {
            onLocalProjectRejected?.(result);
            // The helper removes the local Session, clearing the selection.
            // On a Session tab the page then selects another Session in the
            // Space before the rejection reaches Workspace.
            delete (mocks.projectState.projects as Record<string, unknown>)[
              'new-project'
            ];
            mocks.projectState.activeProjectId =
              mocks.pageState.activeWorkspaceTab === 'project'
                ? 'another-project'
                : null;
            rejectPromise(error);
          };
        });
      }
    );
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    // Opening the Session unmounts the New session composer.
    const view = renderWorkspace({ variant: 'new-project' });
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Bring this back' },
    });
    fireEvent.click(screen.getByText('Attach draft'));
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() =>
      expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenCalledWith(
        'project'
      )
    );
    view.unmount();

    await act(async () => reject(new Error('Session rejected')));
    expect(mocks.newStartTask).not.toHaveBeenCalled();
    expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenLastCalledWith(
      'new-project'
    );
    // Back on the New session tab, so the page did not select another Session.
    expect(mocks.projectState.activeProjectId).toBeNull();
    expect(isSessionStarting('new-project')).toBe(false);
    renderWorkspace({ variant: 'new-project' });
    expect(screen.getByLabelText('workspace-message')).toHaveValue(
      'Bring this back'
    );
    expect(screen.getByText('draft.txt')).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it.each([
    ['another Session', 'project', 'another-project'],
    ['New session', 'new-project', null],
  ] as const)(
    'leaves a user who moved on to %s when the opened Session fails to start',
    async (_label, nextTab, nextProjectId) => {
      let reject!: (error: Error) => void;
      mocks.newStartTask.mockReturnValue(
        new Promise<void>((_resolve, rejectPromise) => {
          reject = rejectPromise;
        })
      );
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const view = renderWorkspace();
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Start in background' },
      });
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
      view.unmount();
      mocks.pageState.activeWorkspaceTab = nextTab;
      mocks.projectState.activeProjectId = nextProjectId;

      await act(async () => reject(new Error('Usage limit reached')));
      expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenCalledTimes(1);
      renderWorkspace();
      expect(screen.getByLabelText('workspace-message')).toHaveValue('');
      consoleError.mockRestore();
    }
  );

  it.each([null, 'another-project'])(
    'preserves a composer replaced before creation when the selection becomes %s',
    async (activeProjectId) => {
      mocks.pageState.activeWorkspaceTab = 'new-project';
      vi.mocked(createSyncedProjectInSpace).mockImplementation(
        async ({ onLocalProjectCreated }) => {
          // A New session command lands before the local Session exists.
          mocks.pageState.workspaceChatFocusRequestId = 1;
          mocks.projectState.activeProjectId = 'new-project';
          const result = { projectId: 'new-project', spaceId: 'space-1' };
          onLocalProjectCreated?.(result);
          return result;
        }
      );
      let accept!: () => void;
      mocks.newStartTask.mockReturnValue(
        new Promise<void>((resolve) => {
          accept = resolve;
        })
      );
      const view = renderWorkspace({ variant: 'new-project' });
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Keep my draft' },
      });
      fireEvent.click(screen.getByText('Attach draft'));
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
      expect(mocks.pageState.setActiveWorkspaceTab).not.toHaveBeenCalled();

      // New session clears selection without changing Space/tab or unmounting
      // Workspace. A different selection likewise belongs to the newer intent.
      mocks.projectState.activeProjectId = activeProjectId;
      view.rerender(
        <MemoryRouter>
          <Workspace variant="new-project" />
        </MemoryRouter>
      );
      await act(async () => accept());

      expect(mocks.pageState.setActiveWorkspaceTab).not.toHaveBeenCalled();
      expect(screen.getByLabelText('workspace-message')).toHaveValue(
        'Keep my draft'
      );
      expect(screen.getByText('draft.txt')).toBeInTheDocument();
      expect(screen.getByText('Send')).not.toBeDisabled();
      // The admitted submission still settles only its own run-local state.
      expect(mocks.newChatState.setHasWaitComfirm).toHaveBeenCalledWith(
        'new-task',
        true
      );
      expect(mocks.newSetAttaches).toHaveBeenLastCalledWith('new-task', []);
    }
  );

  it.each([20, 22])(
    'does not assign departed account key denial %s to the new account',
    async (code) => {
      mocks.modelType = 'cloud';
      setUsageModelType('cloud');
      let reject!: (error: Error) => void;
      mocks.newStartTask.mockReturnValue(
        new Promise<void>((_resolve, rejectPromise) => {
          reject = rejectPromise;
        })
      );
      const view = renderWorkspace();
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Start account A work' },
      });
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
      expect(mocks.newStartTask.mock.calls[0][6]).toBeUndefined();

      view.unmount();
      mocks.auth = { token: 'fixture-b', user_id: 202 };
      setUsageAccount('202');
      await act(async () => {
        // The HTTP layer keeps A's request identity; startTask passes its
        // sanitized rejection to the Workspace catch without an executionId.
        reportError({ code }, { modelType: 'cloud' }, '101');
        reject(
          Object.assign(new Error(errorCopy('credits')), {
            usageReason: 'credits',
            response: { data: { code } },
          })
        );
      });

      expect(useUsageNoticeStore.getState()).toMatchObject({
        account: '202',
        incidents: [],
      });
      expect(notifyError).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    }
  );

  it.each([null, '101'])(
    'uses current auth when the usage account is %s after logout or account change',
    async (usageAccount) => {
      mocks.modelType = 'cloud';
      setUsageModelType('cloud');
      let reject!: (error: Error) => void;
      mocks.newStartTask.mockReturnValue(
        new Promise<void>((_resolve, rejectPromise) => {
          reject = rejectPromise;
        })
      );
      renderWorkspace();
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Pending A work' },
      });
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));

      // Auth updates synchronously, whereas useUsageNotices runs in an effect.
      mocks.auth =
        usageAccount === null
          ? { token: '', user_id: null }
          : { token: 'fixture-b', user_id: 202 };
      setUsageAccount(usageAccount);
      await act(async () => reject(new Error(errorCopy('credits'))));

      expect(notifyError).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(useUsageNoticeStore.getState().incidents).toEqual([]);
    }
  );

  it.each([20, 22])(
    'keeps the current account key denial %s actionable and deduplicated',
    async (code) => {
      mocks.modelType = 'cloud';
      setUsageModelType('cloud');
      mocks.newStartTask.mockImplementation(async () => {
        reportError({ code }, { modelType: 'cloud' }, '101');
        throw Object.assign(new Error(errorCopy('credits')), {
          usageReason: 'credits',
          response: { data: { code } },
        });
      });
      renderWorkspace();
      fireEvent.change(screen.getByLabelText('workspace-message'), {
        target: { value: 'Keep this rejected draft' },
      });
      fireEvent.click(screen.getByText('Attach draft'));
      fireEvent.click(screen.getByText('Send'));

      await waitFor(() =>
        expect(notifyError).toHaveBeenCalledWith(
          expect.objectContaining({
            message: errorCopy('credits'),
            usageReason: 'credits',
            response: { data: { code } },
          })
        )
      );
      expect(useUsageNoticeStore.getState()).toMatchObject({
        account: '101',
        incidents: [{ reason: 'credits' }],
      });
      expect(toast.error).toHaveBeenCalledTimes(1);
      // The toast is the one live notice; the composer shows it once dismissed.
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      act(() => acknowledgeUsageNotice());
      expect(screen.getByRole('alert')).toHaveTextContent(errorCopy('credits'));
      // The user stays in the new Session; the message waits in its composer.
      expect(mocks.pageState.setActiveWorkspaceTab).toHaveBeenLastCalledWith(
        'project'
      );
      expect(sessionDraftText('new-project')).toBe('Keep this rejected draft');
    }
  );

  it('blocks known cloud limits before creating a Session and allows switching to a custom model', async () => {
    mocks.modelType = 'cloud';
    mocks.modelConfig.cloudUsageLimitReached = true;
    useUsageNoticeStore.setState({ incidents: [{ reason: 'credits' }] });
    const view = renderWorkspace({ variant: 'new-project' });
    expect(screen.getByLabelText('workspace-message')).toBeDisabled();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(
      screen.getByTestId('workspace-bottom-box-footer-props')
    ).toHaveAttribute('data-model-disabled', 'false');
    fireEvent.click(screen.getByText('Send'));
    expect(createSyncedProjectInSpace).not.toHaveBeenCalled();

    mocks.modelType = 'custom';
    view.rerender(
      <MemoryRouter>
        <Workspace variant="new-project" />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(screen.getByLabelText('workspace-message')).not.toBeDisabled()
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Use my custom model' },
    });
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
  });

  it('shares the projectless interactive footer across Workspace and New session', () => {
    const workspace = renderWorkspace();

    expect(
      screen.getByTestId('workspace-bottom-box-footer-props')
    ).toHaveAttribute('data-interactive', 'true');
    expect(
      screen.getByTestId('workspace-bottom-box-footer-props')
    ).toHaveAttribute('data-project-id', '');

    workspace.unmount();
    renderWorkspace({ variant: 'new-project' });

    expect(
      screen.getByTestId('workspace-bottom-box-footer-props')
    ).toHaveAttribute('data-interactive', 'true');
    expect(
      screen.getByTestId('workspace-bottom-box-footer-props')
    ).toHaveAttribute('data-project-id', '');
  });

  it('inherits the configured thinking effort when the composer is untouched', async () => {
    mocks.projectState.getComposerThinkingEffort.mockReturnValue(undefined);
    renderWorkspace();

    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Use the configured effort' },
    });
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => {
      expect(createSyncedProjectInSpace).toHaveBeenCalledTimes(1);
    });
    const createInput = vi.mocked(createSyncedProjectInSpace).mock.calls[0][0];
    expect(createInput.metadata).toEqual({
      createdFrom: 'workspace_direct_chat',
    });
  });

  it('does not show a Workspace Profile control in the header', () => {
    renderWorkspace();

    expect(
      screen.queryByRole('button', { name: 'layout.workspace-profile' })
    ).not.toBeInTheDocument();
  });

  it('centers the composer without Workspace management subpages', () => {
    renderWorkspace();

    expect(
      screen.queryByRole('complementary', { name: 'Workspace management' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Space settings' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Memory settings' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /All projects/ })
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Workspace header')).toHaveClass(
      'flex-1',
      'items-center'
    );
  });

  it('centres one short welcome heading above the composer', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    const { container } = renderWorkspace();
    random.mockRestore();

    const welcome = screen.getByRole('heading', {
      level: 1,
      name: "Let's cowork on something",
    });
    expect(welcome).toHaveClass(
      'justify-center',
      'flex-col',
      '@min-[40rem]:flex-row',
      'mb-ds-24',
      'text-ds-text-display'
    );
    // The Eigent icon leads the line and stays out of its accessible name.
    const icon = welcome.querySelector('[data-eigent-app-icon]');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    // Tile and mark use theme tokens, so they swap in dark mode.
    expect(icon?.querySelector('.fill-ds-ink-default-default')).not.toBeNull();
    expect(
      icon?.querySelector('.fill-ds-neutral-subtle-default')
    ).not.toBeNull();
    expect(welcome.firstElementChild).toBe(icon);
    expect(screen.getByText("Let's cowork on something")).toHaveClass(
      'font-display'
    );
    expect(welcome.nextElementSibling).toBe(
      container.querySelector('[data-workspace-bottom-box]')
    );
  });

  it('offers a dismissible setup checklist on Home before the first session', async () => {
    const key =
      'eigent.getStarted.dismissed.' + getAccountEnvironmentKey(getAuthStore());
    try {
      mocks.pageState.shellPlace = 'home';
      const view = renderWorkspace({ variant: 'new-project' });
      expect(screen.getByRole('region', { name: 'Get started' })).toBeVisible();
      const tools = await screen.findByRole('button', {
        name: /Connect tools .*Completed/,
      });
      fireEvent.click(tools);
      expect(useSettingsStore.getState().activeSection).toBe('connectors');
      fireEvent.click(
        screen.getByRole('button', { name: /Set up your model.*Completed/ })
      );
      expect(useSettingsStore.getState().activeSection).toBe('models');
      fireEvent.click(
        screen.getByRole('button', { name: 'Start your first session' })
      );
      expect(screen.getByLabelText('workspace-message')).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      view.unmount();
      renderWorkspace({ variant: 'new-project' });
      expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
    } finally {
      mocks.pageState.shellPlace = 'space';
      useSettingsStore.getState().closeSettings();
      localStorage.removeItem(key);
    }
  });

  it('hides setup on Space pages and on Home after starting a session', () => {
    const space = renderWorkspace({ variant: 'new-project' });
    expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
    space.unmount();
    try {
      mocks.pageState.shellPlace = 'home';
      mocks.spaceState.projectIdIndex = { 'project-1': 'space-1' };
      renderWorkspace({ variant: 'new-project' });
      expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
    } finally {
      mocks.pageState.shellPlace = 'space';
      mocks.spaceState.projectIdIndex = {};
    }
  });

  it('fills the composer from a starter use case below it', () => {
    const { container } = renderWorkspace();

    const useCases = container.querySelector('[data-workspace-use-cases]');
    expect(
      container
        .querySelector('[data-workspace-bottom-box]')
        ?.compareDocumentPosition(useCases as Node)
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    fireEvent.click(
      screen.getByRole('button', { name: /Explore this folder/ })
    );
    expect(screen.getByLabelText('workspace-message')).toHaveValue(
      'Go through the files in this folder and tell me what we could work on together.'
    );
  });

  it('shows starter use cases only while the user has at most one Space', () => {
    const spaces = mocks.spaceState.spaces as Record<string, unknown>;
    const second = {
      id: 'space-2',
      sourceType: 'blank',
      rootPath: undefined,
      status: 'archived',
    };
    spaces['space-2'] = second;
    try {
      const archivedView = renderWorkspace();
      expect(
        archivedView.container.querySelector('[data-workspace-use-cases]')
      ).not.toBeNull();
      archivedView.unmount();

      second.status = 'active';
      const { container } = renderWorkspace();
      expect(container.querySelector('[data-workspace-use-cases]')).toBeNull();

      window.localStorage.setItem('eigent.starterUseCases', 'show');
      const forced = renderWorkspace();
      expect(
        forced.container.querySelector('[data-workspace-use-cases]')
      ).not.toBeNull();
    } finally {
      window.localStorage.removeItem('eigent.starterUseCases');
      delete spaces['space-2'];
    }
  });

  it('shows starter use cases only to a user with no Session yet', () => {
    const state = mocks.spaceState;
    try {
      state.projectIdIndex = { 'project-old': 'space-1' };
      const returning = renderWorkspace();
      expect(
        returning.container.querySelector('[data-workspace-use-cases]')
      ).toBeNull();
      returning.unmount();

      // Until the Space's Sessions load, nobody is known to be new.
      state.projectIdIndex = {};
      state.projectsSyncedAt = {};
      const loading = renderWorkspace();
      expect(
        loading.container.querySelector('[data-workspace-use-cases]')
      ).toBeNull();
      loading.unmount();

      state.projectsSyncedAt = { 'space-1': 1 };
      const { container } = renderWorkspace();
      expect(
        container.querySelector('[data-workspace-use-cases]')
      ).not.toBeNull();
    } finally {
      state.projectIdIndex = {};
      state.projectsSyncedAt = { 'space-1': 1 };
    }
  });

  it('opens all use cases in the Session preview browser', () => {
    mocks.sessionPane = {
      projectId: null,
      previewScopeId: 'new-session-draft',
    };
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      renderWorkspace({ variant: 'new-project', embedded: true });
      fireEvent.click(screen.getByRole('button', { name: 'View more' }));

      expect(mocks.pageState.openBrowserPreview).toHaveBeenCalledWith(
        'https://www.eigent.ai/use-cases',
        'new-session-draft'
      );
      expect(open).not.toHaveBeenCalled();
    } finally {
      mocks.sessionPane = undefined;
      open.mockRestore();
    }
  });

  it('opens on the composer without a Cowork title row', () => {
    const { container } = renderWorkspace();

    expect(screen.queryByText('Space switch')).not.toBeInTheDocument();
    expect(screen.queryByText('Cowork with')).not.toBeInTheDocument();
    expect(
      container.querySelector('[data-workspace-cowork-row]')
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Workspace header')).toHaveClass(
      'flex-1',
      'items-center',
      'gap-0'
    );
    expect(
      container.querySelector('[data-workspace-input-section]')
    ).toHaveClass('items-center', 'p-4');
    expect(
      container.querySelector('[data-workspace-bottom-box]')
    ).not.toBeNull();
  });

  it('uses the same composer for the new-project variant', () => {
    const { container } = renderWorkspace({
      variant: 'new-project',
      embedded: true,
    });

    expect(screen.queryByText('Cowork with')).not.toBeInTheDocument();
    expect(screen.queryByText('Space switch')).not.toBeInTheDocument();
    expect(container.querySelector('#workspace-bottom-group')).toBeNull();
    expect(screen.getByLabelText('Workspace header')).toHaveClass(
      'flex-1',
      'items-center',
      'gap-0'
    );
  });

  it('shows a blocked workspace operation in a new Session before its first message', async () => {
    mocks.spaceState.spaces['space-1'].rootPath = '/tmp/space-1';
    mocks.auth = { token: 'fixture-a', user_id: 101, email: 'u@example.com' };
    mocks.fetchGitStatus.mockResolvedValue({
      space_id: 'space-1',
      enabled: true,
      blocked_operations: [
        {
          intent_id: `gitintent_${'1'.repeat(32)}`,
          run_id: 'run-1',
          project_id: 'old-project',
          status: 'needs_attention',
          scope: 'exact_path',
          relative_path: 'notes.md',
          trigger: 'filesystem.edit',
          created_at: 1,
          updated_at: 2,
          actionable: true,
          can_checkpoint: true,
          repo_state_digest: 'c'.repeat(64),
        },
      ],
    });

    renderWorkspace({ variant: 'new-project', embedded: true });

    expect(
      await screen.findByText('Blocked workspace operation')
    ).toBeInTheDocument();
    expect(mocks.fetchGitStatus).toHaveBeenCalledWith('space-1', {
      email: 'u@example.com',
      userId: 101,
    });
    expect(
      screen.getByRole('button', { name: 'Save as checkpoint' })
    ).toBeEnabled();
  });

  it('shows the agents button beside "+" only in Workforce mode', () => {
    const singleAgentView = renderWorkspace({ sessionMode: 'single-agent' });
    expect(
      singleAgentView.container.querySelector('[data-workforce-agents-trigger]')
    ).toBeNull();

    singleAgentView.unmount();
    const workforceView = renderWorkspace({ sessionMode: 'workforce' });
    const trigger = workforceView.container.querySelector(
      '[data-workforce-agents-trigger]'
    );
    expect(trigger).not.toBeNull();
    expect(trigger).toHaveAccessibleName(/\d+ agents?/);
  });

  it('guards against duplicate submissions while project creation is pending', async () => {
    let resolveCreation:
      ((value: { projectId: string; spaceId: string }) => void) | undefined;
    vi.mocked(createSyncedProjectInSpace).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreation = resolve;
        })
    );
    renderWorkspace();

    fireEvent.change(screen.getByLabelText('workspace-message'), {
      target: { value: 'Only once' },
    });
    fireEvent.click(screen.getByText('Send'));
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() =>
      expect(createSyncedProjectInSpace).toHaveBeenCalledTimes(1)
    );
    resolveCreation?.({ projectId: 'new-project', spaceId: 'space-1' });
    await waitFor(() => expect(mocks.newStartTask).toHaveBeenCalledTimes(1));
  });
});
