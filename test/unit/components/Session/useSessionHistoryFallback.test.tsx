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
  SESSION_HISTORY_FALLBACK_DELAY_MS,
  useSessionHistoryFallback,
} from '@/components/Session/useSessionHistoryFallback';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ensureProjectRuntimeLoaded: vi.fn(),
}));

vi.mock('@/lib/projectRuntimeHydration', () => ({
  ensureProjectRuntimeLoaded: mocks.ensureProjectRuntimeLoaded,
}));

// HQ-275: opening a Session that the store knew about but had not loaded
// (Home > Space > Sessions, for the active Space) only selected it. The page
// then waited for a chat store forever behind the loading logo.
describe('useSessionHistoryFallback', () => {
  let chatStore: object | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.ensureProjectRuntimeLoaded.mockReset();
    mocks.ensureProjectRuntimeLoaded.mockResolvedValue(undefined);
    chatStore = undefined;
    useProjectRuntimeStore.setState({
      activeProjectId: 'session-1',
      historyLoadingProjectIds: {},
      peekActiveChatStore: () => chatStore as never,
    } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the history of a selected Session that nothing is loading', () => {
    renderHook(() => useSessionHistoryFallback('session-1', true));

    act(() => {
      vi.advanceTimersByTime(SESSION_HISTORY_FALLBACK_DELAY_MS - 1);
    });
    expect(mocks.ensureProjectRuntimeLoaded).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mocks.ensureProjectRuntimeLoaded).toHaveBeenCalledTimes(1);
    expect(mocks.ensureProjectRuntimeLoaded).toHaveBeenCalledWith(
      useProjectRuntimeStore.getState(),
      'session-1',
      { requireActiveSelection: true }
    );
  });

  it("leaves the history to the caller once the caller's own load starts", () => {
    renderHook(() => useSessionHistoryFallback('session-1', true));

    act(() => {
      useProjectRuntimeStore.setState({
        historyLoadingProjectIds: { 'session-1': true },
      });
      vi.advanceTimersByTime(SESSION_HISTORY_FALLBACK_DELAY_MS * 2);
    });

    expect(mocks.ensureProjectRuntimeLoaded).not.toHaveBeenCalled();
  });

  it('does nothing once the chat store arrives or another Session is selected', () => {
    const { rerender } = renderHook(
      ({ waiting }) => useSessionHistoryFallback('session-1', waiting),
      { initialProps: { waiting: true } }
    );
    rerender({ waiting: false });
    act(() => {
      vi.advanceTimersByTime(SESSION_HISTORY_FALLBACK_DELAY_MS * 2);
    });
    expect(mocks.ensureProjectRuntimeLoaded).not.toHaveBeenCalled();

    rerender({ waiting: true });
    act(() => {
      useProjectRuntimeStore.setState({ activeProjectId: 'session-2' });
      vi.advanceTimersByTime(SESSION_HISTORY_FALLBACK_DELAY_MS);
    });
    expect(mocks.ensureProjectRuntimeLoaded).not.toHaveBeenCalled();
  });

  it('does not read again when a chat store exists by the time it fires', () => {
    renderHook(() => useSessionHistoryFallback('session-1', true));
    chatStore = {};

    act(() => {
      vi.advanceTimersByTime(SESSION_HISTORY_FALLBACK_DELAY_MS);
    });

    expect(mocks.ensureProjectRuntimeLoaded).not.toHaveBeenCalled();
  });
});
