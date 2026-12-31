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

import { useHomeHubNavigation } from '@/components/Home/hooks/useHomeHubNavigation';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { useSpaceStore } from '@/store/spaceStore';
import type { HistoryTask, ProjectGroup } from '@/types/history';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openSessionInShell: vi.fn(),
  loadProjectFromHistory: vi.fn(),
  setActiveSpace: vi.fn(),
  setHistoryId: vi.fn(),
  setActiveProject: vi.fn(),
}));

vi.mock('@/lib/sessionOpen', () => ({
  openSessionInShell: mocks.openSessionInShell,
}));
vi.mock('@/lib/replay', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/replay')>()),
  loadProjectFromHistory: mocks.loadProjectFromHistory,
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={['/home?section=spaces&spaceId=space-env']}>
    {children}
  </MemoryRouter>
);

const project = {
  project_id: 'session-1',
  space_id: 'space-env',
  project_name: 'hi',
  tasks: [{ id: 7, task_id: 'run-1', question: 'hi', project_id: 'session-1' }],
} as unknown as ProjectGroup;

// HQ-275: the active Space's Sessions sit in the runtime store before their
// history is read. Opening one from Home or the Space page only selected it,
// so the Session page waited behind the loading logo forever.
describe('useHomeHubNavigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openSessionInShell.mockResolvedValue(undefined);
    useSpaceStore.setState({ setActiveSpace: mocks.setActiveSpace } as never);
    useProjectRuntimeStore.setState({
      getProjectById: (id: string) =>
        id === 'session-1' ? ({ id, chatStores: {} } as never) : undefined,
      setActiveProject: mocks.setActiveProject,
      setHistoryId: mocks.setHistoryId,
    } as never);
  });

  it('opens a Session the store already lists the way the sidebar does, so its history loads', async () => {
    const { result } = renderHook(() => useHomeHubNavigation(), { wrapper });

    await act(() => result.current.openProject(project));

    expect(mocks.setActiveSpace).toHaveBeenCalledWith('space-env');
    expect(mocks.openSessionInShell).toHaveBeenCalledWith('session-1');
    expect(mocks.loadProjectFromHistory).not.toHaveBeenCalled();
  });

  it('opens a listed Session the same way from the Tasks tab', async () => {
    const { result } = renderHook(() => useHomeHubNavigation(), { wrapper });

    await act(() =>
      result.current.openTask(
        {
          id: 7,
          task_id: 'run-1',
          project_id: 'session-1',
          question: 'hi',
        } as unknown as HistoryTask,
        project
      )
    );

    expect(mocks.setHistoryId).toHaveBeenCalledWith('session-1', '7');
    expect(mocks.openSessionInShell).toHaveBeenCalledWith('session-1');
    expect(mocks.loadProjectFromHistory).not.toHaveBeenCalled();
  });

  it('still loads a Session the store has never seen from its history', async () => {
    const { result } = renderHook(() => useHomeHubNavigation(), { wrapper });

    await act(() =>
      result.current.openProject({ ...project, project_id: 'session-9' })
    );

    expect(mocks.loadProjectFromHistory).toHaveBeenCalledTimes(1);
    expect(mocks.openSessionInShell).not.toHaveBeenCalled();
  });
});
