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

import { describe, expect, it, vi } from 'vitest';
import { BackendStartupProgressTracker } from '../../../../electron/main/utils/backendStartupProgress';

describe('BackendStartupProgressTracker', () => {
  const make = () => {
    let now = 1_000;
    const tracker = new BackendStartupProgressTracker(() => now);
    const listener = vi.fn();
    tracker.subscribe(listener);
    return {
      tracker,
      listener,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it('reports nothing until a start begins', () => {
    const { tracker, listener } = make();
    tracker.step('starting-engine');
    tracker.copied('copying-runtime', 1, 10);
    tracker.end();
    expect(tracker.get()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });

  it('follows a first launch from start to end', () => {
    const { tracker, listener, advance } = make();
    tracker.begin();
    expect(tracker.get()).toEqual({
      step: 'preparing',
      startedAt: 1_000,
      stepStartedAt: 1_000,
    });

    advance(100);
    tracker.copied('copying-runtime', 0, 24_754);
    expect(tracker.get()).toMatchObject({
      step: 'copying-runtime',
      copiedFiles: 0,
      totalFiles: 24_754,
      startedAt: 1_000,
      stepStartedAt: 1_100,
    });

    advance(5_000);
    tracker.copied('copying-runtime', 24_754, 24_754);
    expect(tracker.get()).toMatchObject({
      copiedFiles: 24_754,
      stepStartedAt: 1_100,
    });

    advance(10);
    tracker.step('starting-engine');
    expect(tracker.get()).toEqual({
      step: 'starting-engine',
      startedAt: 1_000,
      stepStartedAt: 6_110,
    });

    tracker.end();
    expect(tracker.get()).toBeNull();
    expect(listener).toHaveBeenLastCalledWith(null);
  });

  it('sends file counts at most every 150 ms, but always the last one', () => {
    const { tracker, listener, advance } = make();
    tracker.begin();
    tracker.copied('copying-runtime', 0, 100);
    listener.mockClear();

    for (let copied = 1; copied < 100; copied += 1) {
      advance(10);
      tracker.copied('copying-runtime', copied, 100);
    }
    // 990 ms of copying: one update per 150 ms.
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(listener.mock.calls.length).toBeLessThanOrEqual(7);

    listener.mockClear();
    advance(1);
    tracker.copied('copying-runtime', 100, 100);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(tracker.get()).toMatchObject({ copiedFiles: 100 });
  });

  it('sends a new copying step at once', () => {
    const { tracker, listener } = make();
    tracker.begin();
    tracker.copied('copying-runtime', 10, 10);
    listener.mockClear();
    tracker.copied('copying-agent-tools', 0, 50);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(tracker.get()).toMatchObject({ step: 'copying-agent-tools' });
  });

  it('stops telling a listener that unsubscribed', () => {
    const { tracker, listener } = make();
    const other = vi.fn();
    const unsubscribe = tracker.subscribe(other);
    unsubscribe();
    tracker.begin();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });
});
