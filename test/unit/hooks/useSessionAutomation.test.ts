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

import {
  resetSessionAutomationCache,
  useSessionAutomation,
} from '@/hooks/useSessionAutomation';
import { useTriggerStore } from '@/store/triggerStore';
import type { Trigger } from '@/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchSpaceTriggersMock } = vi.hoisted(() => ({
  fetchSpaceTriggersMock: vi.fn(),
}));

vi.mock('@/service/triggerApi', () => ({
  proxyFetchSpaceTriggers: fetchSpaceTriggersMock,
}));

vi.mock('@/lib/automationSessionName', () => ({
  renameGeneratedAutomationSessions: vi.fn(async () => []),
}));

const automation = (id: number, name: string, projectId: string) =>
  ({
    id,
    name,
    project_id: projectId,
    space_id: 'space-1',
  }) as unknown as Trigger;

describe('useSessionAutomation', () => {
  beforeEach(() => {
    resetSessionAutomationCache();
    fetchSpaceTriggersMock.mockReset();
    fetchSpaceTriggersMock.mockResolvedValue({ items: [], total: 0 });
    useTriggerStore.setState({ triggers: [] });
  });

  afterEach(() => {
    resetSessionAutomationCache();
    useTriggerStore.setState({ triggers: [] });
  });

  it('finds the Automation when the store holds only another one', async () => {
    // Creating an Automation from a Session's dialog adds just that one to
    // the store, without the Space's full list.
    fetchSpaceTriggersMock.mockResolvedValue({
      items: [
        automation(1, 'Weekly report', 'project-1'),
        automation(2, 'Inbox', 'project-2'),
      ],
      total: 2,
    });
    useTriggerStore.setState({
      triggers: [automation(3, 'New one', 'project-3')],
    });

    const { result } = renderHook(() =>
      useSessionAutomation('project-1', 'space-1')
    );

    await waitFor(() => expect(result.current?.name).toBe('Weekly report'));
  });

  it('drops the mark once the Automation is deleted in the app', async () => {
    fetchSpaceTriggersMock.mockResolvedValueOnce({
      items: [automation(1, 'Weekly report', 'project-1')],
      total: 1,
    });
    useTriggerStore.setState({
      triggers: [automation(1, 'Weekly report', 'project-1')],
    });
    const { result } = renderHook(() =>
      useSessionAutomation('project-1', 'space-1')
    );
    await waitFor(() => expect(result.current?.name).toBe('Weekly report'));

    // Deleting the Space's last Automation empties the store for it.
    fetchSpaceTriggersMock.mockResolvedValueOnce({ items: [], total: 0 });
    act(() => {
      useTriggerStore.setState({ triggers: [] });
    });

    await waitFor(() => expect(result.current).toBeNull());
    expect(fetchSpaceTriggersMock).toHaveBeenCalledTimes(2);
  });

  it('shows a rename made in the app at once', async () => {
    fetchSpaceTriggersMock.mockResolvedValue({
      items: [automation(1, 'Weekly report', 'project-1')],
      total: 1,
    });
    const { result } = renderHook(() =>
      useSessionAutomation('project-1', 'space-1')
    );
    await waitFor(() => expect(result.current?.name).toBe('Weekly report'));

    act(() => {
      useTriggerStore.setState({
        triggers: [automation(1, 'Monday digest', 'project-1')],
      });
    });

    expect(result.current?.name).toBe('Monday digest');
  });

  describe('after the cached list expires', () => {
    // Visiting Automations leaves the Space's list in the store; another
    // device then renames or deletes an Automation.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-21T09:00:00Z'));
      useTriggerStore.setState({
        triggers: [automation(1, 'Old', 'project-1')],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function reopenAfterExpiry(secondList: Trigger[]) {
      fetchSpaceTriggersMock
        .mockResolvedValueOnce({
          items: [automation(1, 'Old', 'project-1')],
          total: 1,
        })
        .mockResolvedValueOnce({
          items: secondList,
          total: secondList.length,
        });
      const first = renderHook(() =>
        useSessionAutomation('project-1', 'space-1')
      );
      await waitFor(() =>
        expect(fetchSpaceTriggersMock).toHaveBeenCalledTimes(1)
      );
      await waitFor(() => expect(first.result.current?.name).toBe('Old'));
      first.unmount();

      vi.setSystemTime(new Date('2026-12-21T09:01:01Z'));
      const reopened = renderHook(() =>
        useSessionAutomation('project-1', 'space-1')
      );
      await waitFor(() =>
        expect(fetchSpaceTriggersMock).toHaveBeenCalledTimes(2)
      );
      return reopened;
    }

    it('shows a rename made on another device', async () => {
      const { result } = await reopenAfterExpiry([
        automation(1, 'New', 'project-1'),
      ]);

      await waitFor(() => expect(result.current?.name).toBe('New'));
      // The store was not touched.
      expect(useTriggerStore.getState().triggers[0].name).toBe('Old');
    });

    it('drops the mark for an Automation deleted on another device', async () => {
      const { result } = await reopenAfterExpiry([]);

      await waitFor(() => expect(result.current).toBeNull());
      expect(useTriggerStore.getState().triggers).toHaveLength(1);
    });
  });

  it('keeps a change made here after the list was requested', async () => {
    let answer!: (value: { items: Trigger[]; total: number }) => void;
    fetchSpaceTriggersMock.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    fetchSpaceTriggersMock.mockResolvedValue({
      items: [automation(1, 'Monday digest', 'project-1')],
      total: 1,
    });
    useTriggerStore.setState({
      triggers: [automation(1, 'Weekly report', 'project-1')],
    });
    const { result } = renderHook(() =>
      useSessionAutomation('project-1', 'space-1')
    );

    act(() => {
      useTriggerStore.setState({
        triggers: [automation(1, 'Monday digest', 'project-1')],
      });
    });
    // The first answer was read before the rename reached the server.
    await act(async () => {
      answer({
        items: [automation(1, 'Weekly report', 'project-1')],
        total: 1,
      });
    });

    await waitFor(() =>
      expect(fetchSpaceTriggersMock).toHaveBeenCalledTimes(2)
    );
    expect(result.current?.name).toBe('Monday digest');
  });
});
