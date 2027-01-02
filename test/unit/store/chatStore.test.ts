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
 * ChatStore Unit Tests - Core Functionality
 *
 * Tests basic chatStore operations:
 * - Task creation and removal
 * - Status management
 * - Token tracking
 * - Message handling
 */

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
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { v104GuiInputEvents } from '../../fixtures/v104GuiInput';

// Mock dependencies - moved to top before other imports
vi.mock('@/api/http', async () => {
  const { fetchEventSource } = await import('@microsoft/fetch-event-source');
  const getBaseURL = vi.fn(() => Promise.resolve('http://localhost:8000'));

  return {
    fetchGet: vi.fn(),
    fetchPost: vi.fn(),
    fetchPut: vi.fn(),
    getBaseURL,
    proxyFetchPost: vi.fn(() => Promise.resolve({ id: 'mock-history-id' })),
    proxyFetchPut: vi.fn(),
    proxyFetchGet: vi.fn(() =>
      Promise.resolve({
        value: '',
        api_url: '',
        items: [],
        warning_code: null,
      })
    ),
    uploadFile: vi.fn(),
    fetchDelete: vi.fn(),
    waitForBackendReady: vi.fn(() => Promise.resolve(true)),
    sseTransport: vi.fn(async (options: any) => {
      const baseURL = await getBaseURL();
      const fullUrl =
        options.url.startsWith('http://') || options.url.startsWith('https://')
          ? options.url
          : `${baseURL}${options.url}`;
      const body =
        typeof options.body === 'string'
          ? options.body
          : options.body
            ? JSON.stringify(options.body)
            : undefined;

      await fetchEventSource(fullUrl, {
        method: options.method || 'POST',
        openWhenHidden: options.openWhenHidden ?? true,
        signal: options.signal,
        headers: options.extraHeaders ?? {},
        body,
        onmessage: options.onmessage,
        onopen: options.onopen,
        onerror: options.onerror,
        onclose: options.onclose,
      });
    }),
  };
});

vi.mock('@microsoft/fetch-event-source', () => ({
  fetchEventSource: vi.fn(),
}));

vi.mock('@/service/triggerApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/service/triggerApi')>()),
  proxyUpdateTriggerExecution: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../../src/store/authStore', () => ({
  useAuthStore: {
    token: null,
    username: null,
    email: null,
    user_id: null,
    appearance: 'light',
    language: 'system',
    isFirstLaunch: true,
    modelType: 'cloud' as const,
    cloud_model_type: 'gpt-5.4' as const,
    initState: 'carousel' as const,
    share_token: null,
    workerListData: {},
  },
  getAuthStore: vi.fn(() => ({
    token: null,
    username: null,
    email: null,
    user_id: null,
    appearance: 'light',
    language: 'system',
    isFirstLaunch: true,
    modelType: 'cloud' as const,
    cloud_model_type: 'gpt-5.4' as const,
    initState: 'carousel' as const,
    share_token: null,
    workerListData: {},
  })),
  useWorkerList: vi.fn(() => []),
  getWorkerList: vi.fn(() => []),
}));

vi.mock('../../../src/store/projectStore', () => ({
  useProjectStore: {
    getState: vi.fn(() => ({
      activeProjectId: null,
      getHistoryId: () => null,
      getProjectById: (projectId: string) => ({
        id: projectId,
        mode: 'single-agent',
      }),
    })),
  },
}));

import {
  fetchDelete,
  fetchGet,
  fetchPost,
  fetchPut,
  proxyFetchGet,
  proxyFetchPost,
  proxyFetchPut,
  waitForBackendReady,
} from '@/api/http';
import { presentChatSemanticEntities } from '@/components/ChatBox/EventTimeline/presentationPolicy';
import { RUN_STREAM_REOPENED_EVENT } from '@/lib/events/durableRunEvents';
import { selectRenderableChatNodes } from '@/lib/projector/chat';
import {
  composeTimelineRuns,
  reconcileTimelineRuns,
} from '@/lib/projector/chat/presentation';
import { settleTaskElapsedMs } from '@/lib/taskDuration';
import { takeControlOfTask } from '@/lib/taskRuntimeControl';
import { proxyUpdateTriggerExecution } from '@/service/triggerApi';
import { getAuthStore } from '@/store/authStore';
import { isChatEventTimelineEnabled } from '@/store/chatEventProjectionBridge';
import { getSessionPreviewSlice, usePageTabStore } from '@/store/pageTabStore';
import {
  getProjectEventStore,
  releaseProjectEventStore,
} from '@/store/projectEventStore';
import { setUsageAccount, useUsageNoticeStore } from '@/store/usageNoticeStore';
import { fetchEventSource } from '@microsoft/fetch-event-source';
import { toast } from 'sonner';
import { generateUniqueId } from '../../../src/lib';
import {
  runDomainEventHub,
  runEventIngressRegistry,
  runProjectionStore,
} from '../../../src/lib/runEvents';
import {
  closeIdleSSEConnectionsForTasks,
  closeSSEConnectionsForTasks,
  collectTaskUploadFiles,
  createChatStoreInstance,
  extractEndPayloadText,
  extractFinalOutputFileList,
  getIdleSSETransportTaskId,
  hasActiveSSEConnection,
  hasAnyActiveLegacySSEConnection,
  hasSSETransportForTasks,
  injectHost,
  mergeFileInfoLists,
  normalizeTaskArtifactFileList,
  resolveConfirmedUserMessageContent,
  resolveEndMessageText,
  resolveRunOutputFileList,
  settleLegacyTaskFromCanonicalTerminal,
  useChatStore,
  waitForIdleSSEDisplayTail,
} from '../../../src/store/chatStore';
import { useProjectStore } from '../../../src/store/projectStore';
import { ExecutionStatus } from '../../../src/types';
import {
  AgentStep,
  ChatTaskStatus,
  SessionMode,
  type SessionModeType,
} from '../../../src/types/constants';
import completedRunDisplay from '../../fixtures/completed-run-display.json';
import completedSingleAgentDisplay from '../../fixtures/completed-single-agent-display.json';

// Mock electron IPC
(global as any).ipcRenderer = {
  invoke: vi.fn((channel, ..._args) => {
    if (channel === 'get-system-language') return Promise.resolve('en');
    if (channel === 'get-browser-port') return Promise.resolve(9222);
    if (channel === 'get-env-path') return Promise.resolve('/path/to/env');
    if (channel === 'mcp-list') return Promise.resolve({});
    return Promise.resolve();
  }),
};

describe('ChatStore - Core Functionality', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('saves plan edits to the supplied non-active Session', async () => {
    const store = createChatStoreInstance();
    store.getState().create('pane-run');
    store
      .getState()
      .setTaskInfo('pane-run', [
        { id: 'step', content: 'Keep the plan scoped' },
      ] as any);
    vi.mocked(fetchPut).mockResolvedValueOnce({});
    await store.getState().savePlan('pane-run', 'pane-b');
    expect(fetchPut).toHaveBeenCalledWith('/task/pane-b', {
      task: [expect.objectContaining({ content: 'Keep the plan scoped' })],
    });
  });

  describe('Confirmed user prompt resolution', () => {
    it('uses the optimistic user message when it exists', () => {
      expect(
        resolveConfirmedUserMessageContent({
          lastMessageContent: 'current typed prompt',
          messageContent: 'first prompt',
          question: 'backend current prompt',
          isFollowUpConfirm: true,
        })
      ).toBe('current typed prompt');
    });

    it('uses the SSE question for follow-up confirms before stale startTask content', () => {
      expect(
        resolveConfirmedUserMessageContent({
          messageContent: 'first prompt',
          question: 'follow-up prompt',
          isFollowUpConfirm: true,
        })
      ).toBe('follow-up prompt');
    });

    it('keeps first-run confirms on the captured startTask content before question', () => {
      expect(
        resolveConfirmedUserMessageContent({
          messageContent: 'first prompt',
          question: 'backend confirmed prompt',
          isFollowUpConfirm: false,
        })
      ).toBe('first prompt');
    });
  });

  describe('Cached task hydration', () => {
    it('does not resurrect a stale human-reply wait', () => {
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create();
      const cachedTask = {
        ...result.current.getState().tasks[taskId],
        activeAsk: 'Agents.single_agent',
        askList: [
          {
            id: 'queued-ask',
            role: 'agent',
            content: 'Old question',
            step: 'ask',
          },
        ],
        isPending: true,
      } as any;

      act(() => {
        result.current.getState().hydrateTask(taskId, cachedTask);
      });

      const hydrated = result.current.getState().tasks[taskId];
      expect(hydrated.activeAsk).toBe('');
      expect(hydrated.askList).toEqual([]);
      expect(hydrated.isPending).toBe(false);
    });
  });

  describe('END message resolution', () => {
    it('keeps non-empty END payload ahead of prior agent summaries', () => {
      expect(
        resolveEndMessageText('Final task output', [
          { step: 'agent_summary_end', summary: 'Older summary' },
        ] as any)
      ).toBe('Final task output');
    });

    it('extracts result-shaped END payloads', () => {
      expect(
        extractEndPayloadText({
          result: 'Final result from replay payload',
          tokens: 10,
        })
      ).toBe('Final result from replay payload');
    });

    it('falls back to completed subtask reports when END payload is empty', () => {
      expect(
        resolveEndMessageText('', [], {
          taskAssigning: [
            {
              tasks: [
                { report: 'Created INC0494320' },
                { report: 'Generated ticket report with 27 rows' },
              ],
            },
          ],
        } as any)
      ).toContain('Generated ticket report with 27 rows');
    });
  });

  describe('Final output file extraction', () => {
    it('normalizes the local artifact change index into previewable files', () => {
      const files = normalizeTaskArtifactFileList([
        {
          filename: 'final_report.md',
          path: '/Users/test/project/reports/final_report.md',
          relativePath: 'reports/final_report.md',
          changeType: 'changed',
          size: 1234,
          modifiedAt: 4567,
        },
        {
          filename: 'chart.png',
          path: '/Users/test/outputs/chart.png',
          relativePath: 'chart.png',
          changeType: 'generated',
        },
      ]);

      expect(files).toMatchObject([
        {
          name: 'final_report.md',
          type: 'md',
          relativePath: 'reports/final_report.md',
          artifactChange: 'changed',
          size: 1234,
          modifiedAt: 4567,
          isRemote: false,
        },
        {
          name: 'chart.png',
          type: 'png',
          artifactChange: 'generated',
          isRemote: false,
        },
      ]);
    });

    it('drops malformed and duplicate artifact index rows', () => {
      expect(
        normalizeTaskArtifactFileList([
          { filename: 'a.csv', path: '/tmp/a.csv', relativePath: 'a.csv' },
          { filename: 'a.csv', path: '/tmp/other.csv', relativePath: 'a.csv' },
          { filename: 'missing.txt' },
        ])
      ).toHaveLength(1);
    });

    it('keeps an existing preview path while adding artifact change metadata', () => {
      const [file] = mergeFileInfoLists(
        [
          {
            name: 'report.md',
            path: 'http://localhost/files/stream?path=report.md',
            type: 'md',
            isRemote: true,
          },
        ],
        [
          {
            name: 'report.md',
            path: '/Users/test/project/report.md',
            type: 'md',
            relativePath: 'report.md',
            artifactChange: 'changed',
            size: 2048,
            modifiedAt: 123456,
          },
        ]
      );

      expect(file).toMatchObject({
        path: 'http://localhost/files/stream?path=report.md',
        relativePath: 'report.md',
        artifactChange: 'changed',
        size: 2048,
        modifiedAt: 123456,
        isRemote: true,
      });
    });

    it('extracts sandbox paths without treating the scheme suffix as a drive', () => {
      const files = extractFinalOutputFileList(
        'Created [CSV](sandbox:/Users/test/eigent/space_123/report.csv).'
      );

      expect(files).toMatchObject([
        {
          name: 'report.csv',
          path: '/Users/test/eigent/space_123/report.csv',
          type: 'csv',
          isRemote: false,
        },
      ]);
    });

    it('keeps supported absolute POSIX and Windows paths', () => {
      const files = extractFinalOutputFileList(
        'Outputs: /Users/test/report.md and C:\\Users\\test\\report.xlsx'
      );

      expect(files.map((file) => file.path)).toEqual([
        '/Users/test/report.md',
        'C:/Users/test/report.xlsx',
      ]);
    });

    it('does not turn unknown schemes or embedded drive-like text into paths', () => {
      const files = extractFinalOutputFileList(
        [
          'unknown:/Users/test/report.csv',
          'wordC:/Users/test/report.md',
          'https://example.com/report.csv',
          'file:///Users/test/report.md',
        ].join(' ')
      );

      expect(files).toEqual([]);
    });

    it('still builds project stream URLs for project-scoped outputs', () => {
      const [file] = extractFinalOutputFileList(
        'sandbox:/tmp/project_42/results/report.csv',
        '42',
        'dev@example.com',
        'http://localhost:5001/'
      );

      expect(file).toMatchObject({
        path: 'http://localhost:5001/files/stream?path=results%2Freport.csv&project_id=42&email=dev%40example.com',
        relativePath: 'results/report.csv',
        isRemote: true,
      });
    });

    it('replaces a legacy x-prefixed path when replaying old output cards', () => {
      const extractedFiles = extractFinalOutputFileList(
        'sandbox:/Users/test/eigent/space_123/report.csv'
      );
      const mergedFiles = mergeFileInfoLists(
        [
          {
            name: 'report.csv',
            path: 'x:/Users/test/eigent/space_123/report.csv',
            type: 'csv',
            isRemote: false,
          },
        ],
        extractedFiles
      );

      expect(mergedFiles).toMatchObject([
        {
          name: 'report.csv',
          path: '/Users/test/eigent/space_123/report.csv',
          type: 'csv',
          isRemote: false,
        },
      ]);
    });

    it('does not replace an unrelated X drive path with the same file name', () => {
      const mergedFiles = mergeFileInfoLists(
        [
          {
            name: 'report.csv',
            path: 'X:/exports/report.csv',
            type: 'csv',
            isRemote: false,
          },
        ],
        [
          {
            name: 'report.csv',
            path: '/Users/test/report.csv',
            type: 'csv',
            isRemote: false,
          },
        ]
      );

      expect(mergedFiles[0].path).toBe('X:/exports/report.csv');
    });

    it('trusts an empty canonical artifact list over paths merely mentioned in the answer', () => {
      const files = resolveRunOutputFileList({
        writeEventFiles: [],
        artifactFiles: [],
        canonicalArtifactsAvailable: true,
        finalAnswerFiles: [
          {
            name: 'old-report.csv',
            path: '/Users/test/workspace/old-report.csv',
            type: 'csv',
          },
        ],
      });

      expect(files).toEqual([]);
    });

    it('drops empty write receipts from canonical output lists', () => {
      const output = {
        name: 'report.md',
        path: '/workspace/report.md',
        type: 'md',
      };
      expect(
        resolveRunOutputFileList({
          writeEventFiles: [{ name: '', path: '', type: 'File' }],
          artifactFiles: [output],
          canonicalArtifactsAvailable: true,
          finalAnswerFiles: [],
        })
      ).toEqual([output]);
    });

    it('keeps final-answer path extraction as a fallback without a canonical artifact index', () => {
      const finalAnswerFiles = [
        {
          name: 'remote-report.csv',
          path: 'https://example.test/remote-report.csv',
          type: 'csv',
          isRemote: true,
        },
      ];

      expect(
        resolveRunOutputFileList({
          writeEventFiles: [],
          artifactFiles: [],
          canonicalArtifactsAvailable: false,
          finalAnswerFiles,
        })
      ).toEqual(finalAnswerFiles);
    });
  });

  describe('Task Upload Files', () => {
    it('collects camel logs and unique explicit user attachments', () => {
      const uploadFiles = collectTaskUploadFiles(
        [
          {
            path: '/tmp/logs/ba4462e1/agent.log',
            name: 'agent.log',
            relativePath: 'ba4462e1',
            source: 'camel_log',
          },
          {
            path: '/tmp/project',
            name: 'project',
            isFolder: true,
            source: 'project_output',
          },
        ],
        [
          {
            id: 'msg-1',
            role: 'user',
            content: 'question',
            attaches: [
              {
                fileName: 'brief.pdf',
                filePath: '/Users/test/Documents/brief.pdf',
              },
              {
                fileName: 'report.md',
                filePath: '/tmp/project/report.md',
              },
            ],
          },
        ] as any,
        [
          {
            fileName: 'followup.csv',
            filePath: '/Users/test/Documents/followup.csv',
          },
        ]
      );

      expect(uploadFiles).toEqual([
        {
          path: '/tmp/logs/ba4462e1/agent.log',
          name: 'agent.log',
          uploadName: 'agent.log',
          logicalPath: 'ba4462e1/agent.log',
          source: 'camel_log',
        },
        {
          path: '/Users/test/Documents/brief.pdf',
          name: 'brief.pdf',
          uploadName: 'brief.pdf',
          logicalPath: 'brief.pdf',
          source: 'user_upload',
        },
        {
          path: '/tmp/project/report.md',
          name: 'report.md',
          uploadName: 'report.md',
          logicalPath: 'report.md',
          source: 'user_upload',
        },
        {
          path: '/Users/test/Documents/followup.csv',
          name: 'followup.csv',
          uploadName: 'followup.csv',
          logicalPath: 'followup.csv',
          source: 'user_upload',
        },
      ]);
    });

    it('skips remote attachment URLs and falls back to filename from path', () => {
      const uploadFiles = collectTaskUploadFiles(
        [],
        [
          {
            id: 'msg-2',
            role: 'user',
            content: 'question',
            attaches: [
              {
                fileName: '',
                filePath: 'C:\\Users\\test\\Desktop\\notes.txt',
              },
              {
                fileName: 'remote.pdf',
                filePath: 'https://example.com/remote.pdf',
              },
            ],
          },
        ] as any,
        []
      );

      expect(uploadFiles).toEqual([
        {
          path: 'C:\\Users\\test\\Desktop\\notes.txt',
          name: 'notes.txt',
          uploadName: 'notes.txt',
          logicalPath: 'notes.txt',
          source: 'user_upload',
        },
      ]);
    });

    it('leaves generated Artifact uploads to the durable Brain outbox', () => {
      const uploadFiles = collectTaskUploadFiles([], [], [], [
        {
          path: '/Users/test/.eigent/user_1/space_x/index.html',
          name: 'index.html',
          type: 'html',
        },
        {
          path: 'https://example.com/files/remote.html',
          name: 'remote.html',
          type: 'html',
        },
      ] as any);

      expect(uploadFiles).toEqual([]);
    });

    it('keeps camel log logical paths nested while uploading a basename', () => {
      const uploadFiles = collectTaskUploadFiles(
        [
          {
            path: '/Users/test/.eigent/user_1/project_p/task_t/camel_logs/agent/conv.json',
            name: 'conv.json',
            relativePath: 'agent',
            source: 'camel_log',
          },
        ],
        [],
        []
      );

      expect(uploadFiles).toEqual([
        {
          path: '/Users/test/.eigent/user_1/project_p/task_t/camel_logs/agent/conv.json',
          name: 'conv.json',
          uploadName: 'conv.json',
          logicalPath: 'agent/conv.json',
          source: 'camel_log',
        },
      ]);
    });

    it('never uploads files merely discovered in a selected folder or final answer', () => {
      const uploadFiles = collectTaskUploadFiles(
        [],
        [
          {
            id: 'agent-result',
            role: 'agent',
            content: 'I read the existing files.',
            fileList: [
              {
                path: '/Users/test/selected-folder/private.xlsx',
                name: 'private.xlsx',
                type: 'xlsx',
              },
            ],
          },
        ] as any,
        [],
        []
      );

      expect(uploadFiles).toEqual([]);
    });
  });

  describe('Task Creation', () => {
    it('should create a task with unique ID', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId1 = result.current.getState().create();
        const taskId2 = result.current.getState().create();

        expect(taskId1).toBeDefined();
        expect(taskId2).toBeDefined();
        expect(taskId1).not.toBe(taskId2);
        expect(result.current.getState().tasks[taskId1]).toBeDefined();
        expect(result.current.getState().tasks[taskId2]).toBeDefined();
      });
    });

    it('should create a task with custom ID', () => {
      const { result } = renderHook(() => useChatStore());
      const customId = 'custom-task-123';

      act(() => {
        const taskId = result.current.getState().create(customId);

        expect(taskId).toBe(customId);
        expect(result.current.getState().tasks[customId]).toBeDefined();
      });
    });

    it('should initialize task with correct default state', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();
        const task = result.current.getState().tasks[taskId];

        expect(task.status).toBe('pending');
        expect(task.messages).toEqual([]);
        expect(task.tokens).toBe(0);
        expect(task.isPending).toBe(false);
        expect(task.hasWaitComfirm).toBe(false);
        expect(task.progressValue).toBe(0);
        expect(task.taskInfo).toEqual([]);
        expect(task.taskRunning).toEqual([]);
        expect(task.taskAssigning).toEqual([]);
      });
    });

    it('should set task as active when created', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        expect(result.current.getState().activeTaskId).toBe(taskId);
      });
    });
  });

  describe('Task Removal', () => {
    it('should remove a task by ID', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();
        expect(result.current.getState().tasks[taskId]).toBeDefined();

        result.current.getState().removeTask(taskId);

        expect(result.current.getState().tasks[taskId]).toBeUndefined();
      });
    });

    it('should handle removing non-existent task gracefully', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        // Should not throw
        result.current.getState().removeTask('non-existent-id');
      });
    });

    it('should clear all tasks and create new one', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const _taskId1 = result.current.getState().create();
        const _taskId2 = result.current.getState().create();

        expect(Object.keys(result.current.getState().tasks)).toHaveLength(2);

        result.current.getState().clearTasks();

        const remainingTasks = Object.keys(result.current.getState().tasks);
        expect(remainingTasks).toHaveLength(1);
        expect(result.current.getState().activeTaskId).toBeDefined();
      });
    });
  });

  describe('Status Management', () => {
    it('should update task status correctly', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().setStatus(taskId, 'running');
        expect(result.current.getState().tasks[taskId].status).toBe('running');

        result.current.getState().setStatus(taskId, 'finished');
        expect(result.current.getState().tasks[taskId].status).toBe('finished');

        result.current.getState().setStatus(taskId, 'pause');
        expect(result.current.getState().tasks[taskId].status).toBe('pause');
      });
    });

    it('should set pending state independently of status', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().setIsPending(taskId, true);
        expect(result.current.getState().tasks[taskId].isPending).toBe(true);
        expect(result.current.getState().tasks[taskId].status).toBe('pending');

        result.current.getState().setStatus(taskId, 'running');
        expect(result.current.getState().tasks[taskId].isPending).toBe(true);
        expect(result.current.getState().tasks[taskId].status).toBe('running');
      });
    });
  });

  describe('Token Management', () => {
    it('should accumulate tokens correctly', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().addTokens(taskId, 100);
        expect(result.current.getState().getTokens(taskId)).toBe(100);

        result.current.getState().addTokens(taskId, 50);
        expect(result.current.getState().getTokens(taskId)).toBe(150);

        result.current.getState().addTokens(taskId, 250);
        expect(result.current.getState().getTokens(taskId)).toBe(400);
      });
    });

    it('should handle negative token additions', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().addTokens(taskId, 100);
        result.current.getState().addTokens(taskId, -50);

        expect(result.current.getState().getTokens(taskId)).toBe(50);
      });
    });

    it('should return 0 tokens for non-existent task', () => {
      const { result } = renderHook(() => useChatStore());

      expect(result.current.getState().getTokens('non-existent')).toBe(0);
    });

    it('should preserve tokens when creating new task with initial tokens', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId1 = result.current.getState().create();
        result.current.getState().addTokens(taskId1, 500);

        // Simulate new task in same project with accumulated tokens
        const taskId2 = result.current.getState().create();
        result.current.getState().addTokens(taskId2, 500); // Cumulative

        expect(result.current.getState().getTokens(taskId2)).toBe(500);
      });
    });
  });

  describe('Message Management', () => {
    it('should add messages to task', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().addMessages(taskId, {
          id: generateUniqueId(),
          role: 'user',
          content: 'Hello, world!',
        });

        expect(result.current.getState().tasks[taskId].messages).toHaveLength(
          1
        );
        expect(
          result.current.getState().tasks[taskId].messages[0].content
        ).toBe('Hello, world!');
      });
    });

    it('should maintain message order', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().addMessages(taskId, {
          id: '1',
          role: 'user',
          content: 'First',
        });
        result.current.getState().addMessages(taskId, {
          id: '2',
          role: 'agent',
          content: 'Second',
        });
        result.current.getState().addMessages(taskId, {
          id: '3',
          role: 'user',
          content: 'Third',
        });

        const messages = result.current.getState().tasks[taskId].messages;
        expect(messages).toHaveLength(3);
        expect(messages[0].content).toBe('First');
        expect(messages[1].content).toBe('Second');
        expect(messages[2].content).toBe('Third');
      });
    });

    it('should get last user message', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();
        result.current.getState().setActiveTaskId(taskId);

        result.current.getState().addMessages(taskId, {
          id: '1',
          role: 'user',
          content: 'First user message',
        });
        result.current.getState().addMessages(taskId, {
          id: '2',
          role: 'agent',
          content: 'Agent response',
        });
        result.current.getState().addMessages(taskId, {
          id: '3',
          role: 'user',
          content: 'Second user message',
        });

        const lastUserMessage = result.current.getState().getLastUserMessage();
        expect(lastUserMessage?.content).toBe('Second user message');
      });
    });

    it('should return null when no user messages exist', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();
        result.current.getState().setActiveTaskId(taskId);

        result.current.getState().addMessages(taskId, {
          id: '1',
          role: 'agent',
          content: 'Agent message',
        });

        const lastUserMessage = result.current.getState().getLastUserMessage();
        expect(lastUserMessage).toBeNull();
      });
    });

    it('should set messages replacing existing ones', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().addMessages(taskId, {
          id: '1',
          role: 'user',
          content: 'Original',
        });

        const newMessages = [
          { id: '2', role: 'user' as const, content: 'New 1' },
          { id: '3', role: 'agent' as const, content: 'New 2' },
        ];

        result.current.getState().setMessages(taskId, newMessages);

        expect(result.current.getState().tasks[taskId].messages).toHaveLength(
          2
        );
        expect(
          result.current.getState().tasks[taskId].messages[0].content
        ).toBe('New 1');
      });
    });
  });

  describe('Task Time Tracking', () => {
    it('should track task time', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();
        const startTime = Date.now();

        result.current.getState().setTaskTime(taskId, startTime);

        expect(result.current.getState().tasks[taskId].taskTime).toBe(
          startTime
        );
      });
    });

    it('should track elapsed time', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().setElapsed(taskId, 5000);

        expect(result.current.getState().tasks[taskId].elapsed).toBe(5000);
      });
    });

    it('should format task time correctly', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        // Test elapsed time formatting
        result.current.getState().setTaskTime(taskId, 0);
        result.current.getState().setElapsed(taskId, 3665000); // 1h 1m 5s

        const formatted = result.current
          .getState()
          .getFormattedTaskTime(taskId);
        expect(formatted).toBe('01:01:05');
      });
    });
  });

  describe('Progress Tracking', () => {
    it('should update progress value', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        result.current.getState().setProgressValue(taskId, 50);
        expect(result.current.getState().tasks[taskId].progressValue).toBe(50);

        result.current.getState().setProgressValue(taskId, 100);
        expect(result.current.getState().tasks[taskId].progressValue).toBe(100);
      });
    });

    it('should compute progress based on completed tasks', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const taskId = result.current.getState().create();

        // Set up task structure
        result.current.getState().setTaskRunning(taskId, [
          { id: '1', content: 'Task 1', status: 'completed' },
          { id: '2', content: 'Task 2', status: 'completed' },
          { id: '3', content: 'Task 3', status: 'running' },
          { id: '4', content: 'Task 4', status: 'waiting' },
        ] as any);

        result.current.getState().computedProgressValue(taskId);

        // 2 out of 4 = 50%
        expect(result.current.getState().tasks[taskId].progressValue).toBe(50);
      });
    });

    it('writes computed progress to the requested run instead of the active run', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        const historicalTaskId = result.current.getState().create('historical');
        const activeTaskId = result.current.getState().create('active');

        result.current.getState().setTaskRunning(historicalTaskId, [
          { id: '1', content: 'Done', status: 'completed' },
          { id: '2', content: 'Waiting', status: 'waiting' },
        ] as any);
        result.current.getState().computedProgressValue(historicalTaskId);

        expect(
          result.current.getState().tasks[historicalTaskId].progressValue
        ).toBe(50);
        expect(
          result.current.getState().tasks[activeTaskId].progressValue
        ).toBe(0);
      });
    });
  });

  describe('Update Counter', () => {
    it('should increment update count', () => {
      const { result } = renderHook(() => useChatStore());

      const initialCount = result.current.getState().updateCount;

      act(() => {
        result.current.getState().setUpdateCount();
      });

      expect(result.current.getState().updateCount).toBe(initialCount + 1);

      act(() => {
        result.current.getState().setUpdateCount();
      });

      expect(result.current.getState().updateCount).toBe(initialCount + 2);
    });
  });

  describe('Task startup', () => {
    it('rejects managed ownership before provider resolution or legacy SSE admission', async () => {
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create('managed-guard');
      sessionEntryGuard.mockRejectedValueOnce(
        new Error('managed_execution_required')
      );
      await expect(
        result.current
          .getState()
          .startTask(
            taskId,
            undefined,
            undefined,
            undefined,
            'kept draft',
            [],
            undefined,
            'project-1',
            'single-agent',
            { awaitAdmission: true }
          )
      ).rejects.toThrow('managed_execution_required');
      expect(proxyFetchGet).not.toHaveBeenCalled();
      expect(fetchPost).not.toHaveBeenCalled();
      expect(fetchEventSource).not.toHaveBeenCalled();
    });

    it('persists retired approval receipts through interruption, hydration and Resume', () => {
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create('approval-run');
      const request = {
        id: 'old-ask',
        role: 'agent' as const,
        content: 'Approve write?',
        step: AgentStep.ASK,
        interaction: {
          interaction_id: 'old-approval',
          interaction_type: 'approval' as const,
          run_id: taskId,
          version: 0,
          action_digest: 'old-digest',
        },
      };
      result.current.getState().setMessages(taskId, [request]);
      result.current
        .getState()
        .setActiveAskList(taskId, [{ ...request, id: 'queued-ask' }]);
      result.current.getState().setDurableRunStatus(taskId, 'interrupted');
      const saved = JSON.parse(
        JSON.stringify(result.current.getState().tasks[taskId].messages)
      );
      expect(saved[0].interaction.receipt).toEqual({
        runStatus: 'interrupted',
      });
      result.current.getState().setMessages(taskId, saved);
      result.current.getState().setDurableRunStatus(taskId, 'running');
      expect(
        result.current.getState().tasks[taskId].messages[0].interaction
      ).toMatchObject({
        interaction_id: 'old-approval',
        version: 0,
        action_digest: 'old-digest',
        receipt: { runStatus: 'interrupted' },
      });
      expect(
        result.current.getState().tasks[taskId].askList[0].interaction?.receipt
      ).toBeTruthy();
    });

    it('settles a live task from a canonical failure when legacy SSE ends without ERROR', () => {
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create('failed-run');
      result.current.getState().setStatus(taskId, ChatTaskStatus.RUNNING);
      result.current.getState().setIsPending(taskId, true);
      result.current.getState().setTaskTime(taskId, Date.now() - 1000);

      const event = {
        eventType: 'run.failed',
        payload: { message: 'Background preview did not stop.' },
      } as const;

      expect(
        settleLegacyTaskFromCanonicalTerminal(result.current, taskId, event)
      ).toBe(true);
      expect(
        settleLegacyTaskFromCanonicalTerminal(result.current, taskId, event)
      ).toBe(true);

      const task = result.current.getState().tasks[taskId];
      expect(task).toMatchObject({
        status: ChatTaskStatus.FINISHED,
        durableRunStatus: 'failed',
        isPending: false,
        taskTime: 0,
      });
      expect(task.elapsed).toBeGreaterThanOrEqual(1000);
      expect(
        task.messages.filter((message) =>
          message.content.includes('Background preview did not stop.')
        )
      ).toHaveLength(1);
    });

    it('settles the live ChatTask when the canonical stream reports run.failed', async () => {
      vi.mocked(proxyFetchGet).mockResolvedValue({
        value: 'test-cloud-key',
        api_url: 'https://models.example.test',
        items: [],
        warning_code: null,
      });
      runDomainEventHub.clear();
      runEventIngressRegistry.clear();

      let canonicalOnMessage:
        | ((event: { event?: string; id?: string; data: string }) => unknown)
        | undefined;
      vi.mocked(fetchEventSource).mockImplementation(async (url, options) => {
        const response = new Response('', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
        await options.onopen?.(response);
        if (String(url).includes('/runs/live-run/stream')) {
          canonicalOnMessage = options.onmessage as typeof canonicalOnMessage;
        }
        await new Promise<void>(() => {});
      });

      const { result } = renderHook(() => useChatStore());
      const getProjectStoreState = vi.mocked(useProjectStore.getState);
      const previousProjectStoreImplementation =
        getProjectStoreState.getMockImplementation();
      const appendInitChatStore = vi.fn(() => {
        const liveTaskId = result.current.getState().create('live-run');
        result.current.getState().setActiveTaskId(liveTaskId);
        return { taskId: liveTaskId, chatStore: result.current };
      });
      getProjectStoreState.mockReturnValue({
        activeProjectId: 'project-1',
        appendInitChatStore,
        getProjectById: () => ({
          id: 'project-1',
          mode: 'single',
          spaceId: 'space-1',
        }),
        getHistoryId: () => null,
        getAllChatStores: () => [],
        getProjectModel: () => null,
        setProjectModel: vi.fn(),
        setProjectSpace: vi.fn(),
        setHistoryId: vi.fn(),
        getProjectThinkingEffortOverride: () => undefined,
      } as any);

      await act(async () => {
        await result.current
          .getState()
          .startTask(
            'initial-task',
            undefined,
            undefined,
            undefined,
            'Create a game',
            [],
            undefined,
            'project-1',
            'single' as any
          );
      });
      await vi.waitFor(() => expect(canonicalOnMessage).toBeDefined());
      result.current.getState().setStatus('live-run', ChatTaskStatus.RUNNING);
      result.current.getState().setTaskTime('live-run', Date.now() - 1000);

      await canonicalOnMessage?.({
        event: 'run_event',
        id: '1',
        data: JSON.stringify({
          event_id: 'run-failed:live-run',
          event_type: 'run.failed',
          legacy_step: null,
          payload: { message: 'Background preview did not stop.' },
          project_id: 'project-1',
          run_id: 'live-run',
          sequence: 1,
          run_version: 1,
          created_at: Date.now() / 1000,
        }),
      });

      expect(result.current.getState().tasks['live-run']).toMatchObject({
        status: ChatTaskStatus.FINISHED,
        durableRunStatus: 'failed',
        isPending: false,
        taskTime: 0,
      });

      runEventIngressRegistry.clear();
      runDomainEventHub.clear();
      if (previousProjectStoreImplementation) {
        getProjectStoreState.mockImplementation(
          previousProjectStoreImplementation
        );
      }
    });

    describe('stream admission attachment ownership', () => {
      const projectStoreState = vi.mocked(useProjectStore.getState);
      let originalProjectStoreImplementation =
        projectStoreState.getMockImplementation();
      let originalStreamImplementation = vi
        .mocked(fetchEventSource)
        .getMockImplementation();
      let originalProxyGetImplementation = vi
        .mocked(proxyFetchGet)
        .getMockImplementation();
      let stores: ReturnType<typeof createChatStoreInstance>[] = [];

      const file = (name: string) => ({
        fileName: name,
        filePath: `/tmp/${name}`,
      });
      const response = () =>
        new Response('', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });

      beforeEach(() => {
        originalProjectStoreImplementation =
          projectStoreState.getMockImplementation();
        originalStreamImplementation = vi
          .mocked(fetchEventSource)
          .getMockImplementation();
        originalProxyGetImplementation = vi
          .mocked(proxyFetchGet)
          .getMockImplementation();
      });

      afterEach(() => {
        for (const store of stores)
          closeSSEConnectionsForTasks(Object.keys(store.getState().tasks));
        stores = [];
        runEventIngressRegistry.clear();
        runDomainEventHub.clear();
        runProjectionStore.clear();
        vi.mocked(waitForBackendReady).mockResolvedValue(true);
        if (originalProjectStoreImplementation)
          projectStoreState.mockImplementation(
            originalProjectStoreImplementation
          );
        vi.mocked(fetchEventSource).mockReset();
        if (originalStreamImplementation)
          vi.mocked(fetchEventSource).mockImplementation(
            originalStreamImplementation
          );
        if (originalProxyGetImplementation)
          vi.mocked(proxyFetchGet).mockImplementation(
            originalProxyGetImplementation
          );
      });

      const beginStartup = ({
        separateOwner = false,
        deferred = false,
        previousHistoryId = null as string | null,
        replay = false,
        resume = false,
        triggerExecutionId = undefined as string | undefined,
        sessionMode = SessionMode.SINGLE_AGENT as SessionModeType,
      } = {}) => {
        const caller = createChatStoreInstance();
        const owner = separateOwner ? createChatStoreInstance() : caller;
        stores.push(caller, ...(separateOwner ? [owner] : []));
        const runId = owner.getState().create('attachment-run');
        owner.getState().setAttaches(runId, [file('submitted.txt')] as any);
        if (deferred) {
          owner.getState().removeTask(runId);
          owner.getState().create('previous-run');
          owner.getState().addMessages('previous-run', {
            id: 'original',
            role: 'user',
            content: 'Original task',
          });
        }

        if (resume) {
          owner.getState().setStatus(runId, ChatTaskStatus.FINISHED);
          owner.getState().setDurableRunStatus(runId, 'interrupted');
          vi.mocked(fetchPost).mockResolvedValueOnce({
            attempt: { attempt_number: 2 },
          });
        }
        if (separateOwner) {
          caller.getState().create('caller-run');
          caller
            .getState()
            .setAttaches('caller-run', [file('caller.txt')] as any);
        }
        let releaseReady!: (ready: boolean) => void;
        if (!replay)
          vi.mocked(waitForBackendReady).mockReturnValueOnce(
            new Promise<boolean>((resolve) => {
              releaseReady = resolve;
            })
          );
        vi.mocked(proxyFetchGet).mockImplementation(async (url: string) =>
          url.includes('/snapshots')
            ? []
            : {
                value: 'test-cloud-key',
                api_url: 'https://models.example.test',
                items: [],
              }
        );
        const streams = new Map<string, any>();
        let finishStream!: () => void;
        vi.mocked(fetchEventSource).mockImplementation(async (url, options) => {
          streams.set(String(url), options);
          await new Promise<void>((resolve) => {
            if (
              String(url).includes('/playback/') ||
              String(url).endsWith('/chat')
            )
              finishStream = resolve;
          });
        });
        projectStoreState.mockReturnValue({
          activeProjectId: 'project-1',
          appendInitChatStore: () => ({ taskId: runId, chatStore: owner }),
          getChatStore: () => owner,
          getProjectById: () => ({
            id: 'project-1',
            mode: 'single',
            spaceId: 'space-1',
          }),
          getHistoryId: () => previousHistoryId,
          getAllChatStores: () => [{ chatId: 'primary', chatStore: owner }],
          setActiveChatStore: vi.fn(),
          getProjectModel: () => null,
          setProjectModel: vi.fn(),
          setProjectSpace: vi.fn(),
          setHistoryId: vi.fn(),
          getProjectThinkingEffortOverride: () => undefined,
        } as any);
        if (triggerExecutionId)
          owner.getState().setExecutionId(runId, triggerExecutionId);
        const admission = caller.getState().startTask(
          runId,
          replay ? 'replay' : undefined,
          undefined,
          undefined,
          resume ? undefined : 'Submit this task',
          resume ? undefined : ([file('submitted.txt')] as any),
          undefined,
          'project-1',
          sessionMode,
          replay
            ? undefined
            : {
                preserveTaskId: true,
                awaitAdmission: true,
                ...(deferred
                  ? {
                      deferPresentationUntilAdmission: true,
                    }
                  : {}),
                ...(resume
                  ? {
                      resumeRequestId: 'resume-existing-draft',
                      skipHistoryCreate: true,
                    }
                  : {}),
              }
        );
        const getStream = async () => {
          await vi.waitFor(() =>
            expect(
              [...streams.keys()].some((url) =>
                replay ? url.includes('/playback/') : url.endsWith('/chat')
              )
            ).toBe(true)
          );
          return [...streams.entries()].find(([url]) =>
            replay ? url.includes('/playback/') : url.endsWith('/chat')
          )![1];
        };
        return {
          caller,
          owner,
          runId,
          admission,
          getStream,
          releaseReady: (ready = true) => releaseReady(ready),
          finishStream: () => finishStream(),
        };
      };

      it.each(['readiness', 'model-key', 'history'])(
        'does not poll a never-admitted Trigger after %s failure and Failed ACK',
        async (failure) => {
          const executionId = `not-admitted-${failure}`;
          const api = await vi.importActual<
            typeof import('@/service/triggerApi')
          >('@/service/triggerApi');
          const startup = beginStartup({ triggerExecutionId: executionId });
          const rejected = startup.admission.catch((error) => error);
          const originalPost = vi
            .mocked(proxyFetchPost)
            .getMockImplementation()!;
          if (failure === 'model-key')
            vi.mocked(proxyFetchGet).mockResolvedValue({
              value: '',
              items: [],
            });
          if (failure === 'history')
            vi.mocked(proxyFetchPost).mockRejectedValueOnce(
              new Error('history unavailable')
            );
          try {
            startup.releaseReady(failure !== 'readiness');
            expect(await rejected).toBeInstanceOf(Error);
            expect(fetchEventSource).not.toHaveBeenCalled();
            vi.mocked(proxyFetchPut).mockResolvedValue({});
            await api.proxyUpdateTriggerExecution(executionId, {
              status: ExecutionStatus.Failed,
            });
            const bindings = JSON.parse(
              window.localStorage.getItem('eigent.trigger-run-bindings.v1') ||
                '[]'
            );
            expect(
              bindings.some(
                (binding: any) => binding.executionId === executionId
              )
            ).toBe(false);
            expect(
              window.localStorage.getItem(
                'eigent.trigger-terminal-outbox.v1'
              ) || ''
            ).not.toContain(executionId);
          } finally {
            vi.mocked(proxyFetchPost).mockImplementation(originalPost);
          }
        }
      );

      it('keeps an existing Run association when Resume fails local readiness', async () => {
        const originalResumePost = vi
          .mocked(fetchPost)
          .getMockImplementation()!;
        const executionId = 'existing-resume-trigger';
        const api = await vi.importActual<
          typeof import('@/service/triggerApi')
        >('@/service/triggerApi');
        api.trackTriggerExecutionRun(
          executionId,
          'project-1',
          'attachment-run'
        );
        const startup = beginStartup({
          resume: true,
          triggerExecutionId: executionId,
        });
        const rejected = startup.admission.catch((error) => error);
        startup.releaseReady(false);
        expect(await rejected).toBeInstanceOf(Error);
        expect(fetchEventSource).not.toHaveBeenCalled();
        expect(
          window.localStorage.getItem('eigent.trigger-run-bindings.v1')
        ).toContain(executionId);
        // Readiness prevented this one-shot Resume response from being used.
        vi.mocked(fetchPost).mockReset().mockImplementation(originalResumePost);
      });

      it('keeps a submitted Trigger association when admission fails ambiguously', async () => {
        const executionId = 'ambiguous-admission-trigger';
        const startup = beginStartup({ triggerExecutionId: executionId });
        const rejected = startup.admission.catch((error) => error);
        startup.releaseReady();
        const stream = await startup.getStream();
        const failure = new Error('network disconnected before response');
        expect(() => stream.onerror(failure)).toThrow();
        startup.finishStream();
        expect(await rejected).toBe(failure);
        expect(
          window.localStorage.getItem('eigent.trigger-run-bindings.v1')
        ).toContain(executionId);
      });

      it.each([false, true])(
        'sends the local timezone for resume=%s',
        async (resume) => {
          const startup = beginStartup({ resume });
          startup.releaseReady();
          const stream = await startup.getStream();
          expect(JSON.parse(stream.body).timezone).toBe(
            Intl.DateTimeFormat().resolvedOptions().timeZone
          );
          await stream.onopen(response());
          await startup.admission;
          startup.finishStream();
        }
      );

      it('keeps queued admission invisible and leaves the previous task selected after a busy refusal', async () => {
        const startup = beginStartup({ deferred: true });
        const outcome = startup.admission.catch((error) => error);
        expect(startup.owner.getState().activeTaskId).toBe('previous-run');
        expect(
          startup.owner.getState().tasks[startup.runId]?.messages ?? []
        ).toEqual([]);
        startup.releaseReady();
        const stream = await startup.getStream();
        const rejection = new Response(
          JSON.stringify({
            detail: { code: 'project_run_active', message: 'Still running' },
          }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );
        await expect(stream.onopen(rejection)).rejects.toMatchObject({
          code: 'project_run_active',
        });
        startup.finishStream();
        await outcome;
        expect(startup.owner.getState().activeTaskId).toBe('previous-run');
        expect(
          vi
            .mocked(proxyFetchPost)
            .mock.calls.filter(([path]) => path === '/api/v1/chat/history')
        ).toHaveLength(0);
        expect(startup.owner.getState().tasks[startup.runId]).toBeUndefined();
        expect(
          startup.owner
            .getState()
            .tasks['previous-run'].messages.map((m) => m.content)
        ).toEqual(['Original task']);
      });

      it('creates a queued cold task history after acceptance and never updates its predecessor', async () => {
        const startup = beginStartup({
          deferred: true,
          previousHistoryId: 'previous-history',
        });
        const project = projectStoreState();
        const getProject = project.getProjectById;
        project.getProjectById = (id: string) => ({
          ...getProject(id),
          name: 'Existing Session',
        });
        startup.releaseReady();
        const stream = await startup.getStream();
        expect(
          vi
            .mocked(proxyFetchPost)
            .mock.calls.filter(([path]) => path === '/api/v1/chat/history')
        ).toHaveLength(0);
        expect(project.setHistoryId).not.toHaveBeenCalled();
        await stream.onopen(response());
        await startup.admission;
        await stream.onmessage({
          data: JSON.stringify({
            step: AgentStep.CONFIRMED,
            data: { task_id: startup.runId, question: 'Submit this task' },
          }),
        });
        await stream.onmessage({
          data: JSON.stringify({
            step: AgentStep.PROJECT_METADATA,
            data: {
              task_id: startup.runId,
              project_name: 'Existing Session',
              project_summary: 'Follow-up summary',
            },
          }),
        });
        expect(proxyFetchPost).toHaveBeenCalledWith(
          '/api/v1/chat/history',
          expect.objectContaining({
            task_id: startup.runId,
            run_id: startup.runId,
            question: 'Submit this task',
          }),
          undefined,
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
        expect(project.setHistoryId).toHaveBeenCalledWith(
          'project-1',
          'mock-history-id'
        );
        expect(proxyFetchPut).toHaveBeenCalledWith(
          '/api/v1/chat/history/mock-history-id',
          expect.objectContaining({ summary: 'Follow-up summary' })
        );
        expect(proxyFetchPut).not.toHaveBeenCalledWith(
          '/api/v1/chat/history/previous-history',
          expect.anything()
        );
        await stream.onopen(response());
        expect(
          vi
            .mocked(proxyFetchPost)
            .mock.calls.filter(([path]) => path === '/api/v1/chat/history')
        ).toHaveLength(1);
        startup.finishStream();
      });

      it('acknowledges an accepted queue request while its history is delayed', async () => {
        const startup = beginStartup({
          deferred: true,
          previousHistoryId: 'previous-history',
        });
        let resolveHistory!: (value: unknown) => void;
        const originalPost = vi.mocked(proxyFetchPost).getMockImplementation()!;
        vi.mocked(proxyFetchPost).mockImplementation((url, ...args) =>
          url === '/api/v1/chat/history'
            ? new Promise((resolve) => {
                resolveHistory = resolve;
              })
            : originalPost(url, ...args)
        );
        try {
          startup.releaseReady();
          const stream = await startup.getStream();
          const opening = stream.onopen(response());
          await startup.admission;
          expect(startup.owner.getState().activeTaskId).toBe(startup.runId);
          expect(projectStoreState().setHistoryId).not.toHaveBeenCalled();
          resolveHistory({ id: 'queued-history' });
          await opening;
          expect(projectStoreState().setHistoryId).toHaveBeenCalledWith(
            'project-1',
            'queued-history'
          );
          startup.finishStream();
        } finally {
          vi.mocked(proxyFetchPost).mockImplementation(originalPost);
        }
      });

      it('keeps accepted queued work admitted when history fails and never falls back to the previous history', async () => {
        const startup = beginStartup({
          deferred: true,
          previousHistoryId: 'previous-history',
        });
        const project = projectStoreState();
        const getProject = project.getProjectById;
        project.getProjectById = (id: string) => ({
          ...getProject(id),
          name: 'Existing Session',
        });
        const originalPost = vi.mocked(proxyFetchPost).getMockImplementation()!;
        vi.mocked(proxyFetchPost).mockRejectedValueOnce(
          new Error('history service unavailable')
        );
        try {
          startup.releaseReady();
          const stream = await startup.getStream();
          await expect(stream.onopen(response())).resolves.toBeUndefined();
          await expect(startup.admission).resolves.toBeUndefined();
          await stream.onmessage({
            data: JSON.stringify({
              step: AgentStep.PROJECT_METADATA,
              data: {
                task_id: startup.runId,
                project_name: 'Existing Session',
                project_summary: 'Follow-up summary',
              },
            }),
          });
          await stream.onopen(response());
          expect(startup.owner.getState().activeTaskId).toBe(startup.runId);
          expect(
            startup.owner
              .getState()
              .tasks[startup.runId].messages.filter(
                (message) => message.role === 'user'
              )
          ).toHaveLength(1);
          expect(project.setHistoryId).not.toHaveBeenCalled();
          expect(proxyFetchPut).not.toHaveBeenCalled();
          expect(
            vi
              .mocked(proxyFetchPost)
              .mock.calls.filter(([path]) => path === '/api/v1/chat/history')
          ).toHaveLength(1);
          startup.finishStream();
        } finally {
          vi.mocked(proxyFetchPost).mockImplementation(originalPost);
        }
      });

      it.each([false, true])(
        'binds delayed history independently of viewed tasks and preserves a newer history (newer=%s)',
        async (newer) => {
          const startup = beginStartup({
            deferred: true,
            previousHistoryId: 'previous-history',
          });
          const project = projectStoreState();
          let resolveHistory!: (value: unknown) => void;
          const originalPost = vi
            .mocked(proxyFetchPost)
            .getMockImplementation()!;
          vi.mocked(proxyFetchPost).mockImplementation((url, ...args) =>
            url === '/api/v1/chat/history'
              ? new Promise((resolve) => {
                  resolveHistory = resolve;
                })
              : originalPost(url, ...args)
          );
          try {
            startup.releaseReady();
            const stream = await startup.getStream();
            const opening = stream.onopen(response());
            await startup.admission;
            startup.owner.getState().setActiveTaskId('previous-run');
            if (newer) project.getHistoryId = () => 'newer-history';
            resolveHistory({ id: 'queued-history' });
            await opening;
            if (newer) expect(project.setHistoryId).not.toHaveBeenCalled();
            else
              expect(project.setHistoryId).toHaveBeenCalledWith(
                'project-1',
                'queued-history'
              );
            startup.finishStream();
          } finally {
            vi.mocked(proxyFetchPost).mockImplementation(originalPost);
          }
        }
      );

      it('bounds a stalled accepted-task history request without undoing admission', async () => {
        const startup = beginStartup({
          deferred: true,
          previousHistoryId: 'previous-history',
        });
        const originalPost = vi.mocked(proxyFetchPost).getMockImplementation()!;
        vi.mocked(proxyFetchPost).mockImplementation((url, ...args) =>
          url === '/api/v1/chat/history'
            ? new Promise((_, reject) => {
                const options = args[2] as { signal: AbortSignal };
                options.signal.addEventListener(
                  'abort',
                  () => reject(new Error('history timed out')),
                  { once: true }
                );
              })
            : originalPost(url, ...args)
        );
        try {
          startup.releaseReady();
          const stream = await startup.getStream();
          vi.useFakeTimers();
          const opening = stream.onopen(response());
          await expect(startup.admission).resolves.toBeUndefined();
          await vi.advanceTimersByTimeAsync(5000);
          await expect(opening).resolves.toBeUndefined();
          expect(startup.owner.getState().activeTaskId).toBe(startup.runId);
          expect(projectStoreState().setHistoryId).not.toHaveBeenCalled();
          startup.finishStream();
        } finally {
          vi.useRealTimers();
          vi.mocked(proxyFetchPost).mockImplementation(originalPost);
        }
      });

      it('publishes a queued message once only after successful admission', async () => {
        const startup = beginStartup({ deferred: true });
        expect(startup.owner.getState().activeTaskId).toBe('previous-run');
        startup.releaseReady();
        const stream = await startup.getStream();
        await stream.onopen(response());
        await startup.admission;
        await stream.onopen(response());
        const state = startup.owner.getState();
        expect(state.activeTaskId).toBe(startup.runId);
        expect(
          state.tasks[startup.runId].messages.filter(
            (message) => message.role === 'user'
          )
        ).toEqual([
          expect.objectContaining({
            id: startup.runId,
            content: 'Submit this task',
          }),
        ]);
        startup.finishStream();
      });
      it.each([
        ['Use the browser to read the heading', false, true, false],
        ['Read the heading', true, true, false],
        ['Read the heading', true, false, false],
        ['Read the heading', true, true, true],
      ] as const)(
        'restores Resume browser access for %s (recorded=%s, available=%s)',
        async (prompt, usedBrowser, available, foreign) => {
          const originalFetch = vi.mocked(fetchGet).getMockImplementation();
          const invoke = vi.fn(async (channel: string) => {
            if (channel === 'get-browser-port') return 9222;
            if (channel === 'get-embedded-browser-runtime')
              return {
                port: 9222,
                targetAvailable: available,
                targets: available
                  ? [
                      {
                        url: 'about:blank#eigent-browser-toolkit=resume',
                        webContentsId: 7,
                      },
                    ]
                  : [],
              };
            if (channel === 'get-env-path') return '';
            return undefined;
          });
          injectHost({ ipcRenderer: { invoke } } as any);
          try {
            vi.mocked(fetchGet).mockResolvedValue({
              run_id: 'attachment-run',
              project_id: foreign ? 'foreign-session' : 'project-1',
              used_browser: usedBrowser,
            });
            const startup = beginStartup({ resume: true });
            startup.owner.getState().addMessages(startup.runId, {
              id: 'original',
              role: 'user',
              content: prompt,
            });
            startup.releaseReady();
            const stream = await startup.getStream();
            const body = JSON.parse(stream.body);
            expect(fetchGet).toHaveBeenCalledWith(
              '/runs/attachment-run',
              { include_browser_evidence: true },
              undefined,
              expect.objectContaining({ signal: expect.any(AbortSignal) })
            );
            if (foreign)
              expect(invoke).not.toHaveBeenCalledWith(
                'get-embedded-browser-runtime'
              );
            else
              expect(invoke).toHaveBeenCalledWith(
                'get-embedded-browser-runtime'
              );
            expect(body.cdp_browsers).toEqual(
              available && !foreign
                ? [
                    expect.objectContaining({
                      managedBy: 'electron',
                      targetUrl: 'about:blank#eigent-browser-toolkit=resume',
                    }),
                  ]
                : []
            );
            expect(body.browser_unavailable_on_resume).toBe(
              !available && !foreign
            );
            await stream.onopen(response());
            await startup.admission;
            startup.finishStream();
          } finally {
            injectHost(null);
            vi.mocked(fetchGet).mockReset();
            if (originalFetch)
              vi.mocked(fetchGet).mockImplementation(originalFetch);
          }
        }
      );

      it.each([
        [SessionMode.WORKFORCE, true],
        [SessionMode.SINGLE_AGENT, false],
      ] as const)(
        'sends Eigent browser targets for a %s Task with no browser words: %s',
        async (mode, expectTargets) => {
          const invoke = vi.fn(async (channel: string) => {
            if (channel === 'get-browser-port') return 9222;
            if (channel === 'get-embedded-browser-runtime')
              return {
                port: 9222,
                targetAvailable: true,
                targets: [
                  {
                    url: 'about:blank#eigent-browser-toolkit=workforce',
                    webContentsId: 9,
                  },
                ],
              };
            if (channel === 'get-env-path') return '';
            return undefined;
          });
          injectHost({ ipcRenderer: { invoke } } as any);
          try {
            const startup = beginStartup({ sessionMode: mode });
            startup.releaseReady();
            const stream = await startup.getStream();
            const body = JSON.parse(stream.body);
            // The Workforce always has the built-in Browser Agent worker,
            // so the prompt alone must not decide whether it gets a browser.
            expect(body.cdp_browsers).toEqual(
              expectTargets
                ? [
                    expect.objectContaining({
                      managedBy: 'electron',
                      targetUrl: 'about:blank#eigent-browser-toolkit=workforce',
                    }),
                  ]
                : []
            );
            if (expectTargets)
              expect(invoke).toHaveBeenCalledWith(
                'get-embedded-browser-runtime'
              );
            else
              expect(invoke).not.toHaveBeenCalledWith(
                'get-embedded-browser-runtime'
              );
            await stream.onopen(response());
            await startup.admission;
            startup.finishStream();
          } finally {
            injectHost(null);
          }
        }
      );

      it.each([
        ['Use the browser to read the heading', true, 'resolve'],
        ['Read the heading', false, 'resolve'],
        ['Read the heading', false, 'reject'],
      ] as const)(
        'bounds a stalled Resume browser hint for %s (browser=%s), ignores late %s',
        async (prompt, needsBrowser, lateOutcome) => {
          const originalFetch = vi.mocked(fetchGet).getMockImplementation();
          let resolveHint!: (value: unknown) => void;
          let rejectHint!: (error: Error) => void;
          let lookupSignal: AbortSignal | undefined;
          let lookupOptions: Parameters<typeof fetchGet>[3];
          let lookupStarted!: () => void;
          const requested = new Promise<void>((resolve) => {
            lookupStarted = resolve;
          });
          const hint = new Promise((resolve, reject) => {
            resolveHint = resolve;
            rejectHint = reject;
          });
          const invoke = vi.fn(async (channel: string) => {
            if (channel === 'get-browser-port') return 9222;
            if (channel === 'get-embedded-browser-runtime')
              return {
                port: 9222,
                targetAvailable: true,
                targets: [
                  {
                    url: 'about:blank#eigent-browser-toolkit=resume',
                    webContentsId: 7,
                  },
                ],
              };
            if (channel === 'get-env-path') return '';
            return undefined;
          });
          injectHost({ ipcRenderer: { invoke } } as any);
          vi.mocked(fetchGet).mockImplementationOnce(
            (_path, _params, _headers, options) => {
              lookupOptions = options;
              lookupSignal = options?.signal;
              lookupStarted();
              return hint;
            }
          );
          const startup = beginStartup({ resume: true });
          startup.owner.getState().addMessages(startup.runId, {
            id: 'original',
            role: 'user',
            content: prompt,
          });
          let stream: any;
          try {
            vi.useFakeTimers();
            startup.releaseReady();
            await requested;
            expect(lookupOptions).toMatchObject({
              expectedAccountKey: expect.any(String),
              beforeRequest: expect.any(Function),
            });
            expect(lookupSignal?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1499);
            expect(fetchPost).not.toHaveBeenCalledWith(
              expect.stringContaining('/resume'),
              expect.anything(),
              expect.anything(),
              expect.anything()
            );
            await vi.advanceTimersByTimeAsync(1);
            expect(lookupSignal?.aborted).toBe(true);
            vi.useRealTimers();
            stream = await startup.getStream();
            const sentBody = stream.body;
            const body = JSON.parse(sentBody);
            expect(body.cdp_browsers).toEqual(
              needsBrowser
                ? [expect.objectContaining({ managedBy: 'electron' })]
                : []
            );
            expect(body.browser_unavailable_on_resume).toBe(false);
            await stream.onopen(response());
            await startup.admission;
            const callsAfterAdmission = invoke.mock.calls.length;
            if (lateOutcome === 'resolve')
              resolveHint({
                run_id: startup.runId,
                project_id: 'project-1',
                used_browser: !needsBrowser,
              });
            else rejectHint(new Error('late history failure'));
            await Promise.resolve();
            await Promise.resolve();
            expect(stream.body).toBe(sentBody);
            expect(invoke).toHaveBeenCalledTimes(callsAfterAdmission);
          } finally {
            vi.useRealTimers();
            resolveHint({});
            if (!stream) {
              stream = await startup.getStream();
              await stream.onopen(response());
              await startup.admission;
            }
            startup.finishStream();
            injectHost(null);
            vi.mocked(fetchGet).mockReset();
            if (originalFetch)
              vi.mocked(fetchGet).mockImplementation(originalFetch);
          }
        }
      );

      it('still resumes when the earlier browser use cannot be read', async () => {
        const originalFetch = vi.mocked(fetchGet).getMockImplementation();
        const invoke = vi.fn(async (channel: string) => {
          if (channel === 'get-browser-port') return 9222;
          if (channel === 'get-embedded-browser-runtime')
            return {
              port: 9222,
              targetAvailable: true,
              targets: [
                {
                  url: 'about:blank#eigent-browser-toolkit=resume',
                  webContentsId: 7,
                },
              ],
            };
          if (channel === 'get-env-path') return '';
          return undefined;
        });
        injectHost({ ipcRenderer: { invoke } } as any);
        try {
          vi.mocked(fetchGet).mockRejectedValue(new Error('Brain busy'));
          const startup = beginStartup({ resume: true });
          startup.owner.getState().addMessages(startup.runId, {
            id: 'original',
            role: 'user',
            content: 'Use the browser to read the heading',
          });
          startup.releaseReady();
          const stream = await startup.getStream();
          const body = JSON.parse(stream.body);
          expect(body.cdp_browsers).toEqual([
            expect.objectContaining({ managedBy: 'electron' }),
          ]);
          expect(body.browser_unavailable_on_resume).toBe(false);
          await stream.onopen(response());
          await startup.admission;
          startup.finishStream();
        } finally {
          injectHost(null);
          vi.mocked(fetchGet).mockReset();
          if (originalFetch)
            vi.mocked(fetchGet).mockImplementation(originalFetch);
        }
      });

      it.each([
        ['a Trigger run as scheduled', 'memory-trigger', 'scheduled'],
        ['a user run without a source', undefined, undefined],
      ])(
        'submits %s so Memory never learns trigger text',
        async (_label, triggerExecutionId, source) => {
          const startup = beginStartup({ triggerExecutionId });
          startup.releaseReady();
          const stream = await startup.getStream();

          expect(JSON.parse(stream.body).source).toBe(source);
          await stream.onopen(response());
          await startup.admission;
        }
      );

      it('preserves draft files added after task preparation but before readiness and first open', async () => {
        const startup = beginStartup();
        const nextDraft = [file('next-turn.txt')];
        startup.owner.getState().setAttaches(startup.runId, nextDraft as any);
        startup.releaseReady();
        const stream = await startup.getStream();
        await stream.onopen(response());
        await startup.admission;

        expect(startup.owner.getState().tasks[startup.runId].attaches).toEqual(
          nextDraft
        );
        expect(JSON.parse(stream.body).attaches).toEqual([
          '/tmp/submitted.txt',
        ]);
      });

      it('clears only the initial owner when another task becomes active before open', async () => {
        const startup = beginStartup();
        startup.owner.getState().create('other-run');
        startup.owner
          .getState()
          .setAttaches('other-run', [file('other.txt')] as any);
        startup.releaseReady();
        const stream = await startup.getStream();
        await stream.onopen(response());
        await startup.admission;

        expect(startup.owner.getState().tasks[startup.runId].attaches).toEqual(
          []
        );
        expect(startup.owner.getState().tasks['other-run'].attaches).toEqual([
          file('other.txt'),
        ]);
      });

      it('clears unchanged submitted draft files in the target store, not the calling store', async () => {
        const startup = beginStartup({ separateOwner: true });
        startup.releaseReady();
        const stream = await startup.getStream();
        await stream.onopen(response());
        await startup.admission;

        expect(startup.owner.getState().tasks[startup.runId].attaches).toEqual(
          []
        );
        expect(startup.caller.getState().tasks['caller-run'].attaches).toEqual([
          file('caller.txt'),
        ]);
      });

      it('does not clear a later draft when the admitted transport reconnects', async () => {
        const startup = beginStartup();
        startup.releaseReady();
        const stream = await startup.getStream();
        await stream.onopen(response());
        await startup.admission;
        const nextDraft = [file('next-turn.txt')];
        startup.owner.getState().setAttaches(startup.runId, nextDraft as any);

        await stream.onopen(response());

        expect(startup.owner.getState().tasks[startup.runId].attaches).toEqual(
          nextDraft
        );
      });

      it('preserves the existing draft when an interrupted Run resumes', async () => {
        const startup = beginStartup({ resume: true });
        const originalDraft =
          startup.owner.getState().tasks[startup.runId].attaches;
        startup.releaseReady();
        const stream = await startup.getStream();
        await stream.onopen(response());
        await startup.admission;

        expect(fetchPost).toHaveBeenCalledWith(
          '/runs/attachment-run/resume',
          {
            request_id: 'resume-existing-draft',
            reason: 'explicit_resume',
          },
          undefined,
          expect.objectContaining({
            expectedAccountKey: expect.any(String),
            beforeRequest: expect.any(Function),
          })
        );
        expect(startup.owner.getState().tasks[startup.runId].attaches).toBe(
          originalDraft
        );
        expect(
          startup.owner.getState().tasks[startup.runId]?.messages ?? []
        ).toEqual([]);
      });

      it('does not clear an unrelated active draft when replay opens', async () => {
        const startup = beginStartup({ replay: true });
        startup.owner.getState().create('live-draft');
        startup.owner
          .getState()
          .setAttaches('live-draft', [file('live.txt')] as any);
        const stream = await startup.getStream();
        await stream.onopen(response());
        startup.finishStream();
        await startup.admission;

        expect(startup.owner.getState().tasks['live-draft'].attaches).toEqual([
          file('live.txt'),
        ]);
        expect(startup.owner.getState().tasks[startup.runId].attaches).toEqual([
          file('submitted.txt'),
        ]);
      });
    });

    describe('canonical terminal observer lifecycle', () => {
      const projectStoreState = vi.mocked(useProjectStore.getState);
      const originalProjectStoreImplementation =
        projectStoreState.getMockImplementation();
      const originalFetchEventSourceImplementation = vi
        .mocked(fetchEventSource)
        .getMockImplementation();
      let stores: ReturnType<typeof createChatStoreInstance>[] = [];

      const canonicalEvent = (
        runId: string,
        eventType: string,
        message = 'Background preview did not stop.'
      ) => ({
        event_id: `${eventType}:${runId}`,
        event_type: eventType,
        legacy_step: null,
        payload: { message },
        project_id: 'project-1',
        run_id: runId,
        sequence: 1,
        run_version: 1,
        created_at: Date.now() / 1000,
      });

      const startObservedLiveTask = async ({
        initialRunId = 'live-run',
        projectId = 'project-1',
        prompt = 'Create a game',
        resetObservers = true,
        projectedStatus,
        executionId,
        resumeRequestId,
      }: {
        initialRunId?: string;
        projectId?: string;
        prompt?: string;
        resetObservers?: boolean;
        projectedStatus?: 'failed' | 'completed' | 'cancelled' | 'interrupted';
        executionId?: string;
        resumeRequestId?: string;
      } = {}) => {
        vi.mocked(proxyFetchGet).mockResolvedValue({
          value: 'test-cloud-key',
          api_url: 'https://models.example.test',
          items: [],
          warning_code: null,
        });
        if (resetObservers) {
          runDomainEventHub.clear();
          runEventIngressRegistry.clear();
          runProjectionStore.clear();
        }

        const streams = new Map<string, any>();
        vi.mocked(fetchEventSource).mockImplementation(async (url, options) => {
          streams.set(String(url), options);
          const response = new Response('', {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
          await options.onopen?.(response);
          await new Promise<void>(() => {});
        });

        const store = createChatStoreInstance();
        stores.push(store);
        const appendInitChatStore = vi.fn(
          (_projectId: string, requestedRunId?: string) => {
            const runId = requestedRunId || initialRunId;
            if (!store.getState().tasks[runId]) {
              store.getState().create(runId);
            }
            store.getState().setActiveTaskId(runId);
            return { taskId: runId, chatStore: store };
          }
        );
        projectStoreState.mockReturnValue({
          activeProjectId: projectId,
          appendInitChatStore,
          getChatStore: () => store,
          getProjectById: () => ({
            id: projectId,
            mode: 'single',
            spaceId: 'space-1',
          }),
          getHistoryId: () => null,
          getAllChatStores: () => [],
          getProjectModel: () => null,
          setProjectModel: vi.fn(),
          setProjectSpace: vi.fn(),
          setHistoryId: vi.fn(),
          getProjectThinkingEffortOverride: () => undefined,
        } as any);

        if (projectedStatus) {
          runProjectionStore.upsertRunSummaries('project-1', [
            {
              run_id: initialRunId,
              project_id: 'project-1',
              status: projectedStatus,
              version: 1,
              latest_attempt: { attempt_number: 1, status: projectedStatus },
              updated_at: Date.now(),
            },
          ]);
        }

        await store.getState().startTask(
          resumeRequestId ? initialRunId : 'initial-task',
          undefined,
          undefined,
          undefined,
          prompt,
          [],
          executionId,
          projectId,
          'single' as any,
          resumeRequestId
            ? {
                resumeRequestId,
                preserveTaskId: true,
                skipHistoryCreate: true,
                awaitAdmission: true,
              }
            : undefined
        );
        await vi.waitFor(() =>
          expect([...streams.keys()].some((url) => url.endsWith('/chat'))).toBe(
            true
          )
        );

        const streamContaining = (path: string) =>
          [...streams.entries()].find(([url]) => url.includes(path))?.[1];
        return { store, streamContaining };
      };

      it.each([
        AgentStep.PROJECT_METADATA,
        AgentStep.TO_SUB_TASKS,
        AgentStep.DEACTIVATE_AGENT,
        AgentStep.END,
      ])(
        'preserves a renamed Session in history writes from %s',
        async (step) => {
          const { store, streamContaining } = await startObservedLiveTask();
          const project = {
            id: 'project-1',
            name: 'My saved title',
            metadata: { nameSource: 'manual' },
          };
          const current = projectStoreState();
          projectStoreState.mockReturnValue({
            ...current,
            getProjectById: () => project,
          } as any);
          store
            .getState()
            .setSummaryTask('live-run', 'Generated task title|Task summary');
          store
            .getState()
            .setTaskAssigning('live-run', [
              { agent_id: 'agent-1', agent_name: 'worker', tasks: [], log: [] },
            ] as any);
          vi.mocked(proxyFetchPut).mockClear();

          await streamContaining('/chat').onmessage({
            data: JSON.stringify({
              step,
              data: {
                task_id: 'live-run',
                project_name: 'Generated task title',
                summary_task: 'Generated task title|Task summary',
                sub_tasks: [],
                agent_id: 'agent-1',
                agent_name: 'worker',
                content: 'Done',
              },
            }),
          });

          expect(proxyFetchPut).toHaveBeenCalledWith(
            expect.stringContaining('/api/v1/chat/history/'),
            expect.objectContaining({ project_name: 'My saved title' })
          );
          expect(project.name).toBe('My saved title');
        }
      );

      const switchLegacyStreamToFollowUp = async ({
        store,
        streamContaining,
        initialRunId = 'live-run',
        followUpRunId = 'follow-up-run',
        prompt = 'Improve the game',
      }: {
        store: ReturnType<typeof createChatStoreInstance>;
        streamContaining: (path: string) => any;
        initialRunId?: string;
        followUpRunId?: string;
        prompt?: string;
      }) => {
        const legacyStream = streamContaining('/chat');
        const signal = legacyStream.signal as AbortSignal;

        expect(hasActiveSSEConnection([initialRunId])).toBe(true);
        expect(hasAnyActiveLegacySSEConnection()).toBe(true);

        await legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.END,
            data: { content: 'Done' },
          }),
        });

        expect(signal.aborted).toBe(false);
        expect(hasActiveSSEConnection([initialRunId])).toBe(false);
        expect(hasSSETransportForTasks([initialRunId])).toBe(true);
        expect(hasAnyActiveLegacySSEConnection()).toBe(false);

        store.getState().setNextTaskId(followUpRunId);
        await legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.NEW_TASK_STATE,
            data: {
              task_id: followUpRunId,
              content: prompt,
            },
          }),
        });

        expect(hasActiveSSEConnection([initialRunId])).toBe(false);
        expect(hasActiveSSEConnection([followUpRunId])).toBe(true);
        expect(hasAnyActiveLegacySSEConnection()).toBe(true);
        expect(signal.aborted).toBe(false);

        return signal;
      };

      afterEach(() => {
        for (const store of stores) {
          closeSSEConnectionsForTasks(Object.keys(store.getState().tasks));
        }
        stores = [];
        runEventIngressRegistry.clear();
        runDomainEventHub.clear();
        runProjectionStore.clear();
        vi.mocked(fetchEventSource).mockReset();
        if (originalFetchEventSourceImplementation) {
          vi.mocked(fetchEventSource).mockImplementation(
            originalFetchEventSourceImplementation
          );
        }
        if (originalProjectStoreImplementation) {
          projectStoreState.mockImplementation(
            originalProjectStoreImplementation
          );
        }
      });

      describe('browser preview event delivery', () => {
        const url = 'http://localhost:8080/index.html';
        const preview = () =>
          usePageTabStore.getState().sessionPreviewByProject['project-1'];
        // Browser Toolkit's listener emits these method/argument strings;
        // exercise the live reducer, not the handoff helper directly.
        const visitEvent = async (
          stream: any,
          step: (typeof AgentStep)[keyof typeof AgentStep],
          message: string,
          callId: string | null = 'visit-1',
          runId?: string
        ) => {
          await stream.onmessage({
            data: JSON.stringify({
              step,
              ...(runId ? { run_id: runId } : {}),
              data: {
                agent_name: 'single_agent',
                process_task_id: runId || 'live-run',
                toolkit_name: 'Browser Toolkit',
                method_name: 'browser visit page',
                tool_call_id: callId ?? undefined,
                message,
              },
            }),
          });
        };
        const activate = (
          stream: any,
          target = url,
          callId?: string | null,
          runId?: string
        ) =>
          visitEvent(stream, AgentStep.ACTIVATE_TOOLKIT, target, callId, runId);
        const complete = (
          stream: any,
          target = url,
          callId?: string | null,
          runId?: string
        ) =>
          visitEvent(
            stream,
            AgentStep.DEACTIVATE_TOOLKIT,
            JSON.stringify({ result: `Navigated to ${target}` }),
            callId,
            runId
          );

        beforeEach(() => {
          injectHost({ electronAPI: null, ipcRenderer: window.ipcRenderer });
          usePageTabStore.setState({
            sessionPreviewProjectId: 'project-1',
            sessionPreviewByProject: {},
          });
        });
        afterEach(() => {
          injectHost(null);
          usePageTabStore.setState({ sessionPreviewByProject: {} });
        });

        describe('browser preview ownership probes', () => {
          it('forward-compatible id guard: rejects explicitly old-Run activation before it can poison the fresh handoff', async () => {
            const started = await startObservedLiveTask({
              prompt: `Open ${url}`,
            });
            const stream = started.streamContaining('/chat');
            await activate(stream);
            await complete(stream);
            usePageTabStore.getState().closeSessionPreview();
            await switchLegacyStreamToFollowUp(started);
            const currentUrl = 'http://localhost:8080/current.html';
            const staleUrl = 'http://localhost:8080/stale.html';
            const noCallId = (step: string, runId: string, message: string) =>
              stream.onmessage({
                data: JSON.stringify({
                  step,
                  run_id: runId,
                  data: {
                    agent_name: 'single_agent',
                    process_task_id: runId,
                    toolkit_name: 'Browser Toolkit',
                    method_name: 'browser visit page',
                    message,
                  },
                }),
              });
            await noCallId(
              AgentStep.ACTIVATE_TOOLKIT,
              'follow-up-run',
              currentUrl
            );
            await noCallId(AgentStep.ACTIVATE_TOOLKIT, 'live-run', staleUrl);
            await noCallId(
              AgentStep.DEACTIVATE_TOOLKIT,
              'follow-up-run',
              JSON.stringify({ result: `Navigated to ${currentUrl}` })
            );
            const slice = preview()!;
            expect(
              slice.tabs.find((tab) => tab.id === slice.activeTabId)
            ).toMatchObject({ url: currentUrl });
          });

          it('forward-compatible id guard: allows no-run-id legacy events for the fresh Run and rejects an explicitly old receipt', async () => {
            const started = await startObservedLiveTask({
              prompt: `Open ${url}`,
            });
            const stream = started.streamContaining('/chat');
            await activate(stream);
            await complete(stream);
            usePageTabStore.getState().closeSessionPreview();
            await switchLegacyStreamToFollowUp(started);
            await activate(stream, url, 'new-call');
            await complete(stream, url, 'new-call', 'live-run');
            expect(preview()?.open).toBe(false);
            await complete(stream, url, 'new-call');
            expect(preview()?.open).toBe(true);
          });

          it('does not rearm when CONFIRMED binds the same prepared Run twice', async () => {
            const started = await startObservedLiveTask({
              prompt: `Open ${url}`,
            });
            const stream = started.streamContaining('/chat');
            await switchLegacyStreamToFollowUp(started);
            await activate(stream, url, 'new-call', 'follow-up-run');
            await complete(stream, url, 'new-call', 'follow-up-run');
            usePageTabStore.getState().closeSessionPreview();
            await stream.onmessage({
              data: JSON.stringify({
                step: AgentStep.CONFIRMED,
                data: { question: 'Improve the game' },
              }),
            });
            await activate(stream, url, 'another-call', 'follow-up-run');
            await complete(stream, url, 'another-call', 'follow-up-run');
            expect(preview()?.open).toBe(false);
          });

          it('a failed receipt leaves the fresh Run reveal available for later success', async () => {
            const started = await startObservedLiveTask({
              prompt: `Open ${url}`,
            });
            const stream = started.streamContaining('/chat');
            await activate(stream);
            await complete(stream);
            usePageTabStore.getState().closeSessionPreview();
            await switchLegacyStreamToFollowUp(started);
            await activate(stream, url, 'new-call', 'follow-up-run');
            await visitEvent(
              stream,
              AgentStep.DEACTIVATE_TOOLKIT,
              '{"success":false}',
              'new-call',
              'follow-up-run'
            );
            expect(preview()?.open).toBe(false);
            await activate(stream, url, 'retry-call', 'follow-up-run');
            await complete(stream, url, 'retry-call', 'follow-up-run');
            expect(preview()?.open).toBe(true);
          });
        });

        describe('browser preview ownership boundaries', () => {
          const unkeyed = (
            stream: any,
            step: (typeof AgentStep)[keyof typeof AgentStep],
            message: string,
            identity: {
              run_id?: string;
              project_id?: string;
              data?: { run_id?: string; project_id?: string };
            } = {}
          ) =>
            stream.onmessage({
              data: JSON.stringify({
                ...identity,
                step,
                data: {
                  ...identity.data,
                  agent_name: 'single_agent',
                  toolkit_name: 'Browser Toolkit',
                  method_name: 'browser visit page',
                  message,
                },
              }),
            });

          it.each([
            { run_id: 'live-run' },
            { data: { run_id: 'live-run' } },
            { run_id: 'follow-up-run', data: { run_id: 'live-run' } },
            { project_id: 'project-2' },
            { data: { project_id: 'project-2' } },
            { project_id: 'project-1', data: { project_id: 'project-2' } },
          ])(
            'forward-compatible id guard: rejects foreign activation and completion identity %j',
            async (identity) => {
              const started = await startObservedLiveTask({
                prompt: `Preview ${url}`,
              });
              await switchLegacyStreamToFollowUp(started);
              const stream = started.streamContaining('/chat');
              const staleUrl = 'http://localhost:8080/stale.html';
              await activate(stream, url, null);
              await unkeyed(
                stream,
                AgentStep.ACTIVATE_TOOLKIT,
                staleUrl,
                identity
              );
              await unkeyed(
                stream,
                AgentStep.DEACTIVATE_TOOLKIT,
                '{"success":true}',
                identity
              );
              expect(preview()).toBeUndefined();
              await complete(stream, url, null);
              expect(preview()).toMatchObject({ open: true, tabs: [{ url }] });
              expect(
                started.store.getState().tasks['follow-up-run'].webViewUrls
              ).not.toContainEqual(expect.objectContaining({ url: staleUrl }));
            }
          );

          it('keeps unkeyed legacy visits in parallel Sessions on their owning transports', async () => {
            const first = await startObservedLiveTask({
              prompt: `Open ${url}`,
            });
            await switchLegacyStreamToFollowUp(first);
            const second = await startObservedLiveTask({
              initialRunId: 'other-run',
              projectId: 'project-2',
              resetObservers: false,
            });
            usePageTabStore.getState().setSessionPreviewProject('project-2');
            const a = first.streamContaining('/chat');
            const b = second.streamContaining('/chat');
            const otherUrl = 'http://localhost:8080/other.html';
            await activate(a, url, null);
            await activate(b, otherUrl, null);
            await complete(a, url, null);
            expect(
              getSessionPreviewSlice(usePageTabStore.getState()).open
            ).toBe(false);
            await complete(b, otherUrl, null);
            expect(preview()).toMatchObject({
              tabs: [{ url, webviewId: expect.stringContaining('project-1:') }],
            });
            expect(
              getSessionPreviewSlice(usePageTabStore.getState())
            ).toMatchObject({
              tabs: [
                {
                  url: otherUrl,
                  webviewId: expect.stringContaining('project-2:'),
                },
              ],
            });
            usePageTabStore.getState().closeSessionPreview();
            await activate(b, otherUrl, null);
            await complete(b, otherUrl, null);
            expect(
              getSessionPreviewSlice(usePageTabStore.getState()).open
            ).toBe(false);
          });

          it('rejects unkeyed activation from a superseded transport', async () => {
            const previous = await startObservedLiveTask();
            const oldStream = previous.streamContaining('/chat');
            const current = await startObservedLiveTask({
              resetObservers: false,
            });
            expect(oldStream.signal.aborted).toBe(true);
            await unkeyed(
              oldStream,
              AgentStep.ACTIVATE_TOOLKIT,
              'http://localhost:8080/stale.html'
            );
            expect(
              previous.store.getState().tasks['live-run'].webViewUrls
            ).toEqual([]);
            const currentStream = current.streamContaining('/chat');
            await activate(currentStream, url, null);
            await complete(currentStream, url, null);
            expect(preview()).toMatchObject({ open: true, tabs: [{ url }] });
          });
        });

        it.each([url, 'http://localhost:8080/revised.html'])(
          'reveals a later explicit preview request for %s on the reused Session stream',
          async (nextUrl) => {
            const started = await startObservedLiveTask({
              prompt: `Open and preview ${url}`,
            });
            const stream = started.streamContaining('/chat');
            await activate(stream);
            await complete(stream);
            expect(preview()).toMatchObject({ open: true });
            usePageTabStore.getState().closeSessionPreview();
            await switchLegacyStreamToFollowUp({
              ...started,
              prompt: `Open and preview ${nextUrl}`,
            });
            await activate(stream, nextUrl, 'visit-2', 'follow-up-run');
            await complete(stream, nextUrl, 'visit-2', 'follow-up-run');
            expect(preview()).toMatchObject({
              open: true,
              tabs: expect.arrayContaining([
                expect.objectContaining({ type: 'browser', url: nextUrl }),
              ]),
            });
            // Replayed receipts must not reopen a panel the user just closed.
            usePageTabStore.getState().closeSessionPreview();
            await activate(stream, nextUrl, 'visit-2', 'follow-up-run');
            await complete(stream, nextUrl, 'visit-2', 'follow-up-run');
            expect(preview()?.open).toBe(false);
            expect(preview()?.tabs).toHaveLength(nextUrl === url ? 1 : 2);
          }
        );

        it('discards an unfinished visit when the stream advances to another Run', async () => {
          const started = await startObservedLiveTask({
            prompt: `Preview ${url}`,
          });
          const stream = started.streamContaining('/chat');
          // A receipt in another Run cannot consume the previous Run's URL.
          await visitEvent(stream, AgentStep.ACTIVATE_TOOLKIT, url, undefined);
          await switchLegacyStreamToFollowUp(started);
          await complete(stream, url, 'visit-1', 'follow-up-run');
          expect(preview()).toBeUndefined();
        });

        it('routes parallel visits to their owners while another Session is selected', async () => {
          const first = await startObservedLiveTask({ prompt: `Open ${url}` });
          const second = await startObservedLiveTask({
            initialRunId: 'other-run',
            projectId: 'project-2',
            prompt: `Preview ${url}`,
            resetObservers: false,
          });
          usePageTabStore.getState().setSessionPreviewProject('project-2');
          const a = first.streamContaining('/chat');
          const b = second.streamContaining('/chat');
          await activate(a);
          await activate(b, url, 'visit-1', 'other-run');
          await complete(a);
          expect(getSessionPreviewSlice(usePageTabStore.getState()).open).toBe(
            false
          );
          await complete(b, url, 'visit-1', 'other-run');
          expect(usePageTabStore.getState().sessionPreviewProjectId).toBe(
            'project-2'
          );
          const firstTab = preview()!.tabs[0];
          const secondTab = getSessionPreviewSlice(usePageTabStore.getState())
            .tabs[0];
          expect(firstTab).toMatchObject({
            url,
            webviewId: expect.stringContaining('project-1:'),
          });
          expect(secondTab).toMatchObject({
            url,
            webviewId: expect.stringContaining('project-2:'),
          });
          usePageTabStore.getState().setSessionPreviewProject('project-1');
          expect(
            getSessionPreviewSlice(usePageTabStore.getState()).activeTabId
          ).toBe(firstTab.id);
        });

        it.each([
          ['', '{"success":true}'],
          ['javascript:alert(1)', '{"success":true}'],
          ['file:///tmp/index.html', '{"success":true}'],
          ['https://example.com', '{"success":true}'],
          [url, ''],
          [url, '{"success":false,"result":"Navigation completed"}'],
          [url, '{"error":"failed","result":"Navigation completed"}'],
          [url, '{"snapshot":"Navigation completed"}'],
        ])(
          'does not reveal an unsupported URL or failed receipt: %s / %s',
          async (target, receipt) => {
            const started = await startObservedLiveTask({
              prompt: `Preview ${target}`,
            });
            const stream = started.streamContaining('/chat');
            await activate(stream, target);
            await visitEvent(stream, AgentStep.DEACTIVATE_TOOLKIT, receipt);
            expect(preview()).toBeUndefined();
          }
        );

        it('ignores a stale Run receipt and waits for the matching tool call', async () => {
          const started = await startObservedLiveTask({
            prompt: `Preview ${url}`,
          });
          const stream = started.streamContaining('/chat');
          await activate(stream);
          await visitEvent(
            stream,
            AgentStep.DEACTIVATE_TOOLKIT,
            '{"success":true}',
            'visit-1',
            'old-run'
          );
          await complete(stream, url, 'unrelated-call');
          expect(preview()).toBeUndefined();
          await complete(stream);
          expect(preview()?.open).toBe(true);
        });

        it('restores the owning preview after a cold store hydration without stale navigation state', async () => {
          const started = await startObservedLiveTask({
            prompt: `Preview ${url}`,
          });
          const stream = started.streamContaining('/chat');
          await activate(stream);
          await complete(stream);
          const tab = preview()!.tabs[0];
          if (tab.type !== 'browser') throw new Error('Expected a browser tab');
          usePageTabStore.getState().updateBrowserPreviewTab(tab.id, {
            navigation: { ...tab.navigation, isLoading: true, canGoBack: true },
          });
          const saved = window.localStorage.getItem('eigent-page-tab')!;
          closeSSEConnectionsForTasks(['live-run']);
          usePageTabStore.setState({
            sessionPreviewProjectId: null,
            sessionPreviewByProject: {},
          });
          window.localStorage.setItem('eigent-page-tab', saved);
          await usePageTabStore.persist.rehydrate();
          usePageTabStore.getState().setSessionPreviewProject('other-session');
          expect(getSessionPreviewSlice(usePageTabStore.getState()).open).toBe(
            false
          );
          usePageTabStore.getState().setSessionPreviewProject('project-1');
          expect(
            getSessionPreviewSlice(usePageTabStore.getState())
          ).toMatchObject({
            open: true,
            activeTabId: tab.id,
            tabs: [
              {
                id: tab.id,
                url,
                webviewId: tab.webviewId,
                navigation: { isLoading: false, canGoBack: false },
              },
            ],
          });
          usePageTabStore.getState().closeSessionPreview();
          // Even a late callback retained by the old renderer cannot reopen it.
          await complete(stream);
          expect(preview()?.open).toBe(false);
        });

        it.each(['cloud', 'local_durable'] as const)(
          'does not reveal historical browser events through %s replay',
          async (replaySource) => {
            await startObservedLiveTask({ prompt: `Open ${url}` });
            closeSSEConnectionsForTasks(['live-run']);
            const replay = createChatStoreInstance();
            stores.push(replay);
            replay.getState().create('historical-run');
            if (replaySource === 'cloud')
              vi.mocked(proxyFetchGet).mockResolvedValueOnce([]);
            vi.mocked(fetchEventSource).mockImplementationOnce(
              async (_url, options) => {
                await options.onopen?.(
                  new Response('', {
                    status: 200,
                    headers: { 'content-type': 'text/event-stream' },
                  })
                );
                for (const [index, step] of [
                  AgentStep.ACTIVATE_TOOLKIT,
                  AgentStep.DEACTIVATE_TOOLKIT,
                ].entries()) {
                  const data = {
                    agent_name: 'single_agent',
                    process_task_id: 'historical-run',
                    toolkit_name: 'Browser Toolkit',
                    method_name: 'browser visit page',
                    tool_call_id: 'old-call',
                    message:
                      index === 0
                        ? url
                        : JSON.stringify({ result: `Navigated to ${url}` }),
                  };
                  await options.onmessage?.({
                    id: String(index + 1),
                    event: 'message',
                    data: JSON.stringify(
                      replaySource === 'cloud'
                        ? { step, data }
                        : {
                            event_id: `old-${index}`,
                            run_id: 'historical-run',
                            project_id: 'project-1',
                            sequence: index + 1,
                            event_type: `legacy.${step}`,
                            legacy_step: step,
                            payload: data,
                          }
                    ),
                  });
                }
              }
            );
            await replay
              .getState()
              .startTask(
                'historical-run',
                'replay',
                undefined,
                0,
                undefined,
                undefined,
                undefined,
                'project-1',
                undefined,
                { replaySource }
              );
            expect(preview()).toBeUndefined();
            expect(
              replay.getState().tasks['historical-run'].webViewUrls
            ).toHaveLength(1);
          }
        );
      });

      describe('durable Trigger delivery integration', () => {
        beforeEach(async () => {
          // Exercise the real outbox and terminal receipt arbitration; only
          // HTTP is mocked, so an early immutable outcome cannot hide here.
          const actual = await vi.importActual<
            typeof import('@/service/triggerApi')
          >('@/service/triggerApi');
          vi.mocked(proxyUpdateTriggerExecution).mockImplementation(
            actual.proxyUpdateTriggerExecution
          );
          vi.mocked(proxyFetchPut).mockResolvedValue({});
        });

        afterEach(() => {
          vi.mocked(proxyUpdateTriggerExecution).mockImplementation(() =>
            Promise.resolve()
          );
        });

        const receipts = (executionId: string) =>
          vi
            .mocked(proxyFetchPut)
            .mock.calls.filter(
              ([path]) => path === `/api/v1/execution/${executionId}`
            )
            .map(([, body]) => body as { status: string; tokens_used: number });

        it('recovers an unobserved Trigger terminal after renderer reload from persisted Run identity, not replay side effects', async () => {
          window.localStorage.clear();
          const executionId = 'renderer-reload-execution';
          const { store } = await startObservedLiveTask({ executionId });
          const originalApi = await vi.importActual<
            typeof import('@/service/triggerApi')
          >('@/service/triggerApi');
          await originalApi.proxyUpdateTriggerExecution(executionId, {
            status: ExecutionStatus.Running,
          });
          const saved = JSON.parse(
            window.localStorage.getItem('eigent.trigger-run-bindings.v1')!
          );
          const binding = saved.find(
            (item: { executionId: string }) => item.executionId === executionId
          );
          expect(binding).toMatchObject({
            executionId,
            projectId: 'project-1',
            runId: 'live-run',
          });
          expect(
            window.localStorage.getItem('eigent.trigger-terminal-outbox.v1')
          ).toBeNull();
          closeSSEConnectionsForTasks(['live-run']);
          runEventIngressRegistry.clear();
          runDomainEventHub.clear();
          runProjectionStore.clear();
          store.getState().removeTask('live-run');
          // Discard other test cases' storage; only this actual start's saved
          // binding survives the simulated renderer restart, not a ChatTask.
          window.localStorage.setItem(
            'eigent.trigger-run-bindings.v1',
            JSON.stringify([binding])
          );
          vi.resetModules();
          const freshProjection = (
            await import('@/lib/runEvents/projectionStore')
          ).runProjectionStore;
          freshProjection.upsertRunSummaries('project-1', [
            {
              run_id: 'live-run',
              project_id: 'project-1',
              status: 'completed',
              version: 2,
              updated_at: Date.now(),
            },
          ]);
          const previousRead = vi.mocked(fetchGet).getMockImplementation();
          vi.mocked(fetchGet).mockImplementation((path) =>
            Promise.resolve(
              path === '/runs/live-run'
                ? {
                    run_id: 'live-run',
                    project_id: 'project-1',
                    status: 'completed',
                    origin: 'local',
                    version: 2,
                    updated_at: Date.now(),
                  }
                : path === '/runs/live-run/events'
                  ? completedRunDisplay
                  : undefined
            )
          );
          try {
            const recovered = await vi.importActual<
              typeof import('@/service/triggerApi')
            >('@/service/triggerApi');
            await recovered.flushPendingTriggerExecutionUpdates();
            expect(receipts(executionId).map((item) => item.status)).toEqual([
              ExecutionStatus.Running,
              ExecutionStatus.Completed,
            ]);
            await recovered.flushPendingTriggerExecutionUpdates();
            expect(receipts(executionId)).toHaveLength(2);
            expect(
              window.localStorage.getItem('eigent.trigger-run-bindings.v1')
            ).toBeNull();
          } finally {
            vi.mocked(fetchGet).mockImplementation(
              previousRead || (() => Promise.resolve(undefined))
            );
          }
        });

        describe('closed legacy usage recovery', () => {
          // Keep these tests on real chatStore + Journal reader + Trigger
          // outbox. Only the two HTTP boundaries are mocked.
          let originalRead: typeof fetchGet | undefined;
          beforeEach(() => {
            releaseProjectEventStore('project-1');
            originalRead = vi.mocked(fetchGet).getMockImplementation();
          });
          afterEach(() => {
            releaseProjectEventStore('project-1');
            vi.mocked(fetchGet).mockImplementation(
              originalRead || (() => Promise.resolve(undefined))
            );
          });

          const journal = (eventType: string, runId = 'live-run') => {
            const event = (
              sequence: number,
              type: string,
              payload: Record<string, unknown>
            ) => ({
              ...canonicalEvent(runId, type),
              event_id: `${runId}:${sequence}`,
              sequence,
              run_sequence: sequence,
              run_version: sequence,
              payload,
            });
            return [
              event(1, 'run.attempt_started', {
                attempt_number: 1,
                attempt_id: 'attempt-1',
              }),
              event(2, 'model.invocation.completed', {
                invocation_id: 'invocation-1',
                attempt_id: 'attempt-1',
                usage: { prompt_tokens: 80, completion_tokens: 43 },
              }),
              {
                ...event(3, 'legacy.request_usage', {
                  agent_id: 'developer-1',
                  tokens: 123,
                  step_total_tokens: 123,
                }),
                legacy_step: AgentStep.REQUEST_USAGE,
              },
              event(4, eventType, { message: 'Final outcome' }),
            ];
          };
          const page = (events: ReturnType<typeof journal>) => ({
            project_id: 'project-1',
            run_id: events[0].run_id,
            after_sequence: 0,
            next_sequence: events.at(-1)!.sequence,
            has_more: false,
            events,
          });
          const publish = (events: ReturnType<typeof journal>) => {
            for (const event of events)
              runEventIngressRegistry.ingest(
                'project-1',
                event.run_id,
                event,
                'live'
              );
          };

          it.each([
            ['run.failed', ExecutionStatus.Failed, false],
            ['run.cancelled', ExecutionStatus.Cancelled, false],
            ['run.deadline_reached', ExecutionStatus.Failed, false],
            ['run.failed', ExecutionStatus.Failed, true],
            ['run.completed', ExecutionStatus.Completed, true],
          ] as const)(
            'recovers committed usage after %s (legacy closed first=%s)',
            async (eventType, status, alreadyClosed) => {
              const executionId = `journal-${eventType}-${alreadyClosed}`;
              const { store, streamContaining } = await startObservedLiveTask({
                executionId,
              });
              const legacy = streamContaining('/chat');
              const events = journal(eventType);
              let resolvePage!: (value: ReturnType<typeof page>) => void;
              vi.mocked(fetchGet).mockImplementation((path) =>
                path === '/runs/live-run/events'
                  ? new Promise((resolve) => {
                      resolvePage = resolve;
                    })
                  : Promise.resolve(undefined)
              );
              if (alreadyClosed) legacy.onclose();
              publish(events);
              expect(legacy.signal.aborted).toBe(true);
              expect(store.getState().tasks['live-run'].status).toBe(
                ChatTaskStatus.FINISHED
              );
              await vi.waitFor(() =>
                expect(receipts(executionId)).toHaveLength(1)
              );
              // The physical stream cannot deliver more deltas. This formerly
              // lost receipt is recovered from its commit-before-yield journal.
              await legacy.onmessage({
                data: JSON.stringify({
                  step: AgentStep.REQUEST_USAGE,
                  data: { agent_id: 'developer-1', tokens: 123 },
                }),
              });
              expect(store.getState().tasks['live-run'].tokens).toBe(0);
              resolvePage(page(events));
              await vi.waitFor(() =>
                expect(receipts(executionId).at(-1)).toMatchObject({
                  status,
                  tokens_used: 123,
                })
              );
              expect(store.getState().tasks['live-run'].tokens).toBe(123);
              const sent = receipts(executionId);
              expect(sent).toHaveLength(2);
              expect(sent[1]).toEqual({ ...sent[0], tokens_used: 123 });
              publish(events);
              await Promise.resolve();
              expect(receipts(executionId)).toHaveLength(2);
              expect(
                vi
                  .mocked(fetchGet)
                  .mock.calls.filter(([path]) => path.endsWith('/events'))
              ).toHaveLength(1);
            }
          );

          it.each(['close', 'error', 'idle retirement'] as const)(
            'recovers completed usage when legacy %s follows canonical completion without END',
            async (closeMode) => {
              const executionId = `completed-journal-${closeMode}`;
              const { store, streamContaining } = await startObservedLiveTask({
                executionId,
              });
              const legacy = streamContaining('/chat');
              const events = journal('run.completed');
              vi.mocked(fetchGet).mockImplementation((path) =>
                Promise.resolve(
                  path === '/runs/live-run/events' ? page(events) : undefined
                )
              );
              if (closeMode === 'idle retirement') vi.useFakeTimers();
              publish(events);
              expect(legacy.signal.aborted).toBe(false);
              expect(
                vi
                  .mocked(fetchGet)
                  .mock.calls.some(([path]) => path.endsWith('/events'))
              ).toBe(false);
              if (closeMode === 'close') legacy.onclose();
              else if (closeMode === 'idle retirement') {
                await vi.advanceTimersByTimeAsync(5_000);
                await waitForIdleSSEDisplayTail(['live-run']);
                vi.useRealTimers();
                closeIdleSSEConnectionsForTasks(['live-run']);
              } else
                expect(() =>
                  legacy.onerror(new Error('connection closed'))
                ).toThrow('connection closed');
              await vi.waitFor(() =>
                expect(receipts(executionId).at(-1)?.tokens_used).toBe(123)
              );
              expect(store.getState().tasks['live-run']).toMatchObject({
                tokens: 123,
                status: ChatTaskStatus.FINISHED,
                durableRunStatus: 'completed',
              });
            }
          );

          it('enriches the receipt even when the UI already received usage before a missing END', async () => {
            const executionId = 'completed-usage-without-end';
            const { store, streamContaining } = await startObservedLiveTask({
              executionId,
            });
            const legacy = streamContaining('/chat');
            const events = journal('run.completed');
            vi.mocked(fetchGet).mockImplementation((path) =>
              Promise.resolve(
                path === '/runs/live-run/events' ? page(events) : undefined
              )
            );
            vi.useFakeTimers();
            publish(events);
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)?.tokens_used).toBe(0)
            );
            await legacy.onmessage({
              data: JSON.stringify({
                step: AgentStep.REQUEST_USAGE,
                data: { agent_id: 'developer-1', tokens: 123 },
              }),
            });
            expect(store.getState().tasks['live-run'].tokens).toBe(123);
            await vi.advanceTimersByTimeAsync(5_000);
            await waitForIdleSSEDisplayTail(['live-run']);
            vi.useRealTimers();
            closeIdleSSEConnectionsForTasks(['live-run']);
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)?.tokens_used).toBe(123)
            );
            expect(store.getState().tasks['live-run'].tokens).toBe(123);
          });

          it('uses the actual terminal journal boundary for a snapshot without an event cursor', async () => {
            const executionId = 'snapshot-journal-usage';
            const { store } = await startObservedLiveTask({ executionId });
            const events = journal('run.deadline_reached');
            vi.mocked(fetchGet).mockResolvedValue(page(events));
            runProjectionStore.upsertRunSummaries('project-1', [
              {
                run_id: 'live-run',
                project_id: 'project-1',
                status: 'timed_out',
                version: 87,
                updated_at: Date.now(),
                latest_attempt: { attempt_number: 1, status: 'timed_out' },
              },
            ]);
            expect(
              runProjectionStore.getRun('project-1', 'live-run')?.lastSequence
            ).toBe(0);
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)?.tokens_used).toBe(123)
            );
            expect(store.getState().tasks['live-run'].tokens).toBe(123);
          });

          it('preserves complete live toolkit evidence when only the same-attempt completion tail is missing', async () => {
            const { store, streamContaining } = await startObservedLiveTask();
            const legacy = streamContaining('/chat');
            for (const row of [
              {
                step: AgentStep.CREATE_AGENT,
                data: { agent_id: 'agent-1', agent_name: 'developer_agent' },
              },
              {
                step: AgentStep.ASSIGN_TASK,
                data: {
                  task_id: 'sub-1',
                  assignee_id: 'agent-1',
                  content: 'Create the report',
                  state: 'running',
                  failure_count: 1,
                },
              },
              {
                step: AgentStep.ACTIVATE_TOOLKIT,
                data: {
                  process_task_id: 'sub-1',
                  agent_name: 'developer_agent',
                  toolkit_name: 'terminal',
                  method_name: 'shell_exec',
                  message: 'run validation',
                },
              },
              {
                step: AgentStep.DEACTIVATE_TOOLKIT,
                data: {
                  process_task_id: 'sub-1',
                  agent_name: 'developer_agent',
                  toolkit_name: 'terminal',
                  method_name: 'shell_exec',
                  message: 'Detailed evidence\nValidation passed.',
                },
              },
            ])
              await legacy.onmessage({ data: JSON.stringify(row) });
            const before = structuredClone(store.getState().tasks['live-run']);
            expect(before.taskAssigning[0].tasks[0].status).toBe('running');
            expect(
              before.taskAssigning[0].tasks[0].toolkits?.[0].message
            ).toContain('Detailed evidence');
            const fixture = structuredClone(completedRunDisplay);
            fixture.events.find(
              (event) => event.legacy_step === 'deactivate_toolkit'
            )!.payload.agent_name = 'developer_agent';
            vi.mocked(fetchGet).mockImplementation((path) =>
              Promise.resolve(
                path === '/runs/live-run/events' ? fixture : undefined
              )
            );
            publish(fixture.events as any);
            legacy.onclose();
            await vi.waitFor(() =>
              expect(
                store
                  .getState()
                  .tasks['live-run'].messages.some(
                    (message) => message.step === AgentStep.END
                  )
              ).toBe(true)
            );
            const after = store.getState().tasks['live-run'];
            expect(after.taskAssigning[0].tasks[0].status).toBe('completed');
            expect(after.taskAssigning[0].tasks[0].toolkits).toEqual(
              before.taskAssigning[0].tasks[0].toolkits
            );
            expect(after.taskRunning[0].toolkits).toEqual(
              before.taskRunning[0].toolkits
            );
          });

          it('recovers actual recorder display receipts after the END drain deadline without affecting the next Run', async () => {
            const executionId = 'recorded-display-recovery';
            const { store, streamContaining } = await startObservedLiveTask({
              executionId,
            });
            const legacy = streamContaining('/chat');
            let resolvePage!: (value: typeof completedRunDisplay) => void;
            vi.mocked(fetchGet).mockImplementation((path) =>
              path === '/runs/live-run/events'
                ? new Promise((resolve) => {
                    resolvePage = resolve;
                  })
                : Promise.resolve(undefined)
            );
            // This fixture is checked against the real EventRecorder, Step
            // projection and complete_successful_run in backend tests.
            const events = completedRunDisplay.events as unknown as ReturnType<
              typeof journal
            >;
            vi.useFakeTimers();
            publish(events);
            const drained = waitForIdleSSEDisplayTail(['live-run']);
            closeIdleSSEConnectionsForTasks(['live-run']);
            expect(legacy.signal.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(5_000);
            await drained;
            vi.useRealTimers();
            closeIdleSSEConnectionsForTasks(['live-run']);
            expect(legacy.signal.aborted).toBe(true);

            store.getState().create('next-run');
            store.getState().setExecutionId('next-run', 'next-execution');
            store.getState().setStatus('next-run', ChatTaskStatus.RUNNING);
            store.getState().setIsPending('next-run', true);
            store.getState().setActiveTaskId('next-run');
            const nextBefore = store.getState().tasks['next-run'];
            resolvePage(completedRunDisplay);
            await vi.waitFor(() =>
              expect(
                store.getState().tasks['live-run'].messages
              ).toContainEqual(
                expect.objectContaining({
                  id: 'fixture:final',
                  step: AgentStep.END,
                  content: 'The report is ready.',
                })
              )
            );
            const completed = store.getState().tasks['live-run'];
            expect(completed).toMatchObject({
              status: ChatTaskStatus.FINISHED,
              durableRunStatus: 'completed',
              isPending: false,
              tokens: 123,
            });
            expect(completed.taskRunning).toContainEqual(
              expect.objectContaining({
                id: 'sub-1',
                content: 'Create the report',
                status: 'completed',
                failure_count: 1,
                report:
                  'Report ready\n  Validation passed.\nSaved <device-home>/private/report.md\ntoken=[REDACTED]',
                reportTruncated: false,
                toolkits: [
                  {
                    toolkitName: 'terminal',
                    toolkitMethods: 'shell_exec',
                    toolkitStatus: 'completed',
                    message: 'Validation passed.',
                  },
                ],
              })
            );
            expect(completed.taskAssigning[0].tasks[0].report).toBe(
              completed.taskRunning[0].report
            );
            expect(store.getState().tasks['next-run']).toEqual(nextBefore);
            expect(store.getState().activeTaskId).toBe('next-run');
            expect(receipts('next-execution')).toEqual([]);
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)).toMatchObject({
                status: ExecutionStatus.Completed,
                tokens_used: 123,
              })
            );
            const sent = [...receipts(executionId)];
            publish(events);
            closeIdleSSEConnectionsForTasks(['live-run']);
            await Promise.resolve();
            expect(receipts(executionId)).toEqual(sent);
            expect(
              store
                .getState()
                .tasks['live-run'].messages.filter(
                  (message) => message.step === AgentStep.END
                )
            ).toHaveLength(1);
          });

          it('recovers the finalized artifact manifest and attaches it to the missing END after legacy close', async () => {
            const previousAuth = vi
              .mocked(getAuthStore)
              .getMockImplementation();
            vi.mocked(getAuthStore).mockReturnValue({
              email: 'user@example.com',
              user_id: 42,
            } as any);
            injectHost({ ipcRenderer: { invoke: vi.fn() } } as any);
            try {
              const { store, streamContaining } = await startObservedLiveTask();
              const legacy = streamContaining('/chat');
              const fixture = structuredClone(completedRunDisplay);
              vi.mocked(fetchGet).mockImplementation((path) =>
                Promise.resolve(
                  path === '/runs/live-run/events'
                    ? fixture
                    : path === '/files/changes'
                      ? {
                          artifacts: [
                            {
                              artifact_id: 'artifact-iss-atlas',
                              filename: 'ISS_Orbital_Atlas.html',
                              path: '/workspace/ISS_Orbital_Atlas.html',
                              relativePath: 'ISS_Orbital_Atlas.html',
                              changeType: 'generated',
                            },
                          ],
                          scan_status: 'complete',
                          truncated: false,
                        }
                      : undefined
                )
              );

              legacy.onclose();
              publish(fixture.events as unknown as ReturnType<typeof journal>);

              await vi.waitFor(() =>
                expect(
                  store.getState().tasks['live-run'].artifactManifestFinalized
                ).toBe(true)
              );
              const completed = store.getState().tasks['live-run'];
              expect(completed).toMatchObject({
                status: ChatTaskStatus.FINISHED,
                durableRunStatus: 'completed',
                artifactManifestScanStatus: 'complete',
                artifactManifestTruncated: false,
              });
              expect(completed.artifactManifestFiles).toEqual([
                expect.objectContaining({
                  artifactId: 'artifact-iss-atlas',
                  name: 'ISS_Orbital_Atlas.html',
                  path: '/workspace/ISS_Orbital_Atlas.html',
                  relativePath: 'ISS_Orbital_Atlas.html',
                }),
              ]);
              expect(
                completed.messages.find(
                  (message) => message.step === AgentStep.END
                )?.fileList
              ).toEqual(completed.artifactManifestFiles);
              expect(fetchGet).toHaveBeenCalledWith(
                '/files/changes',
                {
                  task_id: 'live-run',
                  project_id: 'project-1',
                  email: 'user@example.com',
                  user_id: 42,
                },
                undefined,
                { signal: expect.any(AbortSignal) }
              );
            } finally {
              injectHost(null);
              vi.mocked(getAuthStore).mockImplementation(
                previousAuth || (() => ({}) as any)
              );
            }
          });

          it('does not let a stalled artifact index hold back receipt recovery after legacy close', async () => {
            const executionId = 'stalled-artifact-index';
            const previousAuth = vi
              .mocked(getAuthStore)
              .getMockImplementation();
            vi.mocked(getAuthStore).mockReturnValue({
              email: 'user@example.com',
              user_id: 42,
            } as any);
            injectHost({ ipcRenderer: { invoke: vi.fn() } } as any);
            try {
              const { store, streamContaining } = await startObservedLiveTask({
                executionId,
              });
              const legacy = streamContaining('/chat');
              const fixture = structuredClone(completedRunDisplay);
              let manifestSignal: AbortSignal | undefined;
              vi.mocked(fetchGet).mockImplementation(
                (path, _params, _headers, options) => {
                  if (path === '/files/changes') {
                    manifestSignal = options?.signal;
                    return new Promise(() => {});
                  }
                  return Promise.resolve(
                    path === '/runs/live-run/events' ? fixture : undefined
                  );
                }
              );
              const endMessage = () =>
                store
                  .getState()
                  .tasks['live-run'].messages.find(
                    (message) => message.step === AgentStep.END
                  );

              vi.useFakeTimers();
              legacy.onclose();
              publish(fixture.events as unknown as ReturnType<typeof journal>);
              await vi.advanceTimersByTimeAsync(4_999);
              expect(manifestSignal?.aborted).toBe(false);
              expect(endMessage()).toBeUndefined();

              await vi.advanceTimersByTimeAsync(1);
              vi.useRealTimers();
              await vi.waitFor(() =>
                expect(endMessage()).toMatchObject({
                  id: 'fixture:final',
                  content: 'The report is ready.',
                  fileList: [],
                })
              );
              expect(manifestSignal?.aborted).toBe(true);
              expect(store.getState().tasks['live-run']).toMatchObject({
                status: ChatTaskStatus.FINISHED,
                durableRunStatus: 'completed',
                tokens: 123,
              });
              expect(
                store.getState().tasks['live-run'].artifactManifestFinalized
              ).not.toBe(true);
              await vi.waitFor(() =>
                expect(receipts(executionId).at(-1)).toMatchObject({
                  status: ExecutionStatus.Completed,
                  tokens_used: 123,
                })
              );
            } finally {
              vi.useRealTimers();
              injectHost(null);
              vi.mocked(getAuthStore).mockImplementation(
                previousAuth || (() => ({}) as any)
              );
            }
          });

          it.each(['existing full report', 'old journal without report'])(
            'keeps display recovery honest for %s',
            async (caseName) => {
              const { store, streamContaining } = await startObservedLiveTask();
              const fixture = structuredClone(completedRunDisplay);
              const report = fixture.events.find(
                (event) => event.legacy_step === 'task_state'
              )!.payload;
              if (caseName === 'old journal without report') {
                delete report.display_output;
                delete report.display_output_truncated;
              } else {
                report.display_output = 'Bounded report…';
                report.display_output_truncated = true;
                store.getState().setTaskRunning('live-run', [
                  {
                    id: 'sub-1',
                    content: 'Create the report',
                    status: 'completed',
                    report: 'The complete original SSE report',
                  },
                ] as any);
              }
              vi.mocked(fetchGet).mockImplementation((path) =>
                Promise.resolve(
                  path === '/runs/live-run/events' ? fixture : undefined
                )
              );
              publish(fixture.events as unknown as ReturnType<typeof journal>);
              streamContaining('/chat').onclose();
              await vi.waitFor(() =>
                expect(
                  store
                    .getState()
                    .tasks['live-run'].messages.some(
                      (message) => message.step === AgentStep.END
                    )
                ).toBe(true)
              );
              expect(
                store.getState().tasks['live-run'].taskRunning[0].report
              ).toBe(
                caseName === 'existing full report'
                  ? 'The complete original SSE report'
                  : undefined
              );
              expect(
                store.getState().tasks['live-run'].taskRunning[0]
                  .reportTruncated
              ).not.toBe(true);
            }
          );

          it.each([
            ['agent-1', false],
            ['agent-2', false],
            ['agent-1', true],
            ['agent-2', true],
          ] as const)(
            'recovers retries with final assignee %s (full success already delivered=%s)',
            async (finalAgent, deliveredSuccess) => {
              const { store, streamContaining } = await startObservedLiveTask();
              const legacy = streamContaining('/chat');
              const finalReport = `Final successful report\n${'Verified detail. '.repeat(60)}`;
              const excerpt = `${finalReport.slice(0, 599)}…`;
              const rows: Array<{
                step: string;
                data: Record<string, unknown>;
              }> = [
                {
                  step: AgentStep.CREATE_AGENT,
                  data: { agent_id: 'agent-1', agent_name: 'developer_agent' },
                },
                {
                  step: AgentStep.CREATE_AGENT,
                  data: { agent_id: 'agent-2', agent_name: 'browser_agent' },
                },
                {
                  step: AgentStep.ASSIGN_TASK,
                  data: {
                    task_id: 'sub-1',
                    assignee_id: 'agent-1',
                    content: 'Verify the result',
                    state: 'running',
                    failure_count: 0,
                  },
                },
                {
                  step: AgentStep.TASK_STATE,
                  data: {
                    task_id: 'sub-1',
                    state: 'FAILED',
                    result: 'First attempt failed',
                    failure_count: 1,
                  },
                },
                {
                  step: AgentStep.ASSIGN_TASK,
                  data: {
                    task_id: 'sub-1',
                    assignee_id: 'agent-1',
                    content: 'Verify the result',
                    state: 'running',
                    failure_count: 1,
                  },
                },
                {
                  step: AgentStep.TASK_STATE,
                  data: {
                    task_id: 'sub-1',
                    state: 'FAILED',
                    result: 'Second attempt failed',
                    failure_count: 2,
                  },
                },
                {
                  step: AgentStep.ASSIGN_TASK,
                  data: {
                    task_id: 'sub-1',
                    assignee_id: finalAgent,
                    content: 'Verify the result',
                    state: 'running',
                    failure_count: 2,
                  },
                },
                {
                  step: AgentStep.TASK_STATE,
                  data: {
                    task_id: 'sub-1',
                    state: 'DONE',
                    result: finalReport,
                    failure_count: 2,
                  },
                },
              ];
              for (const row of rows.slice(
                0,
                deliveredSuccess ? rows.length : 4
              ))
                await legacy.onmessage({ data: JSON.stringify(row) });
              expect(
                store.getState().tasks['live-run'].taskAssigning[0].tasks[0]
                  .report
              ).toBe(
                deliveredSuccess
                  ? finalAgent === 'agent-1'
                    ? finalReport
                    : 'Second attempt failed'
                  : 'First attempt failed'
              );
              const events = rows.map((row, index) => {
                const data = row.data;
                const payload =
                  row.step === AgentStep.TASK_STATE
                    ? {
                        task_id: 'sub-1',
                        status: data.state === 'DONE' ? 'completed' : 'failed',
                        failure_count: data.failure_count,
                        semantic: {},
                        display_output:
                          data.state === 'DONE' ? excerpt : data.result,
                        display_output_truncated: data.state === 'DONE',
                      }
                    : row.step === AgentStep.ASSIGN_TASK
                      ? {
                          task_id: 'sub-1',
                          assignee_id: data.assignee_id,
                          status: 'running',
                          failure_count: data.failure_count,
                          display_input: data.content,
                          semantic: {},
                        }
                      : data;
                return {
                  ...canonicalEvent('live-run', `legacy.${row.step}`),
                  event_id: `retry:${index}`,
                  sequence: index + 1,
                  run_sequence: index + 1,
                  legacy_step: row.step,
                  payload,
                };
              });
              events.push(
                {
                  ...canonicalEvent('live-run', 'assistant.final'),
                  event_id: 'retry:final',
                  sequence: 9,
                  run_sequence: 9,
                  legacy_step: 'end',
                  payload: { content: 'Succeeded after retries' },
                },
                {
                  ...canonicalEvent('live-run', 'run.completed'),
                  event_id: 'retry:completed',
                  sequence: 10,
                  run_sequence: 10,
                  legacy_step: null as any,
                  payload: {},
                }
              );
              vi.mocked(fetchGet).mockImplementation((path) =>
                Promise.resolve(
                  path === '/runs/live-run/events'
                    ? page(events as any)
                    : undefined
                )
              );
              publish(events as any);
              legacy.onclose();
              await vi.waitFor(() =>
                expect(
                  store
                    .getState()
                    .tasks['live-run'].messages.some(
                      (message) => message.content === 'Succeeded after retries'
                    )
                ).toBe(true)
              );
              const recovered = store.getState().tasks['live-run'];
              const owner = recovered.taskAssigning.find(
                (agent) => agent.agent_id === finalAgent
              )!;
              expect(owner.tasks[0]).toMatchObject({
                status: 'completed',
                failure_count: 2,
                report: deliveredSuccess ? finalReport : excerpt,
              });
              expect(recovered.taskRunning[0].agent?.agent_id).toBe(finalAgent);
              if (finalAgent === 'agent-2') {
                const previous = recovered.taskAssigning.find(
                  (agent) => agent.agent_id === 'agent-1'
                )!.tasks[0];
                expect(previous.reAssignTo).toBe(owner.name);
                expect(previous.status).toBe('failed');
                expect(previous.report).toBe('Second attempt failed');
              }
              const before = structuredClone(recovered);
              await Promise.resolve();
              legacy.onclose();
              await vi.waitFor(() =>
                expect(
                  vi
                    .mocked(fetchGet)
                    .mock.calls.filter(
                      ([path]) => path === '/runs/live-run/events'
                    )
                ).toHaveLength(2)
              );
              await Promise.resolve();
              expect(store.getState().tasks['live-run']).toEqual(before);
            }
          );

          it.each([false, true])(
            'recovers actual Single Agent receipts by initiation Todo or authored Step (partial live structure=%s)',
            async (partial) => {
              const { store, streamContaining } = await startObservedLiveTask();
              const legacy = streamContaining('/chat');
              if (partial) {
                const firstTodo = completedSingleAgentDisplay.events.find(
                  (event) => event.legacy_step === 'todo_state'
                )!.payload;
                await legacy.onmessage({
                  data: JSON.stringify({
                    step: AgentStep.TODO_STATE,
                    data: {
                      ...firstTodo,
                      todos: firstTodo.todos!.map((todo) => ({
                        ...todo,
                        status:
                          todo.status === 'running'
                            ? 'in_progress'
                            : todo.status,
                      })),
                    },
                  }),
                });
              }
              vi.mocked(fetchGet).mockImplementation((path) =>
                Promise.resolve(
                  path === '/runs/live-run/events'
                    ? completedSingleAgentDisplay
                    : undefined
                )
              );
              publish(completedSingleAgentDisplay.events as any);
              legacy.onclose();
              await vi.waitFor(() =>
                expect(
                  store
                    .getState()
                    .tasks['live-run'].messages.some(
                      (message) =>
                        message.content ===
                        'The inputs and report are verified.'
                    )
                ).toBe(true)
              );
              const task = store.getState().tasks['live-run'];
              expect(task.tokens).toBe(123);
              for (const collection of [
                task.taskRunning,
                task.taskInfo,
                task.taskAssigning[0].tasks,
              ]) {
                expect(collection.map((todo) => todo.id)).toEqual([
                  'todo-1',
                  'todo-2',
                ]);
                const [first, second] = collection;
                expect(first).toMatchObject({
                  status: 'completed',
                  terminal: ['Inputs inspected.\n'],
                });
                expect(second).toMatchObject({
                  status: 'completed',
                  terminal: ['Report verified.\n'],
                });
                expect(first.toolkits).toEqual([
                  {
                    toolkitName: 'terminal',
                    toolkitMethods: 'shell_exec',
                    toolkitStatus: 'completed',
                    message: 'Completed successfully',
                  },
                ]);
                expect(second.toolkits).toEqual([
                  {
                    toolkitName: 'terminal',
                    toolkitMethods: 'shell_exec',
                    toolkitStatus: 'completed',
                    message: 'Completed successfully',
                  },
                  {
                    toolkitName: 'notice',
                    toolkitMethods: '',
                    toolkitStatus: 'completed',
                    message: 'Report validation passed.',
                  },
                ]);
                expect(
                  first.fileList?.map((file) => file.relativePath)
                ).toEqual(['reports/inputs.txt']);
                expect(
                  second.fileList?.map((file) => file.relativePath)
                ).toEqual(['reports/verified.txt']);
              }
              const before = structuredClone(task);
              await Promise.resolve();
              legacy.onclose();
              await vi.waitFor(() =>
                expect(
                  vi
                    .mocked(fetchGet)
                    .mock.calls.filter(
                      ([path]) => path === '/runs/live-run/events'
                    )
                ).toHaveLength(2)
              );
              await Promise.resolve();
              expect(store.getState().tasks['live-run']).toEqual(before);
            }
          );

          it('does not add journal totals to usage already delivered by legacy', async () => {
            const executionId = 'journal-legacy-overlap';
            const { store, streamContaining } = await startObservedLiveTask({
              executionId,
            });
            await streamContaining('/chat').onmessage({
              data: JSON.stringify({
                step: AgentStep.REQUEST_USAGE,
                data: { agent_id: 'developer-1', tokens: 123 },
              }),
            });
            const events = journal('run.failed');
            vi.mocked(fetchGet).mockResolvedValue(page(events));
            publish(events);
            await vi.waitFor(() =>
              expect(receipts(executionId)).toHaveLength(1)
            );
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(store.getState().tasks['live-run'].tokens).toBe(123);
            expect(receipts(executionId)).toEqual([
              expect.objectContaining({
                status: ExecutionStatus.Failed,
                tokens_used: 123,
              }),
            ]);
          });

          it('keeps delayed recovery on its original Run and execution when focus changes', async () => {
            const executionId = 'journal-original-execution';
            const { store } = await startObservedLiveTask({ executionId });
            let resolvePage!: (value: ReturnType<typeof page>) => void;
            vi.mocked(fetchGet).mockImplementation(
              () =>
                new Promise((resolve) => {
                  resolvePage = resolve;
                })
            );
            const events = journal('run.failed');
            publish(events);
            store.getState().create('new-run');
            store.getState().setExecutionId('new-run', 'new-execution');
            store.getState().setActiveTaskId('new-run');
            resolvePage(page(events));
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)?.tokens_used).toBe(123)
            );
            expect(store.getState().tasks['new-run'].tokens).toBe(0);
            expect(receipts('new-execution')).toEqual([]);
          });

          it.each([
            'removed',
            'execution replaced',
            'Resume admission',
          ] as const)(
            'ignores late journal reads after the original owner is %s',
            async (boundary) => {
              const executionId = `journal-owner-${boundary}`;
              const { store } = await startObservedLiveTask({ executionId });
              let resolvePage!: (value: ReturnType<typeof page>) => void;
              let journalSignal!: AbortSignal;
              vi.mocked(fetchGet).mockImplementation(
                (_path, _params, _headers, options) => {
                  if (!_path.endsWith('/events')) return Promise.resolve({});
                  journalSignal = options!.signal!;
                  return new Promise((resolve) => {
                    resolvePage = resolve;
                  });
                }
              );
              const events = journal('run.failed');
              publish(events);
              await vi.waitFor(() =>
                expect(receipts(executionId)).toHaveLength(1)
              );
              if (boundary === 'removed')
                store.getState().removeTask('live-run');
              else if (boundary === 'execution replaced')
                store
                  .getState()
                  .setExecutionId('live-run', 'replacement-execution');
              else {
                // Even a denied Resume invalidates recovery before readiness
                // yields. The backend still owns whether admission is legal.
                projectStoreState.mockReturnValue({
                  ...projectStoreState(),
                  getAllChatStores: () => [
                    { chatId: 'primary', chatStore: store },
                  ],
                  setActiveChatStore: vi.fn(),
                } as any);
                vi.mocked(fetchPost).mockRejectedValueOnce(
                  new Error('terminal Run cannot Resume')
                );
                await expect(
                  store
                    .getState()
                    .startTask(
                      'live-run',
                      undefined,
                      undefined,
                      undefined,
                      undefined,
                      undefined,
                      undefined,
                      'project-1',
                      'single' as any,
                      {
                        resumeRequestId: 'denied-resume',
                        preserveTaskId: true,
                        skipHistoryCreate: true,
                        awaitAdmission: true,
                      }
                    )
                ).rejects.toThrow('terminal Run cannot Resume');
              }
              resolvePage(page(events));
              await new Promise((resolve) => setTimeout(resolve, 0));
              expect(store.getState().tasks['live-run']?.tokens || 0).toBe(0);
              expect(receipts(executionId)).toHaveLength(1);
              expect(receipts('replacement-execution')).toEqual([]);
              if (boundary !== 'execution replaced')
                expect(journalSignal.aborted).toBe(true);
            }
          );
        });

        it.each([
          ['runtime.interrupted', false],
          ['run.interrupted', false],
          ['runtime.interrupted', true],
        ] as const)(
          'allows Resume after %s to complete the same execution (legacy error first=%s)',
          async (eventType, legacyErrorFirst) => {
            const executionId = `resume-${eventType}-${legacyErrorFirst}`;
            const { store, streamContaining } = await startObservedLiveTask({
              executionId,
            });
            if (legacyErrorFirst) {
              await streamContaining('/chat').onmessage({
                data: JSON.stringify({
                  step: AgentStep.ERROR,
                  data: {
                    message: 'Provider temporarily unavailable',
                    retryable: true,
                  },
                }),
              });
              expect(store.getState().tasks['live-run'].durableRunStatus).toBe(
                'interrupted'
              );
              // A completed Resume later supersedes exactly this error.
              expect(
                store
                  .getState()
                  .tasks['live-run'].messages.find(
                    (message) => message.step === AgentStep.ERROR
                  )?.resumable
              ).toBe(true);
              expect(fetchDelete).not.toHaveBeenCalledWith('/chat/project-1');
            }
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              canonicalEvent('live-run', eventType),
              'live'
            );
            await Promise.resolve();
            expect(receipts(executionId)).toEqual([]);
            expect(store.getState().tasks['live-run']).toMatchObject({
              status: ChatTaskStatus.FINISHED,
              durableRunStatus: 'interrupted',
              executionId,
            });

            projectStoreState.mockReturnValue({
              ...projectStoreState(),
              getAllChatStores: () => [{ chatId: 'primary', chatStore: store }],
              setActiveChatStore: vi.fn(),
            } as any);
            vi.mocked(fetchPost).mockResolvedValueOnce({
              attempt: { attempt_number: 2 },
            });
            await store
              .getState()
              .startTask(
                'live-run',
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                'project-1',
                'single' as any,
                {
                  resumeRequestId: `resume-${executionId}`,
                  preserveTaskId: true,
                  skipHistoryCreate: true,
                  awaitAdmission: true,
                }
              );
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              {
                ...canonicalEvent('live-run', 'run.attempt_started'),
                sequence: 2,
                run_version: 2,
                payload: { attempt_number: 2 },
              },
              'live'
            );
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              {
                ...canonicalEvent('live-run', 'run.completed'),
                sequence: 3,
                run_version: 3,
              },
              'live'
            );
            await streamContaining('/chat').onmessage({
              data: JSON.stringify({
                step: AgentStep.END,
                data: { message: 'Resumed successfully', tokens: 321 },
              }),
            });
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)).toMatchObject({
                status: ExecutionStatus.Completed,
                tokens_used: 321,
              })
            );
            expect(
              receipts(executionId).every(
                (receipt) => receipt.status === ExecutionStatus.Completed
              )
            ).toBe(true);
            expect(store.getState().tasks['live-run']).toMatchObject({
              durableRunStatus: 'completed',
              executionId,
            });
          }
        );

        it.each(['run.failed', 'run.cancelled'])(
          'keeps a true %s execution outcome immutable',
          async (eventType) => {
            const executionId = `immutable-${eventType}`;
            const { streamContaining } = await startObservedLiveTask({
              executionId,
            });
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              canonicalEvent('live-run', eventType),
              'live'
            );
            const status =
              eventType === 'run.failed'
                ? ExecutionStatus.Failed
                : ExecutionStatus.Cancelled;
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)?.status).toBe(status)
            );
            await streamContaining('/chat').onmessage({
              data: JSON.stringify({
                step: AgentStep.END,
                data: { tokens: 123 },
              }),
            });
            await proxyUpdateTriggerExecution(executionId, {
              status: ExecutionStatus.Completed,
              tokens_used: 123,
            });
            expect(receipts(executionId)).toHaveLength(1);
            expect(receipts(executionId)[0].status).toBe(status);
          }
        );

        it.each([
          [true, 0],
          [false, 0],
          [true, 17],
          [false, 17],
        ] as const)(
          'preserves final usage with independent terminal streams (canonical first=%s, partial tokens=%s)',
          async (canonicalFirst, partialTokens) => {
            const executionId = `terminal-usage-${canonicalFirst}-${partialTokens}`;
            const { store, streamContaining } = await startObservedLiveTask({
              executionId,
            });
            store.getState().addTokens('live-run', partialTokens);
            const complete = () =>
              runEventIngressRegistry.ingest(
                'project-1',
                'live-run',
                canonicalEvent('live-run', 'run.completed'),
                'live'
              );
            if (canonicalFirst) {
              complete();
              await vi.waitFor(() =>
                expect(receipts(executionId).at(-1)).toMatchObject({
                  status: ExecutionStatus.Completed,
                  tokens_used: partialTokens,
                })
              );
            }
            await streamContaining('/chat').onmessage({
              data: JSON.stringify({
                step: AgentStep.END,
                data: { message: 'Done', tokens: 123 },
              }),
            });
            if (!canonicalFirst) complete();
            await vi.waitFor(() =>
              expect(receipts(executionId).at(-1)).toMatchObject({
                status: ExecutionStatus.Completed,
                tokens_used: 123,
              })
            );
            expect(store.getState().tasks['live-run'].tokens).toBe(123);
            const sentCount = receipts(executionId).length;
            await proxyUpdateTriggerExecution(executionId, {
              status: ExecutionStatus.Completed,
              tokens_used: 0,
            });
            expect(receipts(executionId)).toHaveLength(sentCount);
            expect(receipts(executionId).at(-1)?.tokens_used).toBe(123);
          }
        );
      });

      it('reports a canonical-only trigger failure without waiting for the legacy ERROR frame', async () => {
        const { store } = await startObservedLiveTask({
          initialRunId: 'trigger-run',
          executionId: 'execution-canonical-failure',
        });
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );

        runEventIngressRegistry.ingest(
          'project-1',
          'trigger-run',
          canonicalEvent(
            'trigger-run',
            'run.failed',
            'Workspace cleanup failed.'
          ),
          'live'
        );

        await vi.waitFor(() =>
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledWith(
            'execution-canonical-failure',
            expect.objectContaining({
              status: ExecutionStatus.Failed,
              error_message: 'Workspace cleanup failed.',
            }),
            { projectId: 'project-1' }
          )
        );
        expect(store.getState().tasks['trigger-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
          isPending: false,
        });
      });

      it.each(['run.failed', 'run.cancelled', 'run.interrupted'])(
        'cancels plan auto-confirm when %s settles the Run',
        async (eventType) => {
          const { store, streamContaining } = await startObservedLiveTask();
          vi.useFakeTimers();
          try {
            await streamContaining('/chat').onmessage?.({
              data: JSON.stringify({
                step: AgentStep.TO_SUB_TASKS,
                data: {
                  sub_tasks: [{ id: 'sub1', content: 'Build the page' }],
                },
              }),
            });
            expect(
              store.getState().tasks['live-run'].autoConfirmDeadline
            ).not.toBeNull();
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              canonicalEvent('live-run', eventType),
              'live'
            );
            expect(
              store.getState().tasks['live-run'].autoConfirmDeadline
            ).toBeNull();
            vi.mocked(fetchPost).mockClear();
            await vi.advanceTimersByTimeAsync(30001);
            expect(store.getState().tasks['live-run'].status).toBe(
              ChatTaskStatus.FINISHED
            );
            expect(fetchPost).not.toHaveBeenCalledWith(
              '/task/project-1/start',
              {}
            );
          } finally {
            vi.useRealTimers();
          }
        }
      );

      it.each([
        ['edit', false],
        ['edit', true],
        ['start', false],
        ['start', true],
      ] as const)(
        'does not revive a terminal Run after plan %s resolves (rejected=%s)',
        async (phase, rejected) => {
          const { store, streamContaining } = await startObservedLiveTask();
          await streamContaining('/chat').onmessage?.({
            data: JSON.stringify({
              step: AgentStep.TO_SUB_TASKS,
              data: { sub_tasks: [{ id: 'sub1', content: 'Build the page' }] },
            }),
          });
          let resolveRequest!: () => void;
          let rejectRequest!: (error: Error) => void;
          const pending = new Promise<void>((resolve, reject) => {
            resolveRequest = resolve;
            rejectRequest = reject;
          });
          const request = vi.mocked(phase === 'edit' ? fetchPut : fetchPost);
          request.mockImplementationOnce(() => pending);
          const confirming = store
            .getState()
            .handleConfirmTask('project-1', 'live-run');
          await vi.waitFor(() => expect(request).toHaveBeenCalled());
          runEventIngressRegistry.ingest(
            'project-1',
            'live-run',
            canonicalEvent('live-run', 'run.failed'),
            'live'
          );
          if (rejected) rejectRequest(new Error('late request failure'));
          else resolveRequest();
          await confirming;
          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            taskTime: 0,
            autoConfirmDeadline: null,
          });
          if (phase === 'edit')
            expect(fetchPost).not.toHaveBeenCalledWith(
              '/task/project-1/start',
              {}
            );
        }
      );

      it('does not rearm auto-confirm when saving finishes after a terminal event', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        await streamContaining('/chat').onmessage?.({
          data: JSON.stringify({
            step: AgentStep.TO_SUB_TASKS,
            data: { sub_tasks: [{ id: 'sub1', content: 'Build the page' }] },
          }),
        });
        let resolveSave!: () => void;
        vi.mocked(fetchPut).mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveSave = resolve;
            })
        );
        const saving = store.getState().savePlan('live-run');
        runEventIngressRegistry.ingest(
          'project-1',
          'live-run',
          canonicalEvent('live-run', 'run.failed'),
          'live'
        );
        resolveSave();
        await saving;
        expect(store.getState().tasks['live-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          autoConfirmDeadline: null,
        });
        expect(fetchPost).not.toHaveBeenCalledWith('/task/project-1/start', {});
      });

      it('does not let an old save overwrite plan edits after terminal and Resume', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        await streamContaining('/chat').onmessage?.({
          data: JSON.stringify({
            step: AgentStep.TO_SUB_TASKS,
            data: { sub_tasks: [{ id: 'sub1', content: 'Build the page' }] },
          }),
        });
        let resolveSave!: () => void;
        vi.mocked(fetchPut).mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveSave = resolve;
            })
        );
        const saving = store.getState().savePlan('live-run');
        runEventIngressRegistry.ingest(
          'project-1',
          'live-run',
          canonicalEvent('live-run', 'run.interrupted'),
          'live'
        );
        store.getState().setStatus('live-run', ChatTaskStatus.PENDING);
        store.getState().setPlanDirty('live-run', true);
        const resumedDeadline = Date.now() + 45_000;
        store.getState().setAutoConfirmDeadline('live-run', resumedDeadline);

        resolveSave();
        await saving;

        expect(store.getState().tasks['live-run']).toMatchObject({
          status: ChatTaskStatus.PENDING,
          planDirty: true,
          autoConfirmDeadline: resumedDeadline,
        });
        expect(fetchPost).not.toHaveBeenCalledWith('/task/project-1/start', {});
      });

      it('does not let an old auto-confirm callback clear the resumed plan state', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        vi.useFakeTimers();
        try {
          await streamContaining('/chat').onmessage?.({
            data: JSON.stringify({
              step: AgentStep.TO_SUB_TASKS,
              data: { sub_tasks: [{ id: 'sub1', content: 'Build the page' }] },
            }),
          });
          let resolveEdit!: () => void;
          vi.mocked(fetchPut).mockImplementationOnce(
            () =>
              new Promise<void>((resolve) => {
                resolveEdit = resolve;
              })
          );
          vi.advanceTimersByTime(30_000);
          expect(fetchPut).toHaveBeenCalledWith(
            '/task/project-1',
            expect.anything()
          );

          runEventIngressRegistry.ingest(
            'project-1',
            'live-run',
            canonicalEvent('live-run', 'run.interrupted'),
            'live'
          );
          store.getState().setStatus('live-run', ChatTaskStatus.PENDING);
          store.getState().setPlanDirty('live-run', true);
          const resumedDeadline = Date.now() + 45_000;
          store.getState().setAutoConfirmDeadline('live-run', resumedDeadline);

          resolveEdit();
          await vi.advanceTimersByTimeAsync(0);

          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.PENDING,
            planDirty: true,
            autoConfirmDeadline: resumedDeadline,
          });
          expect(fetchPost).not.toHaveBeenCalledWith(
            '/task/project-1/start',
            {}
          );
        } finally {
          vi.useRealTimers();
        }
      });

      it('invalidates a pending plan confirmation across terminal and Resume', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        await streamContaining('/chat').onmessage?.({
          data: JSON.stringify({
            step: AgentStep.TO_SUB_TASKS,
            data: { sub_tasks: [{ id: 'sub1', content: 'Build the page' }] },
          }),
        });
        let resolveEdit!: () => void;
        vi.mocked(fetchPut).mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveEdit = resolve;
            })
        );
        const confirming = store
          .getState()
          .handleConfirmTask('project-1', 'live-run');
        runEventIngressRegistry.ingest(
          'project-1',
          'live-run',
          canonicalEvent('live-run', 'run.interrupted'),
          'live'
        );
        store.getState().setStatus('live-run', ChatTaskStatus.PENDING);
        resolveEdit();
        await confirming;
        expect(store.getState().tasks['live-run'].status).toBe(
          ChatTaskStatus.PENDING
        );
        expect(fetchPost).not.toHaveBeenCalledWith('/task/project-1/start', {});
      });

      it.each([
        ['completed', ExecutionStatus.Completed],
        ['failed', ExecutionStatus.Failed],
        ['cancelled', ExecutionStatus.Cancelled],
        ['interrupted', undefined],
      ] as const)(
        'settles a reconciled %s snapshot without a terminal event',
        async (status, executionStatus) => {
          const runId = `reconciled-${status}`;
          const executionId = `execution-${runId}`;
          const { store, streamContaining } = await startObservedLiveTask({
            initialRunId: runId,
            executionId,
          });
          const signal = streamContaining('/chat').signal as AbortSignal;
          vi.mocked(fetchGet).mockResolvedValueOnce({
            project_id: 'project-1',
            run_id: runId,
            status,
            version: 2,
            origin: 'local',
            updated_at: Date.now() / 1000,
            latest_attempt: { attempt_number: 1, status },
            total_attempt_elapsed_ms: 1200,
          });

          await streamContaining(`/runs/${runId}/stream`).onmessage?.({
            event: 'runtime_detached',
            data: '{}',
          });

          await vi.waitFor(() =>
            expect(store.getState().tasks[runId]).toMatchObject({
              status: ChatTaskStatus.FINISHED,
              durableRunStatus: status,
              isPending: false,
              elapsed: 1200,
            })
          );
          expect(hasActiveSSEConnection([runId])).toBe(false);
          expect(hasSSETransportForTasks([runId])).toBe(status === 'completed');
          expect(signal.aborted).toBe(status !== 'completed');
          expect(runDomainEventHub.listenerCount()).toBe(0);
          if (executionStatus) {
            expect(proxyUpdateTriggerExecution).toHaveBeenCalledWith(
              executionId,
              expect.objectContaining({ status: executionStatus }),
              { projectId: 'project-1' }
            );
          } else {
            expect(proxyUpdateTriggerExecution).not.toHaveBeenCalled();
          }

          runEventIngressRegistry.ingest(
            'project-1',
            runId,
            canonicalEvent(runId, `run.${status}`),
            'live'
          );
          expect(
            vi
              .mocked(proxyUpdateTriggerExecution)
              .mock.calls.filter(
                ([id, update]) =>
                  id === executionId &&
                  update.status !== ExecutionStatus.Running
              )
          ).toHaveLength(executionStatus ? 1 : 0);
        }
      );

      describe('task timer while the Run waits for the user', () => {
        const startedAt = Date.parse('2026-10-01T10:00:00.000Z');
        let sequence = 0;

        beforeEach(() => {
          // The legacy chat view, as a rollback build renders it.
          vi.stubEnv('VITE_CHATBOX_EVENT_BUS', 'false');
          vi.useFakeTimers({ toFake: ['Date'] });
          vi.setSystemTime(startedAt);
          sequence = 0;
        });

        afterEach(() => {
          vi.useRealTimers();
          vi.unstubAllEnvs();
        });

        const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
        const taskOf = (store: ReturnType<typeof createChatStoreInstance>) =>
          store.getState().tasks['live-run'];
        /** What the legacy work log shows for the task right now. */
        const shownMs = (store: ReturnType<typeof createChatStoreInstance>) =>
          settleTaskElapsedMs(taskOf(store), Date.now());
        const sendLegacy = (
          streamContaining: (path: string) => any,
          step: string,
          data: Record<string, unknown>
        ) =>
          streamContaining('/chat').onmessage?.({
            data: JSON.stringify({ step, data }),
          });
        /** Deliver a durable Run event on the Run's own event stream. */
        const deliver = async (
          streamContaining: (path: string) => any,
          eventType: string,
          payload: Record<string, unknown> = {}
        ) => {
          sequence += 1;
          await streamContaining('/runs/live-run/stream').onmessage?.({
            event: 'run_event',
            data: JSON.stringify({
              event_id: `live-run:${sequence}`,
              event_type: eventType,
              legacy_step: null,
              payload,
              project_id: 'project-1',
              run_id: 'live-run',
              sequence,
              run_version: sequence,
              created_at: Date.now() / 1000,
            }),
          });
          // The observer checks the Run projection in a microtask.
          await Promise.resolve();
          await Promise.resolve();
        };
        const approvalRequested = (id: string) => ({
          approval_id: id,
          prompt: { question: 'Allow the write?' },
        });
        const approvalDecided = (
          id: string,
          continued = true,
          remaining = 0
        ) => ({
          approval_id: id,
          interaction_id: id,
          decision: continued ? 'approved' : 'rejected',
          continued_attempt: continued,
          remaining_interaction_count: remaining,
        });
        const startWorking = async () => {
          expect(isChatEventTimelineEnabled()).toBe(false);
          const started = await startObservedLiveTask();
          await deliver(started.streamContaining, 'run.attempt_started', {
            attempt_number: 1,
          });
          await sendLegacy(started.streamContaining, AgentStep.TODO_STATE, {
            agent_id: 'single-1',
            todos: [
              { id: 'sub-1', content: 'Write the file', status: 'in_progress' },
            ],
          });
          expect(taskOf(started.store)).toMatchObject({
            status: ChatTaskStatus.RUNNING,
            taskTime: Date.now(),
          });
          return started;
        };
        const controlOf =
          (store: ReturnType<typeof createChatStoreInstance>) =>
          (action: 'pause' | 'resume') =>
            takeControlOfTask({
              chatStore: store.getState(),
              action,
              projectId: 'project-1',
              taskId: 'live-run',
              request: vi.fn().mockResolvedValue(undefined),
            });

        it.each(['terminal event', 'run read'] as const)(
          'holds the time worked during an approval and settles on the Run total after a %s',
          async (ending) => {
            const { store, streamContaining } = await startWorking();
            advance(2_000);
            expect(shownMs(store)).toBe(2_000);

            await deliver(
              streamContaining,
              'approval.requested',
              approvalRequested('approval:call-1')
            );
            await sendLegacy(streamContaining, AgentStep.ASK, {
              agent: 'single_agent',
              interaction_id: 'approval:call-1',
              interaction_type: 'approval',
              approval_id: 'approval:call-1',
              question: 'Allow the write?',
            });
            expect(taskOf(store).taskTime).toBe(0);
            advance(30_000);
            // A step that arrives late on the chat stream does not restart it.
            await sendLegacy(streamContaining, AgentStep.TODO_STATE, {
              agent_id: 'single-1',
              todos: [
                {
                  id: 'sub-1',
                  content: 'Write the file',
                  status: 'in_progress',
                },
              ],
            });
            expect(shownMs(store)).toBe(2_000);
            advance(30_000);
            expect(shownMs(store)).toBe(2_000);

            await deliver(
              streamContaining,
              'approval.decided',
              approvalDecided('approval:call-1')
            );
            expect(shownMs(store)).toBe(2_000);
            advance(3_000);
            expect(shownMs(store)).toBe(5_000);

            if (ending === 'terminal event') {
              await deliver(streamContaining, 'run.completed');
            } else {
              vi.mocked(fetchGet).mockResolvedValueOnce({
                project_id: 'project-1',
                run_id: 'live-run',
                status: 'completed',
                version: sequence + 1,
                origin: 'local',
                updated_at: Date.now() / 1000,
                latest_attempt: { attempt_number: 1, status: 'completed' },
                // The backend leaves the approval wait out of the Run total.
                total_attempt_elapsed_ms: 5_000,
              });
              await streamContaining('/runs/live-run/stream').onmessage?.({
                event: 'runtime_detached',
                data: '{}',
              });
            }
            await vi.waitFor(() =>
              expect(taskOf(store).status).toBe(ChatTaskStatus.FINISHED)
            );
            expect(taskOf(store)).toMatchObject({
              taskTime: 0,
              elapsed: 5_000,
            });
            advance(10_000);
            expect(shownMs(store)).toBe(5_000);
          }
        );

        it('stays held until the last of two overlapping approvals is answered', async () => {
          const { store, streamContaining } = await startWorking();
          advance(2_000);
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-1')
          );
          advance(8_000);
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-2')
          );
          advance(20_000);
          await deliver(
            streamContaining,
            'approval.decided',
            approvalDecided('approval:call-1', false, 1)
          );
          expect(
            runProjectionStore.getRun('project-1', 'live-run')?.status
          ).toBe('waiting_for_user');
          advance(20_000);
          expect(shownMs(store)).toBe(2_000);

          await deliver(
            streamContaining,
            'approval.decided',
            approvalDecided('approval:call-2')
          );
          advance(3_000);
          expect(shownMs(store)).toBe(5_000);
        });

        it('continues after the remaining approval is answered when another one was cancelled', async () => {
          const { store, streamContaining } = await startWorking();
          advance(2_000);
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-1')
          );
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-2')
          );
          advance(10_000);
          // The other request is still open, so the task is not interrupted.
          await deliver(streamContaining, 'approval.cancelled', {
            approval_id: 'approval:call-1',
            interaction_id: 'approval:call-1',
            decision: 'rejected',
            continued_attempt: false,
            remaining_interaction_count: 1,
          });
          expect(
            runProjectionStore.getRun('project-1', 'live-run')?.status
          ).toBe('waiting_for_user');
          expect(taskOf(store).status).toBe(ChatTaskStatus.RUNNING);
          advance(10_000);
          expect(shownMs(store)).toBe(2_000);

          await deliver(
            streamContaining,
            'approval.decided',
            approvalDecided('approval:call-2')
          );
          advance(3_000);
          expect(shownMs(store)).toBe(5_000);
          expect(taskOf(store).status).toBe(ChatTaskStatus.RUNNING);
        });

        it.each(['active', 'queued'] as const)(
          'closes the %s card of a cancelled approval and keeps the other one',
          async (cancelledCard) => {
            const { store, streamContaining } = await startWorking();
            for (const id of ['approval:call-1', 'approval:call-2']) {
              await deliver(
                streamContaining,
                'approval.requested',
                approvalRequested(id)
              );
              await sendLegacy(streamContaining, AgentStep.ASK, {
                agent: 'single_agent',
                interaction_id: id,
                interaction_type: 'approval',
                approval_id: id,
                question: 'Allow the write?',
              });
            }
            const lastAsk = () =>
              taskOf(store).messages.findLast(
                (message) => message.step === AgentStep.ASK
              )?.interaction?.interaction_id;
            expect(lastAsk()).toBe('approval:call-1');
            expect(
              taskOf(store).askList.map(
                (message) => message.interaction?.interaction_id
              )
            ).toEqual(['approval:call-2']);

            const cancelled =
              cancelledCard === 'active'
                ? 'approval:call-1'
                : 'approval:call-2';
            const remaining =
              cancelledCard === 'active'
                ? 'approval:call-2'
                : 'approval:call-1';
            await deliver(streamContaining, 'approval.cancelled', {
              approval_id: cancelled,
              interaction_id: cancelled,
              decision: 'rejected',
              continued_attempt: false,
              remaining_interaction_count: 1,
            });

            expect(taskOf(store).status).toBe(ChatTaskStatus.RUNNING);
            expect(taskOf(store).activeAsk).toBe('single_agent');
            expect(lastAsk()).toBe(remaining);
            expect(taskOf(store).askList).toEqual([]);
          }
        );

        it('ends as cancelled when stopped while an approval waits', async () => {
          const { store, streamContaining } = await startWorking();
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-1')
          );
          await deliver(streamContaining, 'run.cancel_requested');
          // The backend closes the open request with the Run's own end.
          await deliver(streamContaining, 'approval.cancelled', {
            approval_id: 'approval:call-1',
            interaction_id: 'approval:call-1',
            decision: 'rejected',
            continued_attempt: false,
            reason: 'run_terminal:cancelled',
            source: 'system',
          });
          expect(taskOf(store).durableRunStatus).not.toBe('interrupted');
          await deliver(streamContaining, 'run.cancelled');
          await vi.waitFor(() =>
            expect(taskOf(store).durableRunStatus).toBe('cancelled')
          );
        });

        it('holds the time worked while a question waits for an answer', async () => {
          const { store, streamContaining } = await startWorking();
          advance(2_000);
          await deliver(streamContaining, 'interaction.requested', {
            interaction_id: 'question-1',
            interaction_type: 'question',
            request: { question: 'Which region?' },
          });
          await sendLegacy(streamContaining, AgentStep.ASK, {
            agent: 'single_agent',
            interaction_id: 'question-1',
            interaction_type: 'question',
            question: 'Which region?',
          });
          advance(58_000);
          expect(shownMs(store)).toBe(2_000);

          await deliver(streamContaining, 'interaction.resolved', {
            interaction_id: 'question-1',
            interaction_type: 'question',
            decision: { reply: 'eu-west' },
            continued_attempt: true,
            remaining_interaction_count: 0,
          });
          advance(3_000);
          expect(shownMs(store)).toBe(5_000);
        });

        it('keeps the time worked when the decision ends the Run', async () => {
          const { store, streamContaining } = await startWorking();
          advance(2_000);
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-1')
          );
          advance(60_000);
          await deliver(
            streamContaining,
            'approval.decided',
            approvalDecided('approval:call-1', false)
          );
          await vi.waitFor(() =>
            expect(taskOf(store).status).toBe(ChatTaskStatus.FINISHED)
          );
          expect(taskOf(store)).toMatchObject({
            durableRunStatus: 'interrupted',
            taskTime: 0,
            elapsed: 2_000,
          });
        });

        it('keeps a pause taken before the wait off the time shown', async () => {
          const { store, streamContaining } = await startWorking();
          const control = controlOf(store);
          advance(2_000);
          await control('pause');
          advance(10_000);
          await control('resume');
          advance(2_000);
          await deliver(
            streamContaining,
            'approval.requested',
            approvalRequested('approval:call-1')
          );
          advance(60_000);
          expect(shownMs(store)).toBe(4_000);
          await deliver(
            streamContaining,
            'approval.decided',
            approvalDecided('approval:call-1')
          );
          advance(1_000);
          expect(shownMs(store)).toBe(5_000);
        });

        it.each(['before', 'after'] as const)(
          'adds nothing for a pause during the wait resumed %s the answer',
          async (resumed) => {
            const { store, streamContaining } = await startWorking();
            const control = controlOf(store);
            advance(2_000);
            await deliver(
              streamContaining,
              'approval.requested',
              approvalRequested('approval:call-1')
            );
            advance(20_000);
            await control('pause');
            expect(taskOf(store)).toMatchObject({
              status: ChatTaskStatus.PAUSE,
              taskTime: 0,
              elapsed: 2_000,
            });
            advance(10_000);
            if (resumed === 'before') {
              await control('resume');
              advance(30_000);
              expect(taskOf(store)).toMatchObject({
                status: ChatTaskStatus.RUNNING,
                taskTime: 0,
              });
              expect(shownMs(store)).toBe(2_000);
              await deliver(
                streamContaining,
                'approval.decided',
                approvalDecided('approval:call-1')
              );
            } else {
              await deliver(
                streamContaining,
                'approval.decided',
                approvalDecided('approval:call-1')
              );
              advance(30_000);
              expect(shownMs(store)).toBe(2_000);
              await control('resume');
            }
            expect(shownMs(store)).toBe(2_000);
            advance(3_000);
            expect(shownMs(store)).toBe(5_000);
          }
        );
      });

      it('shows a model error that is the only frame of a follow-up Run', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        const stream = streamContaining('/chat');
        const send = (step: string, data: object) =>
          stream.onmessage({ data: JSON.stringify({ step, data }) });
        const errors = (runId: string) =>
          store
            .getState()
            .tasks[runId].messages.filter((m) => m.step === AgentStep.ERROR)
            .map((m) => m.content);

        await send(AgentStep.END, { content: 'Done' });
        store.getState().create('follow-up-run');
        store.getState().setNextTaskId('follow-up-run');
        store.getState().setIsPending('follow-up-run', true);

        // Without a Run id it can only belong to the Run that has finished.
        await send(AgentStep.ERROR, { message: 'Late error' });
        expect(errors('live-run')).toEqual([]);
        expect(errors('follow-up-run')).toEqual([]);

        await send(AgentStep.ERROR, {
          message: 'Request blocked',
          retryable: false,
          task_id: 'follow-up-run',
        });
        expect(errors('live-run')).toEqual([]);
        expect(errors('follow-up-run')).toEqual([
          expect.stringContaining('Request blocked'),
        ]);
        expect(store.getState().tasks['follow-up-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
          isPending: false,
        });
      });

      it('ignores the previous Run snapshot after rebinding to a follow-up', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        const signal = await switchLegacyStreamToFollowUp({
          store,
          streamContaining,
        });
        runProjectionStore.upsertRunSummaries('project-1', [
          {
            project_id: 'project-1',
            run_id: 'live-run',
            status: 'failed',
            version: 3,
            updated_at: Date.now(),
          },
        ]);
        await Promise.resolve();
        expect(hasActiveSSEConnection(['follow-up-run'])).toBe(true);
        expect(signal.aborted).toBe(false);
        expect(runDomainEventHub.listenerCount()).toBe(1);

        runProjectionStore.upsertRunSummaries('project-1', [
          {
            project_id: 'project-1',
            run_id: 'follow-up-run',
            status: 'failed',
            version: 3,
            updated_at: Date.now(),
          },
        ]);
        await vi.waitFor(() =>
          expect(store.getState().tasks['follow-up-run'].status).toBe(
            ChatTaskStatus.FINISHED
          )
        );
        expect(signal.aborted).toBe(true);
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it('keeps follow-up terminal ownership when the legacy stream reopens', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        const signal = await switchLegacyStreamToFollowUp({
          store,
          streamContaining,
        });
        await streamContaining('/chat').onopen?.(
          new Response('', {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })
        );
        runEventIngressRegistry.ingest(
          'project-1',
          'follow-up-run',
          canonicalEvent('follow-up-run', 'run.failed'),
          'live'
        );
        expect(store.getState().tasks['follow-up-run'].status).toBe(
          ChatTaskStatus.FINISHED
        );
        expect(signal.aborted).toBe(true);
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it('announces a reopened legacy stream so waiting requests re-check Brain', async () => {
        const reopened = vi.fn();
        const listener = (event: Event) =>
          reopened((event as CustomEvent).detail);
        window.addEventListener(RUN_STREAM_REOPENED_EVENT, listener);
        try {
          const { streamContaining } = await startObservedLiveTask();
          expect(reopened).not.toHaveBeenCalled();
          await streamContaining('/chat').onopen?.(
            new Response('', {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            })
          );
          expect(reopened).toHaveBeenCalledWith({ runId: 'live-run' });
        } finally {
          window.removeEventListener(RUN_STREAM_REOPENED_EVENT, listener);
        }
      });

      it.each(['event', 'snapshot'] as const)(
        'settles only the admitted Resume attempt from a terminal %s',
        async (terminalSource) => {
          const runId = `resumed-run-${terminalSource}`;
          vi.mocked(fetchPost).mockResolvedValueOnce({
            run_id: runId,
            attempt: { attempt_number: 2 },
          });
          const { store, streamContaining } = await startObservedLiveTask({
            initialRunId: runId,
            projectedStatus: 'interrupted',
            resumeRequestId: 'resume-request',
          });
          const signal = streamContaining('/chat').signal as AbortSignal;
          expect(signal.aborted).toBe(false);
          expect(hasActiveSSEConnection([runId])).toBe(true);
          expect(store.getState().tasks[runId].status).toBe(
            ChatTaskStatus.PENDING
          );

          // Canonical catch-up can replay the preceding Attempt's terminal
          // receipt before the admitted Attempt's start reaches this renderer.
          runEventIngressRegistry.ingest(
            'project-1',
            runId,
            canonicalEvent(runId, 'run.interrupted'),
            'reconnect_catch_up'
          );
          const eventStore = getProjectEventStore('project-1');
          eventStore.reconcileRunSummary(
            {
              project_id: 'project-1',
              run_id: runId,
              status: 'interrupted',
              version: 1,
              updated_at: Date.now(),
              latest_attempt: { attempt_number: 1, status: 'interrupted' },
            },
            eventStore.getIncarnation()
          );
          vi.mocked(fetchGet).mockRejectedValueOnce(
            new TypeError('NetworkError')
          );
          await streamContaining('/chat').onmessage?.({
            event: 'runtime_detached',
            data: '{}',
          });
          for (let i = 0; i < 20; i++) await Promise.resolve();
          expect(store.getState().tasks[runId].status).toBe(
            ChatTaskStatus.PENDING
          );
          expect(signal.aborted).toBe(false);
          expect(runDomainEventHub.listenerCount()).toBe(1);

          runEventIngressRegistry.ingest(
            'project-1',
            runId,
            {
              ...canonicalEvent(runId, 'run.attempt_started'),
              sequence: 2,
              run_version: 3,
              payload: { attempt_number: 2 },
            },
            'live'
          );
          if (terminalSource === 'event') {
            runEventIngressRegistry.ingest(
              'project-1',
              runId,
              {
                ...canonicalEvent(runId, 'run.failed'),
                sequence: 3,
                run_version: 4,
              },
              'live'
            );
          } else {
            runProjectionStore.upsertRunSummaries('project-1', [
              {
                project_id: 'project-1',
                run_id: runId,
                status: 'failed',
                version: 4,
                updated_at: Date.now(),
                latest_attempt: { attempt_number: 2, status: 'failed' },
              },
            ]);
          }
          await vi.waitFor(() =>
            expect(store.getState().tasks[runId]).toMatchObject({
              status: ChatTaskStatus.FINISHED,
              durableRunStatus: 'failed',
            })
          );
          expect(signal.aborted).toBe(true);
          expect(runDomainEventHub.listenerCount()).toBe(0);
        }
      );

      it('ignores a replayed terminal behind a newer running snapshot', async () => {
        const runId = 'newer-running-attempt';
        const { store, streamContaining } = await startObservedLiveTask({
          initialRunId: runId,
        });
        const signal = streamContaining('/chat').signal as AbortSignal;
        runProjectionStore.upsertRunSummaries('project-1', [
          {
            project_id: 'project-1',
            run_id: runId,
            status: 'running',
            version: 3,
            updated_at: Date.now(),
            latest_attempt: { attempt_number: 2, status: 'running' },
          },
        ]);
        runEventIngressRegistry.ingest(
          'project-1',
          runId,
          canonicalEvent(runId, 'run.failed'),
          'reconnect_catch_up'
        );
        await Promise.resolve();
        expect(store.getState().tasks[runId].status).not.toBe(
          ChatTaskStatus.FINISHED
        );
        expect(signal.aborted).toBe(false);
        expect(runDomainEventHub.listenerCount()).toBe(1);

        runEventIngressRegistry.ingest(
          'project-1',
          runId,
          {
            ...canonicalEvent(runId, 'run.failed'),
            event_id: 'current-attempt-terminal',
            sequence: 2,
            run_version: 4,
          },
          'live'
        );
        expect(store.getState().tasks[runId].status).toBe(
          ChatTaskStatus.FINISHED
        );
        expect(signal.aborted).toBe(true);
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it('delegates one canonical terminal receipt without enqueueing a competing legacy outcome', async () => {
        vi.mocked(proxyUpdateTriggerExecution).mockResolvedValue(undefined);
        const { streamContaining } = await startObservedLiveTask({
          initialRunId: 'trigger-retry-run',
          executionId: 'execution-canonical-retry',
        });
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );

        runEventIngressRegistry.ingest(
          'project-1',
          'trigger-retry-run',
          canonicalEvent(
            'trigger-retry-run',
            'run.failed',
            'Canonical cleanup failed.'
          ),
          'live'
        );
        // Model a legacy ERROR frame that was already queued when the
        // canonical terminal receipt disposed the observer and transport.
        await streamContaining('/chat').onmessage?.({
          data: JSON.stringify({
            step: AgentStep.ERROR,
            data: { message: 'Legacy cleanup failed.' },
          }),
        });

        await vi.waitFor(() =>
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledTimes(1)
        );
        const terminalUpdates = vi
          .mocked(proxyUpdateTriggerExecution)
          .mock.calls.map(([, update]) => update.status);
        expect(terminalUpdates).toEqual([ExecutionStatus.Failed]);
        expect(proxyUpdateTriggerExecution).toHaveBeenLastCalledWith(
          'execution-canonical-retry',
          expect.objectContaining({
            status: ExecutionStatus.Failed,
            error_message: 'Canonical cleanup failed.',
          }),
          { projectId: 'project-1' }
        );
      });

      it('reports a terminal trigger status after an earlier running update', async () => {
        let resolveRunningUpdate!: () => void;
        vi.mocked(proxyUpdateTriggerExecution)
          .mockImplementationOnce(
            () =>
              new Promise<void>((resolve) => {
                resolveRunningUpdate = resolve;
              })
          )
          .mockResolvedValue(undefined);
        const { store, streamContaining } = await startObservedLiveTask({
          initialRunId: 'trigger-initial-run',
        });
        const legacyStream = streamContaining('/chat');
        await legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.CONFIRMED,
            data: { question: 'Initial scheduled task' },
          }),
        });
        store.getState().setNextTaskId('trigger-follow-up-run');
        store
          .getState()
          .setNextExecutionId(
            'trigger-initial-run',
            'execution-running-then-failed'
          );

        await legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.CONFIRMED,
            data: { question: 'Continue scheduled task' },
          }),
        });
        await vi.waitFor(() =>
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledWith(
            'execution-running-then-failed',
            expect.objectContaining({ status: ExecutionStatus.Running }),
            { projectId: 'project-1' }
          )
        );

        runEventIngressRegistry.ingest(
          'project-1',
          'trigger-follow-up-run',
          canonicalEvent(
            'trigger-follow-up-run',
            'run.failed',
            'Follow-up failed.'
          ),
          'live'
        );

        // ChatStore delegates both receipts immediately. The trigger API owns
        // their per-execution serialization and durable terminal delivery.
        expect(proxyUpdateTriggerExecution).toHaveBeenCalledTimes(2);
        resolveRunningUpdate();

        await vi.waitFor(() =>
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledWith(
            'execution-running-then-failed',
            expect.objectContaining({
              status: ExecutionStatus.Failed,
              error_message: 'Follow-up failed.',
            }),
            { projectId: 'project-1' }
          )
        );
      });

      it('rebinds the terminal observer and ingress when the legacy stream switches to a follow-up Run', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );
        const signal = await switchLegacyStreamToFollowUp({
          store,
          streamContaining,
        });

        await vi.waitFor(() =>
          expect(runEventIngressRegistry.has('follow-up-run')).toBe(true)
        );
        expect(runDomainEventHub.listenerCount()).toBe(1);

        runEventIngressRegistry.ingest(
          'project-1',
          'live-run',
          canonicalEvent('live-run', 'run.failed'),
          'live'
        );
        expect(store.getState().tasks['follow-up-run'].status).not.toBe(
          ChatTaskStatus.FINISHED
        );
        expect(runDomainEventHub.listenerCount()).toBe(1);

        runEventIngressRegistry.ingest(
          'project-1',
          'follow-up-run',
          canonicalEvent('follow-up-run', 'run.failed'),
          'live'
        );
        expect(store.getState().tasks['follow-up-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
          isPending: false,
        });
        expect(runDomainEventHub.listenerCount()).toBe(0);
        expect(signal.aborted).toBe(true);
      });

      it('keeps the follow-up observer active when NEW_TASK_STATE races an async END handler', async () => {
        const { store, streamContaining } = await startObservedLiveTask({
          executionId: 'execution-before-follow-up',
        });
        const legacyStream = streamContaining('/chat');
        const signal = legacyStream.signal as AbortSignal;
        store.getState().setNextTaskId('follow-up-run');

        // The real fetch-event-source dispatcher does not await this Promise
        // before invoking the next onmessage callback.
        const endHandling = legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.END,
            data: { content: 'Done' },
          }),
        });
        const followUpHandling = legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.NEW_TASK_STATE,
            data: {
              task_id: 'follow-up-run',
              content: 'Improve the game',
            },
          }),
        });
        await Promise.all([endHandling, followUpHandling]);

        await vi.waitFor(() =>
          expect(runEventIngressRegistry.has('follow-up-run')).toBe(true)
        );
        expect(hasActiveSSEConnection(['live-run'])).toBe(false);
        expect(hasActiveSSEConnection(['follow-up-run'])).toBe(true);
        expect(hasAnyActiveLegacySSEConnection()).toBe(true);
        expect(runDomainEventHub.listenerCount()).toBe(1);
        expect(signal.aborted).toBe(false);
        await vi.waitFor(() =>
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledWith(
            'execution-before-follow-up',
            expect.objectContaining({ status: ExecutionStatus.Completed }),
            { projectId: 'project-1' }
          )
        );

        runEventIngressRegistry.ingest(
          'project-1',
          'follow-up-run',
          canonicalEvent('follow-up-run', 'run.failed'),
          'live'
        );

        expect(store.getState().tasks['follow-up-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
          isPending: false,
        });
        expect(runDomainEventHub.listenerCount()).toBe(0);
        expect(signal.aborted).toBe(true);
      });

      it('closes an idle reusable transport without treating it as an active Run', async () => {
        const { streamContaining } = await startObservedLiveTask({
          initialRunId: 'idle-run',
        });
        const legacyStream = streamContaining('/chat');
        const signal = legacyStream.signal as AbortSignal;

        await legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.END,
            data: { content: 'Done' },
          }),
        });

        expect(hasActiveSSEConnection(['idle-run'])).toBe(false);
        expect(hasSSETransportForTasks(['idle-run'])).toBe(true);
        expect(getIdleSSETransportTaskId(['idle-run'])).toBe('idle-run');
        expect(hasAnyActiveLegacySSEConnection()).toBe(false);
        expect(signal.aborted).toBe(false);

        closeIdleSSEConnectionsForTasks(['idle-run']);

        expect(signal.aborted).toBe(true);
        expect(hasActiveSSEConnection(['idle-run'])).toBe(false);
        expect(hasSSETransportForTasks(['idle-run'])).toBe(false);
        expect(getIdleSSETransportTaskId(['idle-run'])).toBeNull();
      });

      it('stops holding a finished Run stream once that stream errors', async () => {
        const { store, streamContaining } = await startObservedLiveTask({
          initialRunId: 'idle-run',
        });
        const legacyStream = streamContaining('/chat');
        await legacyStream.onmessage?.({
          data: JSON.stringify({
            step: AgentStep.END,
            data: { content: 'Done' },
          }),
        });
        expect(store.getState().tasks['idle-run'].status).toBe(
          ChatTaskStatus.FINISHED
        );
        expect(getIdleSSETransportTaskId(['idle-run'])).toBe('idle-run');

        // Sleep or a network change: a finished Run never reconnects (#1212),
        // so follow-up admission must not treat this stream as still held.
        expect(() =>
          legacyStream.onerror?.(new TypeError('Failed to fetch'))
        ).toThrow();

        expect(getIdleSSETransportTaskId(['idle-run'])).toBeNull();
        expect(hasSSETransportForTasks(['idle-run'])).toBe(false);
        expect((legacyStream.signal as AbortSignal).aborted).toBe(true);
      });

      describe('successful canonical legacy tails', () => {
        const seedWorkforce = (
          store: ReturnType<typeof createChatStoreInstance>,
          runId = 'live-run'
        ) => {
          const task = {
            id: 'sub-1',
            content: 'Create game',
            status: 'running',
            fileList: [],
          };
          store.getState().setTaskRunning(runId, [{ ...task }] as any);
          store.getState().setTaskAssigning(runId, [
            {
              agent_id: 'developer-1',
              name: 'Developer',
              type: 'developer_agent',
              tasks: [{ ...task }],
              log: [],
              img: [],
              tools: [],
            },
          ] as any);
          store.getState().setStatus(runId, ChatTaskStatus.RUNNING);
          store.getState().setTaskTime(runId, Date.now() - 1000);
        };
        const send = (
          legacy: any,
          step: string,
          data: Record<string, unknown>,
          runId?: string
        ) =>
          legacy.onmessage({
            data: JSON.stringify({
              step,
              data,
              ...(runId ? { run_id: runId } : {}),
            }),
          });
        const complete = (runId = 'live-run') =>
          runEventIngressRegistry.ingest(
            'project-1',
            runId,
            canonicalEvent(runId, 'run.completed', 'Done'),
            'live'
          );

        const displayTailFrames: [string, Record<string, unknown>][] = [
          [
            AgentStep.CREATE_AGENT,
            {
              agent_id: 'developer-1',
              agent_name: 'developer_agent',
              tools: [],
            },
          ],
          [
            AgentStep.ASSIGN_TASK,
            {
              assignee_id: 'developer-1',
              task_id: 'sub-1',
              content: 'Create game',
              state: 'RUNNING',
              failure_count: 1,
            },
          ],
          [
            AgentStep.DEACTIVATE_TOOLKIT,
            {
              agent_id: 'developer-1',
              agent_name: 'developer_agent',
              process_task_id: 'sub-1',
              toolkit_name: 'Terminal Toolkit',
              method_name: 'shell_exec',
              message: 'Success: created game',
            },
          ],
          [
            AgentStep.TERMINAL,
            {
              agent_name: 'developer_agent',
              process_task_id: 'sub-1',
              output: 'Build complete',
            },
          ],
          [
            AgentStep.WRITE_FILE,
            {
              agent_name: 'developer_agent',
              process_task_id: 'sub-1',
              file_path: '/workspace/game.html',
            },
          ],
          [
            AgentStep.NOTICE,
            { process_task_id: 'sub-1', notice: 'Validated output' },
          ],
          [
            AgentStep.DEACTIVATE_AGENT,
            { agent_id: 'developer-1', process_task_id: 'sub-1', tokens: 7 },
          ],
        ];
        const sendDisplayTail = async (legacy: any, runId?: string) => {
          for (const [step, data] of displayTailFrames) {
            await send(legacy, step, data, runId);
          }
        };

        it('drains report, toolkit and END display before an idle retirement can abort A', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          complete();
          let drained = false;
          const pending = waitForIdleSSEDisplayTail(['live-run']).then(() => {
            drained = true;
          });
          await Promise.resolve({ status: 'done' });
          await Promise.resolve();
          closeIdleSSEConnectionsForTasks(['live-run']);
          expect(legacy.signal.aborted).toBe(false);
          expect(drained).toBe(false);
          expect(hasActiveSSEConnection(['live-run'])).toBe(false);
          await sendDisplayTail(legacy);
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'DONE',
            result: 'Game created',
          });
          const end = send(legacy, AgentStep.END, { content: 'Game is ready' });
          await pending;
          expect(
            store.getState().tasks['live-run'].taskAssigning[0].tasks[0]
          ).toMatchObject({
            report: 'Game created',
            toolkits: [
              expect.objectContaining({
                message: 'Success: created game',
                toolkitStatus: 'completed',
              }),
              expect.anything(),
            ],
          });
          expect(
            store
              .getState()
              .tasks['live-run'].messages.some(
                (message) =>
                  message.step === AgentStep.END &&
                  message.content === 'Game is ready'
              )
          ).toBe(true);
          closeIdleSSEConnectionsForTasks(['live-run']);
          expect(legacy.signal.aborted).toBe(true);
          await end;
        });

        it('bounds a missing END without claiming the logically completed Run is active', async () => {
          const { streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          vi.useFakeTimers();
          try {
            complete();
            let drained = false;
            const pending = waitForIdleSSEDisplayTail(['live-run']).then(() => {
              drained = true;
            });
            await vi.advanceTimersByTimeAsync(4_999);
            expect(drained).toBe(false);
            expect(hasActiveSSEConnection(['live-run'])).toBe(false);
            closeIdleSSEConnectionsForTasks(['live-run']);
            expect(legacy.signal.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            await pending;
            closeIdleSSEConnectionsForTasks(['live-run']);
            expect(legacy.signal.aborted).toBe(true);
          } finally {
            vi.useRealTimers();
          }
        });

        it('releases a captured drain on deletion and cannot close a follow-up owner', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          complete();
          const pending = waitForIdleSSEDisplayTail(['live-run']);
          await send(legacy, AgentStep.END, { content: 'A done' });
          store.getState().setNextTaskId('follow-up-run');
          await send(legacy, AgentStep.NEW_TASK_STATE, {
            task_id: 'follow-up-run',
            content: 'Start B',
          });
          await pending;
          closeIdleSSEConnectionsForTasks(['live-run', 'follow-up-run']);
          expect(legacy.signal.aborted).toBe(false);
          expect(hasActiveSSEConnection(['follow-up-run'])).toBe(true);
          complete('follow-up-run');
          const removed = waitForIdleSSEDisplayTail(['follow-up-run']);
          store.getState().removeTask('follow-up-run');
          await removed;
          expect(legacy.signal.aborted).toBe(true);
          expect(
            store.getState().tasks['live-run'].messages.at(-1)?.content
          ).toBe('A done');
        });

        it('reconstructs delayed display dependencies without prebuilt agents or subtasks', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          store.getState().setStatus('live-run', ChatTaskStatus.RUNNING);
          store.getState().setTaskTime('live-run', Date.now() - 1000);
          complete();
          const elapsed = store.getState().tasks['live-run'].elapsed;

          await sendDisplayTail(legacy);
          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'completed',
            taskTime: 0,
            elapsed,
            isPending: false,
            autoConfirmDeadline: null,
            taskRunning: [
              {
                id: 'sub-1',
                status: 'skipped',
                toolkits: [
                  {
                    toolkitStatus: 'completed',
                    message: 'Success: created game',
                  },
                ],
              },
            ],
            taskAssigning: [
              {
                agent_id: 'developer-1',
                status: 'completed',
                tasks: [
                  {
                    id: 'sub-1',
                    status: 'skipped',
                    terminal: ['Build complete'],
                    fileList: [{ path: '/workspace/game.html' }],
                    toolkits: [
                      {
                        toolkitStatus: 'completed',
                        message: 'Success: created game',
                      },
                      {
                        toolkitStatus: 'completed',
                        message: 'Validated output',
                      },
                    ],
                  },
                ],
              },
            ],
          });
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'DONE',
            result: 'Game created',
          });
          await send(legacy, AgentStep.END, { content: 'Done' });
          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            taskTime: 0,
            elapsed,
            taskRunning: [{ id: 'sub-1', status: 'completed' }],
            taskAssigning: [
              {
                tasks: [
                  { id: 'sub-1', status: 'completed', report: 'Game created' },
                ],
              },
            ],
          });
          expect(hasActiveSSEConnection(['live-run'])).toBe(false);
        });

        it('retains terminal assignment evidence and completes a previously started toolkit', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          seedWorkforce(store);
          await send(legacy, AgentStep.ACTIVATE_TOOLKIT, {
            agent_id: 'developer-1',
            agent_name: 'developer_agent',
            process_task_id: 'sub-1',
            toolkit_name: 'Terminal Toolkit',
            method_name: 'shell_exec',
            message: 'Executing',
          });
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'DONE',
            result: 'Existing result',
          });
          complete();
          await send(legacy, ...displayTailFrames[1]);
          await send(legacy, ...displayTailFrames[2]);
          const task = store.getState().tasks['live-run'];
          expect(task.taskAssigning[0].tasks[0]).toMatchObject({
            status: 'completed',
            report: 'Existing result',
            toolkits: [
              {
                toolkitStatus: 'completed',
                message: expect.stringContaining('Success: created game'),
              },
            ],
          });
          expect(task.taskAssigning[0].tasks[0].toolkits).toHaveLength(1);
          expect(task.taskRunning[0]).toMatchObject({
            status: 'completed',
            toolkits: [
              {
                toolkitStatus: 'completed',
                message: expect.stringContaining('Success: created game'),
              },
            ],
          });
          expect(task.taskAssigning[0].log).toHaveLength(2);
        });

        it('projects deactivation usage without replaying quick-reply completion effects', async () => {
          const { store, streamContaining } = await startObservedLiveTask({
            executionId: 'tail-execution',
          });
          const legacy = streamContaining('/chat');
          seedWorkforce(store);
          store.getState().addTokens('live-run', 17);
          complete();
          const receiptCount = vi.mocked(proxyUpdateTriggerExecution).mock.calls
            .length;
          const historyCount = vi.mocked(proxyFetchPut).mock.calls.length;
          await send(legacy, AgentStep.DEACTIVATE_AGENT, {
            agent_id: 'developer-1',
            agent_name: 'question_confirm_agent',
            process_task_id: 'sub-1',
            status: 'completed',
            message: 'Final response',
            tokens: 123,
          });
          expect(store.getState().tasks['live-run']).toMatchObject({
            tokens: 140,
            status: ChatTaskStatus.FINISHED,
            taskTime: 0,
            taskAssigning: [{ status: 'completed' }],
          });
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledTimes(
            receiptCount
          );
          expect(proxyFetchPut).toHaveBeenCalledTimes(historyCount);
          await send(legacy, AgentStep.END, { content: 'Done' });
          expect(store.getState().tasks['live-run'].tokens).toBe(140);
        });

        it('projects a single-agent toolkit receipt once when display collections share a todo', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          await send(legacy, AgentStep.TODO_STATE, {
            agent_id: 'single-1',
            todos: [
              { id: 'sub-1', content: 'Create game', status: 'in_progress' },
            ],
          });
          complete();
          await send(legacy, AgentStep.TODO_STATE, {
            agent_id: 'single-1',
            todos: [
              { id: 'sub-1', content: 'Create game', status: 'completed' },
            ],
          });
          await send(legacy, AgentStep.DEACTIVATE_TOOLKIT, {
            agent_id: 'single-1',
            agent_name: 'single_agent',
            process_task_id: 'sub-1',
            toolkit_name: 'Terminal Toolkit',
            method_name: 'shell_exec',
            message: 'Game created',
          });
          const task = store.getState().tasks['live-run'];
          expect(task.taskRunning[0].toolkits).toHaveLength(1);
          expect(task.taskAssigning[0].tasks[0].toolkits).toHaveLength(1);
          expect(task.taskAssigning[0]).toMatchObject({
            status: 'completed',
            tasks: [
              {
                status: 'completed',
                toolkits: [
                  { toolkitStatus: 'completed', message: 'Game created' },
                ],
              },
            ],
          });
          expect(task.status).toBe(ChatTaskStatus.FINISHED);
          expect(task.taskTime).toBe(0);
        });

        it('does not navigate a browser preview from a delayed toolkit result', async () => {
          const { usePageTabStore } = await import('@/store/pageTabStore');
          const openPreview = vi
            .spyOn(usePageTabStore.getState(), 'openBrowserPreview')
            .mockImplementation(() => {});
          try {
            const { store, streamContaining } = await startObservedLiveTask();
            const legacy = streamContaining('/chat');
            seedWorkforce(store);
            await send(legacy, AgentStep.ACTIVATE_TOOLKIT, {
              agent_id: 'developer-1',
              process_task_id: 'sub-1',
              toolkit_name: 'Browser Toolkit',
              method_name: 'visit page',
              message: 'http://localhost:3000/',
              tool_call_id: 'preview-1',
            });
            complete();
            await send(legacy, AgentStep.DEACTIVATE_TOOLKIT, {
              agent_id: 'developer-1',
              process_task_id: 'sub-1',
              toolkit_name: 'Browser Toolkit',
              method_name: 'visit page',
              message: 'Navigation completed.',
              tool_call_id: 'preview-1',
            });
            expect(openPreview).not.toHaveBeenCalled();
            expect(
              store.getState().tasks['live-run'].taskAssigning[0].tasks[0]
                .toolkits?.[0].message
            ).toContain('Navigation completed.');
          } finally {
            openPreview.mockRestore();
          }
        });

        it.each(['END', 'closed transport', 'failed Run', 'old Run'] as const)(
          'rejects display dependency frames beyond the %s ownership boundary',
          async (boundary) => {
            const { store, streamContaining } = await startObservedLiveTask();
            const legacy = streamContaining('/chat');
            let runId = 'live-run';
            if (boundary === 'old Run') {
              await switchLegacyStreamToFollowUp({ store, streamContaining });
              runId = 'follow-up-run';
            }
            if (boundary === 'failed Run') {
              runEventIngressRegistry.ingest(
                'project-1',
                runId,
                canonicalEvent(runId, 'run.failed'),
                'live'
              );
            } else {
              complete(runId);
            }
            if (boundary === 'END')
              await send(legacy, AgentStep.END, { content: 'Done' });
            if (boundary === 'closed transport')
              closeSSEConnectionsForTasks([runId]);
            const snapshot = JSON.stringify(store.getState().tasks[runId]);
            await sendDisplayTail(
              legacy,
              boundary === 'old Run' ? 'live-run' : undefined
            );
            expect(JSON.stringify(store.getState().tasks[runId])).toBe(
              snapshot
            );
          }
        );

        it('retains the final task result and usage before END without restarting the clock', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          seedWorkforce(store);
          complete();
          const elapsed = store.getState().tasks['live-run'].elapsed;

          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'DONE',
            result: 'Game created',
          });
          await send(legacy, AgentStep.REQUEST_USAGE, {
            agent_id: 'developer-1',
            tokens: 125,
            step_total_tokens: 125,
          });
          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'completed',
            taskTime: 0,
            elapsed,
            tokens: 125,
            taskRunning: [{ id: 'sub-1', status: 'completed' }],
            taskAssigning: [
              {
                tasks: [
                  { id: 'sub-1', status: 'completed', report: 'Game created' },
                ],
              },
            ],
          });
          await send(legacy, AgentStep.END, { content: 'Done', tokens: 125 });
          expect(
            store.getState().tasks['live-run'].taskAssigning[0].tasks[0].report
          ).toBe('Game created');
          expect(store.getState().tasks['live-run'].tokens).toBe(125);
          expect(legacy.signal.aborted).toBe(false);
        });

        it('finishes the todo display but ignores execution and auto-confirm frames after completion', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          await send(legacy, AgentStep.TODO_STATE, {
            agent_id: 'single-1',
            todos: [
              { id: 'todo-1', content: 'Make game', status: 'in_progress' },
              { id: 'todo-2', content: 'Optional work', status: 'in_progress' },
              { id: 'todo-3', content: 'Existing result', status: 'completed' },
            ],
          });
          complete();
          const elapsed = store.getState().tasks['live-run'].elapsed;
          await send(legacy, AgentStep.TODO_STATE, {
            agent_id: 'single-1',
            todos: [
              { id: 'todo-1', content: 'Make game', status: 'completed' },
              { id: 'todo-2', content: 'Optional work', status: 'in_progress' },
              { id: 'todo-3', content: 'Existing result', status: 'pending' },
              { id: 'late-todo', content: 'Late work', status: 'in_progress' },
            ],
          });
          await send(legacy, AgentStep.TO_SUB_TASKS, {
            sub_tasks: [{ id: 'unexpected-plan', content: 'Restart' }],
          });
          await send(legacy, AgentStep.ACTIVATE_AGENT, {
            agent_id: 'single-1',
            process_task_id: 'todo-1',
            state: 'RUNNING',
          });
          await send(legacy, AgentStep.ACTIVATE_TOOLKIT, {
            agent_id: 'single-1',
            process_task_id: 'todo-1',
            toolkit_name: 'Terminal Toolkit',
            method_name: 'shell_exec',
            message: 'Do not restart',
          });
          await send(legacy, AgentStep.DECOMPOSE_TEXT, {
            content: 'Do not restart planning',
          });
          await send(legacy, AgentStep.ASK, {
            agent: 'single-1',
            content: 'Do not resume user input',
          });
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'todo-1',
            state: 'RUNNING',
          });
          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'completed',
            taskTime: 0,
            elapsed,
            autoConfirmDeadline: null,
            isPending: false,
            activeAsk: '',
            streamingDecomposeText: '',
            taskInfo: [
              { id: 'todo-1', status: 'completed' },
              { id: 'todo-2', status: 'skipped' },
              { id: 'todo-3', status: 'completed' },
              { id: 'late-todo', status: 'skipped' },
            ],
            taskRunning: [
              { id: 'todo-1', status: 'completed' },
              { id: 'todo-2', status: 'skipped' },
              { id: 'todo-3', status: 'completed' },
              { id: 'late-todo', status: 'skipped' },
            ],
          });
          expect(
            store
              .getState()
              .tasks['live-run'].messages.some(
                (message) => message.step === AgentStep.TO_SUB_TASKS
              )
          ).toBe(false);
          expect(
            store.getState().tasks['live-run'].taskAssigning[0].log
          ).toHaveLength(0);
        });

        it('closes the display-only tail at legacy END', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          seedWorkforce(store);
          complete();
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'DONE',
            result: 'Final result',
          });
          await send(legacy, AgentStep.END, { content: 'Done', tokens: 100 });
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'FAILED',
            result: 'Late obsolete failure',
          });
          await send(legacy, AgentStep.REQUEST_USAGE, {
            agent_id: 'developer-1',
            tokens: 999,
          });
          await send(legacy, AgentStep.TODO_STATE, {
            todos: [{ id: 'obsolete', content: 'Late', status: 'in_progress' }],
          });
          expect(store.getState().tasks['live-run']).toMatchObject({
            tokens: 100,
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'completed',
            taskRunning: [{ id: 'sub-1', status: 'completed' }],
            taskAssigning: [{ tasks: [{ report: 'Final result' }] }],
          });
        });

        it('accepts the current follow-up tail without applying explicitly old Run frames', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          await switchLegacyStreamToFollowUp({ store, streamContaining });
          seedWorkforce(store, 'follow-up-run');
          complete('follow-up-run');
          await send(
            legacy,
            AgentStep.REQUEST_USAGE,
            { agent_id: 'developer-1', tokens: 999 },
            'live-run'
          );
          await send(
            legacy,
            AgentStep.TODO_STATE,
            {
              todos: [
                { id: 'obsolete', content: 'Late', status: 'in_progress' },
              ],
            },
            'live-run'
          );
          await send(
            legacy,
            AgentStep.TASK_STATE,
            { task_id: 'sub-1', state: 'DONE', result: 'Improved game' },
            'follow-up-run'
          );
          await send(
            legacy,
            AgentStep.REQUEST_USAGE,
            { agent_id: 'developer-1', tokens: 75 },
            'follow-up-run'
          );
          expect(store.getState().tasks['live-run'].tokens).toBe(0);
          expect(store.getState().tasks['follow-up-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'completed',
            tokens: 75,
            taskRunning: [{ id: 'sub-1', status: 'completed' }],
            taskAssigning: [{ tasks: [{ report: 'Improved game' }] }],
          });
        });

        it.each(['failed', 'cancelled', 'interrupted'] as const)(
          'does not accept a success tail for a %s Run',
          async (status) => {
            const { store, streamContaining } = await startObservedLiveTask();
            const legacy = streamContaining('/chat');
            seedWorkforce(store);
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              canonicalEvent('live-run', `run.${status}`),
              'live'
            );
            const snapshot = store.getState().tasks['live-run'];
            await send(legacy, AgentStep.TASK_STATE, {
              task_id: 'sub-1',
              state: 'DONE',
              result: 'Wrong success',
            });
            await send(legacy, AgentStep.REQUEST_USAGE, { tokens: 999 });
            await send(legacy, AgentStep.TODO_STATE, {
              todos: [
                {
                  id: 'unexpected',
                  content: 'Unexpected',
                  status: 'completed',
                },
              ],
            });
            expect(store.getState().tasks['live-run']).toEqual(snapshot);
          }
        );

        it('ignores a tail delivered by a transport closed before the final frames', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          const legacy = streamContaining('/chat');
          seedWorkforce(store);
          complete();
          closeSSEConnectionsForTasks(['live-run']);
          await send(legacy, AgentStep.TASK_STATE, {
            task_id: 'sub-1',
            state: 'DONE',
            result: 'Late closed result',
          });
          await send(legacy, AgentStep.REQUEST_USAGE, { tokens: 999 });
          expect(store.getState().tasks['live-run'].tokens).toBe(0);
          expect(
            store.getState().tasks['live-run'].taskAssigning[0].tasks[0].report
          ).toBeUndefined();
        });
      });

      it('marks a canonical-only completed Run idle while preserving its warm transport', async () => {
        const { store, streamContaining } = await startObservedLiveTask({
          initialRunId: 'canonical-completed-run',
        });
        const signal = streamContaining('/chat').signal as AbortSignal;

        runEventIngressRegistry.ingest(
          'project-1',
          'canonical-completed-run',
          canonicalEvent('canonical-completed-run', 'run.completed', 'Done'),
          'live'
        );

        expect(store.getState().tasks['canonical-completed-run']).toMatchObject(
          {
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'completed',
            isPending: false,
          }
        );
        expect(hasActiveSSEConnection(['canonical-completed-run'])).toBe(false);
        expect(hasSSETransportForTasks(['canonical-completed-run'])).toBe(true);
        expect(getIdleSSETransportTaskId(['canonical-completed-run'])).toBe(
          'canonical-completed-run'
        );
        expect(hasAnyActiveLegacySSEConnection()).toBe(false);
        expect(signal.aborted).toBe(false);
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it.each(['stop', 'remove', 'close'] as const)(
        '%s on the follow-up Run aborts its shared legacy connection',
        async (action) => {
          const initialRunId = `${action}-initial-run`;
          const followUpRunId = `${action}-follow-up-run`;
          const { store, streamContaining } = await startObservedLiveTask({
            initialRunId,
          });
          const signal = await switchLegacyStreamToFollowUp({
            store,
            streamContaining,
            initialRunId,
            followUpRunId,
          });

          if (action === 'stop') {
            store.getState().stopTask(followUpRunId);
          } else if (action === 'remove') {
            store.getState().removeTask(followUpRunId);
          } else {
            closeSSEConnectionsForTasks([followUpRunId]);
          }

          expect(signal.aborted).toBe(true);
          expect(hasActiveSSEConnection([initialRunId])).toBe(false);
          expect(hasActiveSSEConnection([followUpRunId])).toBe(false);
          expect(hasAnyActiveLegacySSEConnection()).toBe(false);
          expect(runDomainEventHub.listenerCount()).toBe(0);
        }
      );

      it('settles from an existing terminal projection after subscribing', async () => {
        const { store, streamContaining } = await startObservedLiveTask({
          projectedStatus: 'failed',
        });

        expect(store.getState().tasks['live-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
          isPending: false,
        });
        expect(runDomainEventHub.listenerCount()).toBe(0);
        expect(streamContaining('/runs/live-run/stream')).toBeUndefined();
      });

      it('keeps the canonical observer after a fatal legacy error until terminal settlement', async () => {
        const first = await startObservedLiveTask({
          initialRunId: 'fatal-run',
        });
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );
        expect(() =>
          first.streamContaining('/chat').onerror?.(new Error('fatal'))
        ).toThrow('fatal');
        expect(hasSSETransportForTasks(['fatal-run'])).toBe(false);
        expect(runDomainEventHub.listenerCount()).toBe(1);

        runEventIngressRegistry.ingest(
          'project-1',
          'fatal-run',
          canonicalEvent('fatal-run', 'run.failed'),
          'live'
        );
        expect(first.store.getState().tasks['fatal-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
        });
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it('keeps the canonical observer after legacy close until terminal settlement', async () => {
        const second = await startObservedLiveTask({
          initialRunId: 'closed-run',
        });
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );
        second.streamContaining('/chat').onclose?.();
        expect(hasSSETransportForTasks(['closed-run'])).toBe(false);
        expect(runDomainEventHub.listenerCount()).toBe(1);

        runEventIngressRegistry.ingest(
          'project-1',
          'closed-run',
          canonicalEvent('closed-run', 'runtime.interrupted'),
          'live'
        );
        expect(second.store.getState().tasks['closed-run']).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'interrupted',
        });
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it('releases listeners through explicit task close and clearTasks', async () => {
        const first = await startObservedLiveTask({
          initialRunId: 'explicit-close-run',
        });
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );
        closeSSEConnectionsForTasks(['explicit-close-run']);
        expect(runDomainEventHub.listenerCount()).toBe(0);

        const second = await startObservedLiveTask({
          initialRunId: 'clear-run',
        });
        await vi.waitFor(() =>
          expect(runDomainEventHub.listenerCount()).toBe(1)
        );
        second.store.getState().clearTasks();
        expect(runDomainEventHub.listenerCount()).toBe(0);
        expect(
          first.store.getState().tasks['explicit-close-run']
        ).toBeDefined();
      });

      it('does not duplicate an error when legacy and canonical failures interleave', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        const message = 'Background preview did not stop.';

        await streamContaining('/chat').onmessage?.({
          data: JSON.stringify({
            step: AgentStep.ERROR,
            data: { message },
          }),
        });
        runEventIngressRegistry.ingest(
          'project-1',
          'live-run',
          canonicalEvent('live-run', 'run.failed', message),
          'live'
        );

        expect(
          store
            .getState()
            .tasks['live-run'].messages.filter((item) =>
              item.content.includes(message)
            )
        ).toHaveLength(1);
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      it('does not duplicate an error when canonical failure arrives before legacy ERROR', async () => {
        const { store, streamContaining } = await startObservedLiveTask();
        const message = 'Background preview did not stop.';

        runEventIngressRegistry.ingest(
          'project-1',
          'live-run',
          canonicalEvent('live-run', 'run.failed', message),
          'live'
        );
        await streamContaining('/chat').onmessage?.({
          data: JSON.stringify({
            step: AgentStep.ERROR,
            data: { message },
          }),
        });

        const errors = store
          .getState()
          .tasks['live-run'].messages.filter(
            (item) => item.step === AgentStep.ERROR
          );
        expect(errors).toHaveLength(1);
        expect(errors[0].content).toContain(message);
        expect(fetchDelete).not.toHaveBeenCalled();
        expect(runDomainEventHub.listenerCount()).toBe(0);
      });

      describe('canonical failure error context', () => {
        let originalAuthState: ReturnType<typeof getAuthStore>;
        let originalAuthImplementation = vi
          .mocked(getAuthStore)
          .getMockImplementation();
        let errorToast: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
          originalAuthImplementation = vi
            .mocked(getAuthStore)
            .getMockImplementation();
          originalAuthState = getAuthStore();
          vi.mocked(getAuthStore).mockReturnValue({
            ...originalAuthState,
            user_id: 'account-a',
          });
          setUsageAccount('account-a');
          useUsageNoticeStore.setState({ modelType: 'cloud' });
          errorToast = vi.spyOn(toast, 'error').mockReturnValue('usage-toast');
        });

        afterEach(() => {
          if (originalAuthImplementation)
            vi.mocked(getAuthStore).mockImplementation(
              originalAuthImplementation
            );
          setUsageAccount(null);
          errorToast.mockRestore();
        });

        const quotaMessage = 'Error code: 429 insufficient_quota';
        const errorCards = (
          store: ReturnType<typeof createChatStoreInstance>,
          runId = 'live-run'
        ) =>
          store
            .getState()
            .tasks[runId].messages.filter(
              (message) => message.step === AgentStep.ERROR
            );

        it('classifies canonical cloud quota once with its request model and execution', async () => {
          const { store, streamContaining } = await startObservedLiveTask({
            executionId: 'quota-execution',
          });
          runEventIngressRegistry.ingest(
            'project-1',
            'live-run',
            canonicalEvent('live-run', 'run.failed', quotaMessage),
            'live'
          );
          await streamContaining('/chat').onmessage?.({
            data: JSON.stringify({
              step: AgentStep.ERROR,
              data: { message: quotaMessage },
            }),
          });

          expect(errorCards(store)).toHaveLength(1);
          expect(errorCards(store)[0].errorReason).toBe('service');
          expect(useUsageNoticeStore.getState().incidents).toEqual([
            {
              reason: 'service',
              modelId: 'gpt-5.4',
              executionIds: ['quota-execution'],
            },
          ]);
          expect(errorToast).toHaveBeenCalledTimes(1);
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledTimes(1);
          expect(fetchDelete).not.toHaveBeenCalled();
        });

        it('enriches a projected failure without resettling it or duplicating the receipt', async () => {
          const { store, streamContaining } = await startObservedLiveTask({
            executionId: 'projected-failure-execution',
          });
          runProjectionStore.upsertRunSummaries('project-1', [
            {
              run_id: 'live-run',
              project_id: 'project-1',
              status: 'failed',
              version: 1,
              latest_attempt: { attempt_number: 1, status: 'failed' },
              updated_at: Date.now(),
            },
          ]);
          await vi.waitFor(() =>
            expect(store.getState().tasks['live-run'].status).toBe(
              ChatTaskStatus.FINISHED
            )
          );
          expect(errorCards(store)[0].errorReason).toBe('task');
          expect(useUsageNoticeStore.getState().incidents).toEqual([]);
          const { elapsed, taskTime } = store.getState().tasks['live-run'];
          const originalErrorId = errorCards(store)[0].id;

          for (let index = 0; index < 2; index++) {
            await streamContaining('/chat').onmessage?.({
              data: JSON.stringify({
                step: AgentStep.ERROR,
                data: { message: quotaMessage },
              }),
            });
          }

          expect(errorCards(store)).toHaveLength(1);
          expect(errorCards(store)[0]).toMatchObject({
            id: originalErrorId,
            errorReason: 'service',
          });
          expect(errorCards(store)[0].content).toContain(quotaMessage);
          expect(store.getState().tasks['live-run']).toMatchObject({
            status: ChatTaskStatus.FINISHED,
            durableRunStatus: 'failed',
            elapsed,
            taskTime,
          });
          expect(errorToast).toHaveBeenCalledTimes(1);
          expect(proxyUpdateTriggerExecution).toHaveBeenCalledTimes(1);
          expect(fetchDelete).not.toHaveBeenCalled();
        });

        it('keeps specific canonical failure details when a generic legacy error arrives', async () => {
          const { store, streamContaining } = await startObservedLiveTask();
          runEventIngressRegistry.ingest(
            'project-1',
            'live-run',
            canonicalEvent('live-run', 'run.failed', quotaMessage),
            'live'
          );
          const originalError = errorCards(store)[0];
          await streamContaining('/chat').onmessage?.({
            data: JSON.stringify({
              step: AgentStep.ERROR,
              data: { message: 'Task failed' },
            }),
          });
          expect(errorCards(store)).toEqual([originalError]);
          expect(errorToast).toHaveBeenCalledTimes(1);
        });

        it('associates a follow-up failure with the current execution', async () => {
          const { store, streamContaining } = await startObservedLiveTask({
            executionId: 'initial-execution',
          });
          await switchLegacyStreamToFollowUp({ store, streamContaining });
          store
            .getState()
            .setExecutionId('follow-up-run', 'follow-up-execution');
          runEventIngressRegistry.ingest(
            'project-1',
            'follow-up-run',
            canonicalEvent('follow-up-run', 'run.failed', quotaMessage),
            'live'
          );
          expect(errorCards(store, 'follow-up-run')[0].errorReason).toBe(
            'service'
          );
          expect(
            useUsageNoticeStore.getState().incidents[0].executionIds
          ).toEqual(['follow-up-execution']);
          expect(errorToast).toHaveBeenCalledTimes(1);
        });

        it.each(['canonical', 'legacy enrichment'])(
          'does not attach an old request incident to a new account during %s',
          async (source) => {
            const { store, streamContaining } = await startObservedLiveTask();
            setUsageAccount('account-b');
            runEventIngressRegistry.ingest(
              'project-1',
              'live-run',
              canonicalEvent(
                'live-run',
                'run.failed',
                source === 'canonical' ? quotaMessage : ''
              ),
              'live'
            );
            if (source === 'legacy enrichment') {
              await streamContaining('/chat').onmessage?.({
                data: JSON.stringify({
                  step: AgentStep.ERROR,
                  data: { message: quotaMessage },
                }),
              });
            }
            expect(errorCards(store)[0].errorReason).toBe('service');
            expect(useUsageNoticeStore.getState().account).toBe('account-b');
            expect(useUsageNoticeStore.getState().incidents).toEqual([]);
            expect(errorToast).not.toHaveBeenCalled();
          }
        );
      });
    });
  });

  describe.each([false, true])('Task startup: %s', (awaitAdmission) => {
    it('renders the pending user turn before backend readiness resolves', async () => {
      let resolveBackendReady!: (ready: boolean) => void;
      vi.mocked(waitForBackendReady).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveBackendReady = resolve;
        })
      );

      const { result } = renderHook(() => useChatStore());
      const getProjectStoreState = vi.mocked(useProjectStore.getState);
      const previousProjectStoreImplementation =
        getProjectStoreState.getMockImplementation();
      const appendInitChatStore = vi.fn(() => {
        const optimisticTaskId = result.current
          .getState()
          .create('optimistic-task');
        result.current.getState().setActiveTaskId(optimisticTaskId);
        return {
          taskId: optimisticTaskId,
          chatStore: result.current,
        };
      });
      getProjectStoreState.mockReturnValue({
        activeProjectId: 'project-1',
        appendInitChatStore,
        getProjectById: () => ({
          id: 'project-1',
          mode: 'single',
          spaceId: 'space-1',
        }),
        getHistoryId: () => null,
      } as any);

      let startPromise!: Promise<void>;
      act(() => {
        const initialTaskId = result.current.getState().create('initial-task');
        startPromise = result.current
          .getState()
          .startTask(
            initialTaskId,
            undefined,
            undefined,
            undefined,
            'Resume this project',
            [],
            undefined,
            'project-1',
            'single' as any,
            { awaitAdmission }
          );
      });

      await act(async () => {
        await Promise.resolve();
      });
      expect(appendInitChatStore).toHaveBeenCalledTimes(1);
      expect(result.current.getState().tasks['optimistic-task']).toMatchObject({
        isPending: true,
        status: ChatTaskStatus.PENDING,
        messages: [
          expect.objectContaining({
            role: 'user',
            content: 'Resume this project',
          }),
        ],
      });

      resolveBackendReady(false);
      await act(async () => {
        if (awaitAdmission) {
          await expect(startPromise).rejects.toThrow(/backend|Backend/);
        } else {
          await startPromise;
        }
      });

      expect(result.current.getState().tasks['optimistic-task']).toMatchObject({
        isPending: false,
        status: ChatTaskStatus.FINISHED,
      });
      if (previousProjectStoreImplementation) {
        getProjectStoreState.mockImplementation(
          previousProjectStoreImplementation
        );
      }
    });

    it('clears optimistic pending state after a typed admission rejection', async () => {
      vi.mocked(proxyFetchGet).mockResolvedValue({
        value: 'test-cloud-key',
        api_url: 'https://models.example.test',
        items: [],
        warning_code: null,
      });
      vi.mocked(fetchEventSource).mockImplementation(async (_url, options) => {
        const response = new Response(
          JSON.stringify({
            code: 1,
            text: 'The saved Project frontier has no unfinished next action.',
            error_code: 'continuation_clarification_required',
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
        try {
          await options.onopen?.(response);
        } catch (error) {
          options.onerror?.(error);
        }
      });

      const { result } = renderHook(() => useChatStore());
      const getProjectStoreState = vi.mocked(useProjectStore.getState);
      const previousProjectStoreImplementation =
        getProjectStoreState.getMockImplementation();
      const appendInitChatStore = vi.fn(() => {
        const optimisticTaskId = result.current
          .getState()
          .create('rejected-task');
        result.current.getState().setActiveTaskId(optimisticTaskId);
        return {
          taskId: optimisticTaskId,
          chatStore: result.current,
        };
      });
      getProjectStoreState.mockReturnValue({
        activeProjectId: 'project-1',
        appendInitChatStore,
        getProjectById: () => ({
          id: 'project-1',
          mode: 'single',
          spaceId: 'space-1',
        }),
        getHistoryId: () => null,
        getAllChatStores: () => [],
        getProjectModel: () => null,
        setProjectModel: vi.fn(),
        setProjectSpace: vi.fn(),
        setHistoryId: vi.fn(),
        getProjectThinkingEffortOverride: () => undefined,
      } as any);

      await act(async () => {
        const initialTaskId = result.current.getState().create('initial-task');
        const startPromise = result.current
          .getState()
          .startTask(
            initialTaskId,
            undefined,
            undefined,
            undefined,
            'continue',
            [],
            undefined,
            'project-1',
            'single' as any,
            { awaitAdmission }
          );
        if (awaitAdmission) {
          await expect(startPromise).rejects.toMatchObject({
            code: 'continuation_clarification_required',
          });
        } else {
          await startPromise;
        }
        await Promise.resolve();
      });

      expect(result.current.getState().tasks['rejected-task']).toMatchObject({
        isPending: false,
        status: ChatTaskStatus.FINISHED,
        messages: expect.arrayContaining([
          expect.objectContaining({
            role: 'agent',
            content:
              'Input required: The saved Project frontier has no unfinished next action.',
          }),
        ]),
      });
      if (previousProjectStoreImplementation) {
        getProjectStoreState.mockImplementation(
          previousProjectStoreImplementation
        );
      }
    });
  });

  describe('Cross-store task safety', () => {
    it('does not create phantom tasks through task-scoped setters', () => {
      const { result } = renderHook(() => useChatStore());

      act(() => {
        result.current.getState().setSelectedFile('missing-task', {
          name: 'missing.md',
          path: '/missing.md',
          type: 'md',
        });
        result.current
          .getState()
          .setActiveWorkspace('missing-task', 'workflow');
        result.current.getState().setActiveAgent('missing-task', 'agent-1');
      });

      expect(result.current.getState().tasks['missing-task']).toBeUndefined();
    });
  });

  describe('Plan confirmation', () => {
    it('rolls back confirmed plan UI when backend start request fails', async () => {
      vi.mocked(fetchPut).mockRejectedValueOnce(new Error('network down'));
      const { result } = renderHook(() => useChatStore());

      let taskId: string;
      await act(async () => {
        taskId = result.current.getState().create();
        result.current.getState().setActiveTaskId(taskId);
        result.current.getState().setTaskInfo(taskId, [
          {
            id: 'task.1',
            content: 'Do the work',
            status: 'empty',
          } as any,
        ]);
        result.current.getState().addMessages(taskId, {
          id: generateUniqueId(),
          role: 'agent',
          content: '',
          step: 'to_sub_tasks',
          isConfirm: false,
        });
      });

      await act(async () => {
        await result.current.getState().handleConfirmTask('project-1', taskId!);
      });

      const task = result.current.getState().tasks[taskId!];
      const planMessage = task.messages.find(
        (message) => message.step === 'to_sub_tasks'
      );
      expect(planMessage?.isConfirm).toBe(false);
      expect(task.status).toBe(ChatTaskStatus.PENDING);
      expect(task.taskTime).toBe(0);
      expect(fetchPost).not.toHaveBeenCalledWith('/task/project-1/start', {});
    });
  });

  /**
   * Issue #1212: Duplicate task execution after network reconnection / system wake-up.
   * When the task is already FINISHED, SSE onerror must not retry (throw to stop retry).
   */
  describe('SSE onerror - no retry when task already finished (issue #1212)', () => {
    it('should stop retry when task is already FINISHED (avoids duplicate execution)', async () => {
      const mockFetchEventSource = vi.mocked(fetchEventSource);
      vi.mocked(proxyFetchGet).mockResolvedValueOnce([]);
      mockFetchEventSource.mockImplementation((_url, opts) => {
        // Simulate connection error; when onerror runs, store checks task status
        // and throws to stop retry (issue #1212 fix)
        try {
          opts.onerror?.(new Error('Failed to fetch'));
        } catch {
          // Expected: onerror throws to stop fetch-event-source from retrying
        }
        return Promise.resolve();
      });

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const { result } = renderHook(() => useChatStore());

      let taskId: string;
      await act(async () => {
        taskId = result.current.getState().create();
        result.current.getState().setActiveTaskId(taskId!);
        result.current.getState().setStatus(taskId!, ChatTaskStatus.FINISHED);
        result.current.getState().addMessages(taskId!, {
          id: generateUniqueId(),
          role: 'user',
          content: 'Test message',
        });
        result.current.getState().setHasMessages(taskId!, true);
      });

      await act(async () => {
        await result.current
          .getState()
          .startTask(taskId!, 'replay', undefined, 0);
      });

      expect(mockFetchEventSource).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('already finished, stopping retry')
      );

      logSpy.mockRestore();
    });
  });

  describe('SSE request usage events', () => {
    // clearAllMocks doesn't reset implementations; avoid leaking into later tests.
    afterEach(() => {
      vi.mocked(fetchEventSource).mockReset();
    });

    it('should accumulate tokens from request_usage event in non-stream mode', async () => {
      vi.mocked(proxyFetchGet).mockImplementation((url: string) =>
        url?.includes?.('snapshots')
          ? Promise.resolve([])
          : Promise.resolve({
              value: '',
              api_url: '',
              items: [],
              warning_code: null,
            })
      );

      const mockFetchEventSource = vi.mocked(fetchEventSource);
      mockFetchEventSource.mockImplementation(async (_url, opts) => {
        opts.onmessage?.({
          data: JSON.stringify({
            step: 'request_usage',
            data: { tokens: 11 },
          }),
        } as any);
        opts.onmessage?.({
          data: JSON.stringify({
            step: 'deactivate_agent',
            data: { tokens: 0 },
          }),
        } as any);
        return Promise.resolve();
      });

      const { result } = renderHook(() => useChatStore());
      let taskId!: string;
      await act(async () => {
        taskId = result.current.getState().create();
        result.current.getState().setActiveTaskId(taskId);
        result.current.getState().setHasMessages(taskId, true);
        result.current.getState().addMessages(taskId, {
          id: generateUniqueId(),
          role: 'user',
          content: 'Test message',
        });
      });

      await act(async () => {
        await result.current
          .getState()
          .startTask(taskId, 'replay', undefined, 0.2);
      });

      expect(result.current.getState().tasks[taskId].tokens).toBe(11);
    });
  });

  describe('Replay', () => {
    const replayProjectState = () => ({
      activeProjectId: 'proj-replay',
      getHistoryId: () => null,
      getProjectById: () => ({
        id: 'proj-replay',
        mode: 'single',
      }),
    });

    beforeEach(() => {
      vi.mocked(useProjectStore.getState).mockImplementation(
        replayProjectState as any
      );
      vi.mocked(proxyFetchGet).mockImplementation((url: string) =>
        url?.includes?.('snapshots')
          ? Promise.resolve([])
          : Promise.resolve({
              value: '',
              api_url: '',
              items: [],
              warning_code: null,
            })
      );
    });

    it('keeps completed legacy history terminal in the event timeline', async () => {
      vi.stubEnv('VITE_CHATBOX_EVENT_BUS', 'true');
      releaseProjectEventStore('proj-replay');
      const eventStore = getProjectEventStore('proj-replay', {
        scheduleFlush: () => () => {},
      });
      const startedAt = Date.parse('2026-08-18T00:00:00Z') / 1000;
      const taskId = 'legacy-completed-history';
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        for (const [index, event] of [
          {
            step: 'confirmed',
            data: { task_id: taskId, question: 'Build a report' },
            timestamp: startedAt,
          },
          {
            step: 'todo_state',
            data: { agent_id: 'single-agent', todos: [] },
            timestamp: startedAt + 1,
          },
          {
            step: 'end',
            data: { result: 'Report complete' },
            timestamp: startedAt + 600,
          },
        ].entries()) {
          await opts.onmessage?.({
            data: JSON.stringify({ id: index + 1, task_id: taskId, ...event }),
          } as any);
        }
        opts.onclose?.();
      });

      try {
        const { result } = renderHook(() => useChatStore());
        await act(async () => {
          await result.current.getState().replay(taskId, 'Build a report', 0);
        });
        const task = result.current.getState().tasks[taskId];
        expect(task.status).toBe(ChatTaskStatus.FINISHED);
        expect(task.elapsed).toBe(600_000);

        eventStore.flushAll();
        const snapshot = eventStore.getSnapshot();
        const runs = reconcileTimelineRuns(
          composeTimelineRuns(selectRenderableChatNodes(snapshot.chat)),
          snapshot.view.runs
        );
        expect(runs).toHaveLength(1);
        expect(runs[0].status).toBe('completed');
        expect(runs[0].userQuery?.content).toBe('Build a report');
        expect(runs[0].finalAssistantResponse?.content).toBe('Report complete');
        expect(runs[0].timestamps.durationMs).toBe(600_000);
        expect(runs[0].timestamps.elapsedAnchor?.anchoredAt).toBeNull();
      } finally {
        vi.unstubAllEnvs();
        releaseProjectEventStore('proj-replay');
      }
    });

    it('freezes failed legacy replay at the persisted error time without an end event', async () => {
      const taskId = 'legacy-failed-history';
      const startedAt = Date.parse('2026-08-18T00:00:00Z') / 1000;
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        for (const [index, event] of [
          {
            step: 'confirmed',
            data: { task_id: taskId, question: 'Build a report' },
            timestamp: startedAt,
          },
          {
            step: 'error',
            data: {
              message:
                "tool 'shell_exec' may have produced an external side effect",
              retryable: false,
            },
            timestamp: startedAt + 600,
          },
          {
            step: 'deactivate_agent',
            data: { agent_id: 'single-agent', tokens: 0 },
            timestamp: startedAt + 610,
          },
        ].entries()) {
          await opts.onmessage?.({
            data: JSON.stringify({
              id: 26_870 + index,
              task_id: taskId,
              ...event,
            }),
          } as any);
        }
        opts.onclose?.();
      });

      try {
        const { result } = renderHook(() => useChatStore());
        await act(async () => {
          await result.current.getState().replay(taskId, 'Build a report', 0);
        });
        expect(result.current.getState().tasks[taskId]).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          durableRunStatus: 'failed',
          elapsed: 600_000,
          taskTime: 0,
        });
      } finally {
        releaseProjectEventStore('proj-replay');
      }
    });

    it.each([undefined, 'normal'] as const)(
      'settles a live error from its active clock (type=%s)',
      async (type) => {
        const taskId = 'live-failed-task';
        const now = Date.parse('2026-09-16T00:00:00Z');
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
        const { result } = renderHook(() => useChatStore());
        vi.mocked(useProjectStore.getState).mockReturnValue({
          ...replayProjectState(),
          appendInitChatStore: () => {
            result.current.getState().create(taskId);
            return { taskId, chatStore: result.current };
          },
          getAllChatStores: () => [],
          getProjectModel: () => null,
          setProjectModel: vi.fn(),
          setProjectSpace: vi.fn(),
          setHistoryId: vi.fn(),
          getProjectThinkingEffortOverride: () => undefined,
        } as any);
        vi.mocked(proxyFetchGet).mockImplementation((url: string) =>
          Promise.resolve(
            url.includes('snapshots')
              ? []
              : {
                  value: 'test-cloud-key',
                  api_url: 'https://models.example.test',
                  items: [],
                  warning_code: null,
                }
          )
        );
        vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
          await opts.onmessage?.({
            data: JSON.stringify({
              step: 'confirmed',
              data: { task_id: taskId, question: 'Build a report' },
              timestamp: 100,
            }),
          } as any);
          result.current.getState().setTaskTime(taskId, now - 5_000);
          result.current.getState().setElapsed(taskId, 2_000);
          await opts.onmessage?.({
            data: JSON.stringify({
              step: 'error',
              data: { message: 'Live execution failed', retryable: false },
              timestamp: 700,
            }),
          } as any);
          opts.onclose?.();
        });

        try {
          await act(async () => {
            await result.current
              .getState()
              .startTask(
                taskId,
                type,
                undefined,
                undefined,
                'Build a report',
                [],
                undefined,
                'proj-replay'
              );
          });
          await vi.waitFor(() => {
            expect(result.current.getState().tasks[taskId]).toMatchObject({
              status: ChatTaskStatus.FINISHED,
              durableRunStatus: 'failed',
              elapsed: 7_000,
              taskTime: 0,
            });
          });
        } finally {
          nowSpy.mockRestore();
          releaseProjectEventStore('proj-replay');
        }
      }
    );

    it('keeps one narration and file receipt after partial canonical replay falls back to cloud', async () => {
      vi.stubEnv('VITE_CHATBOX_EVENT_BUS', 'true');
      releaseProjectEventStore('proj-replay');
      const eventStore = getProjectEventStore('proj-replay', {
        scheduleFlush: () => () => {},
      });
      const startedAt = Date.parse('2026-08-18T00:00:00Z') / 1000;
      const taskId = 'partial-canonical-history';
      const narration = 'Building the cathedral.';
      const tailNarration = 'Finishing the stained glass.';
      const filePath = 'models/cathedral.glb';
      const tailFilePath = 'models/stained-glass.glb';
      const canonicalEvents = [
        {
          event_id: 'canonical-narration',
          event_type: 'activity.progress',
          legacy_step: 'decompose_text',
          // Exact display-safe producer shape from semantic_events.py.
          payload: {
            semantic_schema_version: 1,
            display_schema_version: 1,
            semantic: {
              kind: 'narration',
              subject: {
                type: 'activity_stream',
                id: `${taskId}:narration`,
              },
              lifecycle: { phase: 'progress', status: 'running' },
              completeness: { state: 'complete', missing_fields: [] },
              provenance: { source: 'legacy.decompose_text' },
              actor: { type: 'agent' },
              correlation: { run_id: taskId },
            },
            status: 'running',
            display_title: narration,
            display_fragment_exact: true,
          },
        },
        {
          event_id: 'canonical-file',
          event_type: 'file.written',
          legacy_step: 'write_file',
          payload: {
            semantic_schema_version: 1,
            display_schema_version: 1,
            semantic: {
              kind: 'file_change',
              subject: { type: 'file', id: filePath },
              lifecycle: { phase: 'completed', status: 'completed' },
              completeness: { state: 'complete', missing_fields: [] },
              provenance: { source: 'legacy.write_file' },
              correlation: { task_id: 'subtask-1' },
            },
            relative_path: filePath,
            name: 'cathedral.glb',
            process_task_id: 'subtask-1',
            operation: 'written',
            display_title: `Wrote ${filePath}`,
          },
        },
      ];
      vi.mocked(fetchEventSource).mockImplementation(async (url, opts) => {
        if (String(url).includes(`/runs/${taskId}/stream`)) {
          for (const [index, event] of canonicalEvents.entries()) {
            await opts.onmessage?.({
              id: event.event_id,
              data: JSON.stringify({
                project_id: 'proj-replay',
                run_id: taskId,
                sequence: index + 1,
                run_version: index + 1,
                created_at: startedAt + index + 1,
                ...event,
              }),
            } as any);
          }
          const failure = new Error('Synthetic partial replay failure');
          opts.onerror?.(failure);
          throw failure;
        }

        for (const [index, event] of [
          {
            step: 'confirmed',
            data: { task_id: taskId, question: 'Build a cathedral' },
            timestamp: startedAt,
          },
          {
            step: 'decompose_text',
            data: { content: narration },
            timestamp: startedAt + 1,
          },
          {
            step: 'write_file',
            data: {
              file_path: `/workspace/${filePath}`,
              relative_path: filePath,
              process_task_id: 'subtask-1',
            },
            timestamp: startedAt + 2,
          },
          {
            step: 'decompose_text',
            data: { content: tailNarration },
            timestamp: startedAt + 3,
          },
          {
            step: 'write_file',
            data: {
              file_path: `/workspace/${tailFilePath}`,
              relative_path: tailFilePath,
              process_task_id: 'subtask-2',
            },
            timestamp: startedAt + 4,
          },
          {
            step: 'end',
            data: { result: 'Cathedral complete' },
            timestamp: startedAt + 600,
          },
        ].entries()) {
          await opts.onmessage?.({
            data: JSON.stringify({
              id: 10_000 + index,
              task_id: taskId,
              ...event,
            }),
          } as any);
        }
        opts.onclose?.();
      });

      try {
        const { result } = renderHook(() => useChatStore());
        await act(async () => {
          await result.current
            .getState()
            .replay(
              taskId,
              'Build a cathedral',
              0,
              'proj-replay',
              'local_durable'
            );
        });
        expect(fetchEventSource).toHaveBeenCalledTimes(2);
        expect(vi.mocked(fetchEventSource).mock.calls[1][0]).toContain(
          `/chat/steps/playback/${taskId}`
        );
        expect(result.current.getState().tasks[taskId]).toMatchObject({
          status: ChatTaskStatus.FINISHED,
          elapsed: 600_000,
        });

        eventStore.flushAll();
        const snapshot = eventStore.getSnapshot();
        const runs = composeTimelineRuns(
          presentChatSemanticEntities(selectRenderableChatNodes(snapshot.chat))
        );
        expect(runs).toHaveLength(1);
        const run = runs[0];
        expect(run.userQuery?.content).toBe('Build a cathedral');
        expect(run.finalAssistantResponse?.content).toBe('Cathedral complete');
        expect(
          run.nodes
            .filter((node) => node.kind === 'activity')
            .map((node) => node.title)
        ).toEqual([narration, tailNarration]);
        expect(run.artifacts.map((artifact) => artifact.relativePath)).toEqual([
          filePath,
          tailFilePath,
        ]);
        expect(run.summary.artifactCount).toBe(2);
        expect(
          run.nodes.some((node) => node.eventId === 'canonical-narration')
        ).toBe(true);
        expect(
          run.nodes.some((node) => node.eventId === 'canonical-file')
        ).toBe(true);
      } finally {
        vi.unstubAllEnvs();
        releaseProjectEventStore('proj-replay');
      }
    });

    it('replay() creates task and starts SSE', async () => {
      vi.mocked(fetchEventSource).mockImplementation(() => Promise.resolve());
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.getState().replay('replay-1', 'Q', 0.2);
      });

      expect(result.current.getState().tasks['replay-1']).toBeDefined();
      expect(result.current.getState().activeTaskId).toBe('replay-1');
      expect(fetchEventSource).toHaveBeenCalled();
    });

    it('returns after a durable replay catches up while its live stream stays attached', async () => {
      let emitMessage:
        | ((message: { event?: string; id?: string; data: string }) => unknown)
        | undefined;
      let closeStream: (() => void) | undefined;
      let streamSettled = false;
      vi.mocked(fetchEventSource).mockImplementation((_url, opts) => {
        emitMessage = opts.onmessage as typeof emitMessage;
        return new Promise<void>((resolve) => {
          closeStream = () => {
            streamSettled = true;
            resolve();
          };
        });
      });
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create();

      const replayPromise = result.current
        .getState()
        .startTask(
          taskId,
          'replay',
          undefined,
          0,
          undefined,
          undefined,
          undefined,
          'proj-replay',
          undefined,
          {
            replaySource: 'local_durable',
            detachReplayAfterCatchUp: true,
          }
        );
      await vi.waitFor(() => expect(emitMessage).toBeDefined());

      await emitMessage?.({
        event: 'run_event',
        id: '1',
        data: JSON.stringify({
          event_id: 'event-1',
          event_type: 'chat.step',
          legacy_step: 'todo_state',
          payload: { agent_id: 'single-agent', todos: [] },
          project_id: 'proj-replay',
          run_id: taskId,
          sequence: 1,
          run_version: 1,
          created_at: 100,
        }),
      });
      await emitMessage?.({
        event: 'replay_caught_up',
        data: JSON.stringify({ run_id: taskId, after_sequence: 1 }),
      });

      await expect(replayPromise).resolves.toBeUndefined();
      expect(streamSettled).toBe(false);
      expect(result.current.getState().tasks[taskId].status).toBe(
        ChatTaskStatus.RUNNING
      );

      closeStream?.();
    });

    it('does not restart a replay clock during synthetic confirmation', async () => {
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create();
      result.current.getState().setTaskTime(taskId, 123_456);

      await result.current
        .getState()
        .handleConfirmTask('proj-replay', taskId, 'replay');

      expect(result.current.getState().tasks[taskId].taskTime).toBe(123_456);
    });

    it.each([
      'cold',
      'resolved',
      'optimistic',
      'competing',
      'mirror',
      'terminal',
    ])(
      'retains a submitted GUI reply exactly once during %s durable replay',
      async (mode) => {
        const reply = 'Use report.csv\nKeep the original columns.';
        const store = createChatStoreInstance();
        const taskId = store.getState().create();
        const events = [
          {
            event_type: 'legacy.ask',
            legacy_step: 'ask',
            payload: {
              agent: 'worker',
              question: 'Which file?',
              interaction_id: 'gui-question',
              interaction_type: 'question',
              run_id: taskId,
            },
          },
          {
            event_type: 'interaction.resolved',
            payload: {
              interaction_id: 'gui-question',
              interaction_type: 'question',
              decision_request_id: 'gui-submit',
              decision: { reply },
              continued_attempt: true,
            },
          },
          ...(mode === 'mirror'
            ? [
                {
                  event_type: 'legacy.human_reply',
                  legacy_step: 'human_reply',
                  payload: {
                    agent: 'worker',
                    reply,
                    interaction_id: 'gui-question',
                  },
                },
              ]
            : []),
        ];
        vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
          for (const [index, event] of events.entries()) {
            if (index === 1) {
              if (mode === 'resolved') {
                // The control completion bridge may close the ASK before
                // its canonical event reaches the conversation stream.
                store
                  .getState()
                  .markHumanInteractionResolved(taskId, 'gui-question');
                store.getState().setActiveAsk(taskId, 'next-worker');
                store.getState().setActiveAskList(taskId, [
                  {
                    id: 'queued-ask',
                    role: 'agent',
                    step: AgentStep.ASK,
                    content: 'A later question',
                    agent_name: 'later-worker',
                  },
                ]);
              }
              if (mode === 'terminal') {
                store.getState().setStatus(taskId, ChatTaskStatus.FINISHED);
              }
              if (mode === 'optimistic' || mode === 'competing') {
                store.getState().addMessages(taskId, {
                  id: 'optimistic-reply',
                  role: 'user',
                  content:
                    mode === 'competing' ? 'Unaccepted local answer' : reply,
                  interactionResponseTo: 'gui-question',
                });
              }
            }
            const frame = {
              event: 'run_event',
              id: String(index + 1),
              data: JSON.stringify({
                ...event,
                event_id: `gui-event-${index}`,
                sequence: index + 1,
                project_id: 'gui-session',
                run_id: taskId,
                created_at: 100 + index,
              }),
            };
            await opts.onmessage?.(frame as any);
            await opts.onmessage?.(frame as any);
          }
        });
        await store
          .getState()
          .startTask(
            taskId,
            'replay',
            undefined,
            0,
            undefined,
            undefined,
            undefined,
            'gui-session',
            undefined,
            { replaySource: 'local_durable' }
          );
        const task = store.getState().tasks[taskId];
        expect(
          task.messages.filter((message) => message.role === 'user')
        ).toEqual([
          expect.objectContaining({
            content: reply,
            interactionResponseTo: 'gui-question',
          }),
        ]);
        expect(task.resolvedInteractionIds).toEqual(['gui-question']);
        if (mode === 'resolved') {
          expect(task.activeAsk).toBe('next-worker');
          expect(task.askList).toHaveLength(1);
        } else if (mode === 'terminal') {
          expect(task.status).toBe(ChatTaskStatus.FINISHED);
        } else {
          expect(task.activeAsk).toBe('');
        }
      }
    );

    it.each([true, false])(
      'retains every v1.0.4 reply across store reconstruction (canonical: %s)',
      async (canonical) => {
        const events = v104GuiInputEvents([
          'report.csv',
          'report.csv',
          'other.csv',
        ]).filter(
          (event) => canonical || event.event_type === 'legacy.human_reply'
        );
        vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
          for (const event of events) {
            const frame = {
              event: 'run_event',
              id: String(event.sequence),
              data: JSON.stringify(event),
            };
            await opts.onmessage?.(frame as any);
            await opts.onmessage?.(frame as any);
          }
        });
        for (let visit = 0; visit < 2; visit++) {
          const store = createChatStoreInstance();
          store.getState().create('run-1');
          await store
            .getState()
            .startTask(
              'run-1',
              'replay',
              undefined,
              0,
              undefined,
              undefined,
              undefined,
              'project-1',
              undefined,
              { replaySource: 'local_durable' }
            );
          const retained = store.getState().tasks['run-1'].messages;
          const presented = partitionLegacyMessageEvidence(retained);
          expect(
            retained.filter((message) => message.role === 'user')
          ).toHaveLength(canonical ? 4 : 3);
          expect(presented.evidence.map((message) => message.content)).toEqual(
            canonical ? ['report.csv', 'report.csv', 'other.csv'] : []
          );
          expect(
            presented.messages
              .filter((message) => message.role === 'user')
              .map((message) => message.content)
          ).toEqual(
            canonical
              ? ['report.csv']
              : ['report.csv', 'report.csv', 'other.csv']
          );
          closeSSEConnectionsForTasks(['run-1']);
        }
      }
    );

    it('rebuilds distinct equal replies after Session switching and store recreation', async () => {
      const other = createChatStoreInstance();
      other.getState().create('other-run');
      other.getState().addMessages('other-run', {
        id: 'other-draft',
        role: 'user',
        content: 'Other Session',
      });
      const before = other.getState().tasks['other-run'];
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        for (let index = 1; index <= 2; index++) {
          await opts.onmessage?.({
            event: 'run_event',
            id: String(index),
            data: JSON.stringify({
              event_id: `decision-${index}`,
              event_type: 'interaction.resolved',
              project_id: 'gui-session',
              run_id: 'resumed-run',
              sequence: index,
              payload: {
                interaction_id: `question-${index}`,
                interaction_type: 'question',
                decision: { reply: 'Yes' },
              },
            }),
          } as any);
        }
      });
      for (let visit = 0; visit < 2; visit++) {
        // Session selection and renderer restart reconstruct from Run events;
        // neither an in-memory reply nor local composer state is required.
        const store = createChatStoreInstance();
        store.getState().create('resumed-run');
        await store
          .getState()
          .startTask(
            'resumed-run',
            'replay',
            undefined,
            0,
            undefined,
            undefined,
            undefined,
            'gui-session',
            undefined,
            { replaySource: 'local_durable' }
          );
        expect(store.getState().tasks['resumed-run'].messages).toEqual([
          expect.objectContaining({
            content: 'Yes',
            interactionResponseTo: 'question-1',
          }),
          expect.objectContaining({
            content: 'Yes',
            interactionResponseTo: 'question-2',
          }),
        ]);
        closeSSEConnectionsForTasks(['resumed-run']);
      }
      expect(other.getState().tasks['other-run']).toEqual(before);
    });

    it('does not turn approval details or form values into a GUI text reply', async () => {
      const store = createChatStoreInstance();
      store.getState().create('approval-run');
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        for (const [index, payload] of [
          { interaction_id: 'approval-1', decision: 'approved' },
          {
            interaction_id: 'form-1',
            decision: { values: { password: 'private' } },
          },
        ].entries()) {
          await opts.onmessage?.({
            event: 'run_event',
            id: String(index + 1),
            data: JSON.stringify({
              event_id: `non-text-${index}`,
              event_type:
                index === 0 ? 'approval.decided' : 'interaction.resolved',
              project_id: 'gui-session',
              run_id: 'approval-run',
              sequence: index + 1,
              payload,
            }),
          } as any);
        }
      });
      await store
        .getState()
        .startTask(
          'approval-run',
          'replay',
          undefined,
          0,
          undefined,
          undefined,
          undefined,
          'gui-session',
          undefined,
          { replaySource: 'local_durable' }
        );
      expect(store.getState().tasks['approval-run'].messages).toEqual([]);
    });

    const replayHumanInteractionEvents = async (
      events: Array<{
        event_type: string;
        legacy_step?: string;
        payload: object;
      }>
    ) => {
      const store = createChatStoreInstance();
      const taskId = store.getState().create();
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        for (const [index, event] of events.entries()) {
          await opts.onmessage?.({
            event: 'run_event',
            id: String(index + 1),
            data: JSON.stringify({
              ...event,
              event_id: `restart-event-${index}`,
              sequence: index + 1,
              project_id: 'restart-session',
              run_id: taskId,
              created_at: 100 + index,
            }),
          } as any);
        }
      });
      await store
        .getState()
        .startTask(
          taskId,
          'replay',
          undefined,
          0,
          undefined,
          undefined,
          undefined,
          'restart-session',
          undefined,
          { replaySource: 'local_durable' }
        );
      return store.getState().tasks[taskId];
    };
    const approvalAsk = (interactionId: string) => ({
      event_type: 'legacy.ask',
      legacy_step: 'ask',
      payload: {
        agent: 'worker',
        interaction_id: interactionId,
        interaction_type: 'approval',
        version: 0,
        title: 'Allow write?',
      },
    });

    it.each([
      [
        'approval.cancelled',
        {
          interaction_id: 'restart-approval',
          approval_id: 'restart-approval',
          decision: 'rejected',
          reason: 'tool_terminal_before_dispatch',
        },
      ],
      [
        'interaction.cancelled',
        {
          interaction_id: 'restart-approval',
          interaction_type: 'approval',
          reason: 'brain_restart',
        },
      ],
      [
        'approval.expired_rejected',
        { approval_id: 'restart-approval', reason: 'approval_expired' },
      ],
      [
        'interaction.expired',
        { interaction_id: 'restart-approval', interaction_type: 'approval' },
      ],
    ])(
      'clears a replayed ASK that ended with %s',
      async (eventType, payload) => {
        const task = await replayHumanInteractionEvents([
          approvalAsk('restart-approval'),
          { event_type: eventType, payload },
        ]);
        expect(task.activeAsk).toBe('');
        expect(task.askList).toEqual([]);
        expect(task.resolvedInteractionIds).toEqual(['restart-approval']);
        expect(
          task.messages.some(
            (message) =>
              message.interaction?.interaction_id === 'restart-approval'
          )
        ).toBe(false);
      }
    );

    it('makes a request asked again after Resume the active one', async () => {
      const task = await replayHumanInteractionEvents([
        approvalAsk('restart-approval'),
        {
          event_type: 'approval.cancelled',
          payload: {
            interaction_id: 'restart-approval',
            decision: 'rejected',
            reason: 'tool_terminal_before_dispatch',
          },
        },
        approvalAsk('resumed-approval'),
      ]);
      expect(task.activeAsk).toBe('worker');
      expect(task.askList).toEqual([]);
      expect(
        task.messages.findLast((message) => message.step === AgentStep.ASK)
          ?.interaction?.interaction_id
      ).toBe('resumed-approval');
    });

    it('replays a recorded human reply without leaving an active wait', async () => {
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        for (const event of [
          {
            step: 'ask',
            data: {
              agent: 'Agents.single_agent',
              question: 'What kind of script?',
            },
          },
          {
            step: 'human_reply',
            data: {
              agent: 'Agents.single_agent',
              reply: 'A simple script is enough',
            },
          },
          { step: 'end', data: 'Created the script' },
        ]) {
          opts.onmessage?.({ data: JSON.stringify(event) } as any);
        }
        return Promise.resolve();
      });
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create();
      result.current.getState().addMessages(taskId, {
        id: generateUniqueId(),
        role: 'user',
        content: 'Create a script',
      });

      await act(async () => {
        await result.current
          .getState()
          .startTask(taskId, 'replay', undefined, 0);
      });

      const task = result.current.getState().tasks[taskId];
      expect(task.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'agent',
            step: 'ask',
            content: 'What kind of script?',
          }),
          expect.objectContaining({
            role: 'user',
            content: 'A simple script is enough',
          }),
        ])
      );
      expect(task.activeAsk).toBe('');
      expect(task.askList).toEqual([]);
      expect(task.status).toBe(ChatTaskStatus.FINISHED);
    });

    it('clears legacy replay ASK state when the task ends', async () => {
      vi.mocked(fetchEventSource).mockImplementation(async (_url, opts) => {
        opts.onmessage?.({
          data: JSON.stringify({
            step: 'ask',
            data: {
              agent: 'Agents.single_agent',
              question: 'Historical question',
            },
          }),
        } as any);
        opts.onmessage?.({
          data: JSON.stringify({ step: 'end', data: 'Finished' }),
        } as any);
        return Promise.resolve();
      });
      const { result } = renderHook(() => useChatStore());
      const taskId = result.current.getState().create();

      await act(async () => {
        await result.current
          .getState()
          .startTask(taskId, 'replay', undefined, 0);
      });

      const task = result.current.getState().tasks[taskId];
      expect(task.activeAsk).toBe('');
      expect(task.askList).toEqual([]);
      expect(task.status).toBe(ChatTaskStatus.FINISHED);
    });

    it('replay SSE: AbortError does not throw', async () => {
      vi.mocked(fetchEventSource).mockImplementation(() =>
        Promise.reject(new DOMException('', 'AbortError'))
      );
      const { result } = renderHook(() => useChatStore());
      let taskId!: string;
      await act(async () => {
        taskId = result.current.getState().create();
        result.current.getState().setHasMessages(taskId, true);
        result.current.getState().addMessages(taskId, {
          id: generateUniqueId(),
          role: 'user',
          content: 'Q',
        });
      });

      await expect(
        result.current.getState().startTask(taskId, 'replay', undefined, 0.2)
      ).resolves.toBeUndefined();
    });

    it('replay SSE: unexpected error is logged and rethrown', async () => {
      const err = new Error('SSE failed');
      vi.mocked(fetchEventSource).mockImplementation(() => Promise.reject(err));
      const consoleSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      const { result } = renderHook(() => useChatStore());
      let taskId!: string;
      await act(async () => {
        taskId = result.current.getState().create();
        result.current.getState().setHasMessages(taskId, true);
        result.current.getState().addMessages(taskId, {
          id: generateUniqueId(),
          role: 'user',
          content: 'Q',
        });
      });

      await expect(
        result.current.getState().startTask(taskId, 'replay', undefined, 0.2)
      ).rejects.toThrow('SSE failed');
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('SSE stream failed for task'),
        err
      );
      consoleSpy.mockRestore();
    });
  });
});
