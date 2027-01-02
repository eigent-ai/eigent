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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  proxyFetchGet: vi.fn(),
  route: { route: 'legacy' },
  knownRoute: null as { route: string } | null,
}));

vi.mock('@/api/http', () => ({ proxyFetchGet: mocks.proxyFetchGet }));
vi.mock('@/store/sessionExecutionStore', () => ({
  readSessionExecutionRoute: async () => mocks.route,
  getSessionExecutionState: () => ({ route: mocks.knownRoute }),
}));

import {
  ensureProjectRuntimeLoaded,
  withoutTriggerPlaceholderTasks,
} from '@/lib/projectRuntimeHydration';

const PLACEHOLDER = {
  id: 1,
  task_id: 'session-1',
  question: 'Project created via trigger: Daily',
};

describe('withoutTriggerPlaceholderTasks', () => {
  it('drops only the placeholder row keyed by the Session id', () => {
    const task = { id: 2, task_id: 'task-2', question: 'Hello' };
    const userText = {
      id: 3,
      task_id: 'task-3',
      question: 'Project created via trigger: typed by a user',
    };
    expect(
      withoutTriggerPlaceholderTasks([PLACEHOLDER, task, userText], 'session-1')
    ).toEqual([task, userText]);
    expect(withoutTriggerPlaceholderTasks(undefined, 'session-1')).toEqual([]);
  });
});

describe('ensureProjectRuntimeLoaded with only the placeholder', () => {
  beforeEach(() => {
    mocks.proxyFetchGet.mockReset();
  });

  it('opens an empty chat instead of replaying the placeholder', async () => {
    mocks.proxyFetchGet.mockResolvedValue({ tasks: [PLACEHOLDER] });
    const projectStore = {
      getProjectById: vi.fn(() => ({ id: 'session-1', metadata: {} })),
      peekActiveChatStore: vi.fn(() => null),
      historyLoadIncompleteProjectIds: {},
      appendInitChatStore: vi.fn(),
      loadProjectFromHistory: vi.fn(),
      mergeProjectHistory: vi.fn(),
      setProjectNavLead: vi.fn(),
      updateProject: vi.fn(),
    };

    await ensureProjectRuntimeLoaded(projectStore as any, 'session-1');

    expect(projectStore.appendInitChatStore).toHaveBeenCalledWith('session-1');
    expect(projectStore.loadProjectFromHistory).not.toHaveBeenCalled();
    expect(projectStore.mergeProjectHistory).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'finishes loading a pending Automation with only a placeholder (chat already present: %s)',
    async (hasChat) => {
      mocks.proxyFetchGet.mockResolvedValue({ tasks: [PLACEHOLDER] });
      const projectStore = {
        getProjectById: () => ({
          id: 'session-1',
          metadata: { remoteHistoryHydrationPending: true },
        }),
        peekActiveChatStore: () => (hasChat ? {} : null),
        historyLoadIncompleteProjectIds: {},
        appendInitChatStore: vi.fn(),
        updateProject: vi.fn(),
      };

      await ensureProjectRuntimeLoaded(projectStore as any, 'session-1');

      expect(projectStore.updateProject).toHaveBeenCalledWith('session-1', {
        metadata: { remoteHistoryHydrationPending: false },
      });
      expect(projectStore.appendInitChatStore).toHaveBeenCalledTimes(
        hasChat ? 0 : 1
      );
    }
  );

  it('merges only real Tasks into a Session that ran in the background', async () => {
    const task = { id: 2, task_id: 'task-2', question: 'Hello' };
    mocks.proxyFetchGet.mockResolvedValue({
      tasks: [PLACEHOLDER, task],
      last_prompt: 'Hello',
    });
    const projectStore = {
      getProjectById: vi.fn(() => ({
        id: 'session-1',
        metadata: { remoteHistoryHydrationPending: true },
      })),
      peekActiveChatStore: vi.fn(() => ({})),
      historyLoadIncompleteProjectIds: {},
      appendInitChatStore: vi.fn(),
      loadProjectFromHistory: vi.fn(),
      mergeProjectHistory: vi.fn(async () => undefined),
      setProjectNavLead: vi.fn(),
      updateProject: vi.fn(),
    };

    await ensureProjectRuntimeLoaded(projectStore as any, 'session-1');

    expect(projectStore.mergeProjectHistory).toHaveBeenCalledWith(
      'session-1',
      [task],
      'Hello'
    );
  });
});

describe('ensureProjectRuntimeLoaded for a Session known to run elsewhere', () => {
  const projectStore = () => ({
    getProjectById: vi.fn(() => ({
      id: 'session-1',
      metadata: { remoteHistoryHydrationPending: true },
    })),
    peekActiveChatStore: vi.fn(() => ({})),
    historyLoadIncompleteProjectIds: {},
    appendInitChatStore: vi.fn(),
    loadProjectFromHistory: vi.fn(),
    mergeProjectHistory: vi.fn(async () => undefined),
    setProjectNavLead: vi.fn(),
    updateProject: vi.fn(),
  });

  beforeEach(() => {
    mocks.proxyFetchGet.mockReset();
    mocks.proxyFetchGet.mockResolvedValue({ tasks: [], last_prompt: '' });
    mocks.knownRoute = { route: 'managed' };
  });

  afterEach(() => {
    mocks.route = { route: 'legacy' };
    mocks.knownRoute = null;
  });

  it('reads no history while it still runs there', async () => {
    mocks.route = { route: 'managed' };
    const onHydrationStarted = vi.fn();

    await ensureProjectRuntimeLoaded(projectStore() as any, 'session-1', {
      onHydrationStarted,
    });

    expect(onHydrationStarted).toHaveBeenCalledOnce();
    expect(mocks.proxyFetchGet).not.toHaveBeenCalled();
  });

  it('reads history once if it turns out to have come back', async () => {
    mocks.route = { route: 'legacy' };

    await ensureProjectRuntimeLoaded(projectStore() as any, 'session-1');

    expect(mocks.proxyFetchGet).toHaveBeenCalledOnce();
  });
});

// HQ-275: the Session page reads the history itself when a Session is still
// waiting a second after it was opened. When the opener's own history read is
// slower than that, both reads come back, and only the first may load it.
describe('ensureProjectRuntimeLoaded with two callers at once', () => {
  const task = { id: 2, task_id: 'task-2', question: 'Hello' };
  let chat: object | null;
  const projectStore = () => ({
    getProjectById: () => ({ id: 'session-1', metadata: {} }),
    peekActiveChatStore: () => chat,
    historyLoadIncompleteProjectIds: {},
    appendInitChatStore: vi.fn(),
    loadProjectFromHistory: vi.fn(async () => {
      chat = {};
    }),
    mergeProjectHistory: vi.fn(),
    setProjectNavLead: vi.fn(),
    updateProject: vi.fn(),
  });

  beforeEach(() => {
    chat = null;
    mocks.route = { route: 'legacy' };
    mocks.knownRoute = null;
    mocks.proxyFetchGet.mockReset();
  });

  it('does not load a Session again that another caller loaded meanwhile', async () => {
    let answerSlowRead: (value: unknown) => void = () => undefined;
    mocks.proxyFetchGet
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answerSlowRead = resolve;
        })
      )
      .mockResolvedValue({ tasks: [task], last_prompt: 'Hello' });
    const store = projectStore();

    const slow = ensureProjectRuntimeLoaded(store as any, 'session-1');
    await ensureProjectRuntimeLoaded(store as any, 'session-1');
    expect(store.loadProjectFromHistory).toHaveBeenCalledOnce();

    answerSlowRead({ tasks: [task], last_prompt: 'Hello' });
    await slow;
    expect(store.loadProjectFromHistory).toHaveBeenCalledOnce();
  });

  it('still reloads a Session whose earlier load did not finish', async () => {
    chat = {};
    mocks.proxyFetchGet.mockResolvedValue({
      tasks: [task],
      last_prompt: 'Hello',
    });
    const store = {
      ...projectStore(),
      historyLoadIncompleteProjectIds: { 'session-1': true },
    };

    await ensureProjectRuntimeLoaded(store as any, 'session-1');

    expect(store.loadProjectFromHistory).toHaveBeenCalledOnce();
  });
});
