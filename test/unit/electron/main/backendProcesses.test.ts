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

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron-log', () => {
  const noop = () => undefined;
  const logger = { info: noop, warn: noop, error: noop, debug: noop };
  return { default: logger, ...logger };
});

import {
  BackendProcesses,
  type BackendStartHooks,
} from '../../../../electron/main/utils/backendProcesses';
import { BackendStartCancelledError } from '../../../../electron/main/utils/backendReadiness';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/**
 * Records the order of spawns, stops and the app's exit, and lets each stop
 * finish only when the test says so.
 */
function harness() {
  const events: string[] = [];
  const terminations = new Map<string, ReturnType<typeof deferred<boolean>>>();
  const terminate = vi.fn((child: ChildProcess) => {
    const name = (child as unknown as { name: string }).name;
    events.push(`stop ${name}`);
    const done = deferred<boolean>();
    terminations.set(name, done);
    return done.promise.then((stopped) => {
      events.push(`stopped ${name}`);
      return stopped;
    });
  });
  const processes = new BackendProcesses(terminate);
  const child = (name: string) =>
    Object.assign(new EventEmitter(), {
      name,
      pid: 1,
    }) as unknown as ChildProcess;

  /**
   * A start shaped like startBackend: preparation, a cancellation check right
   * before the spawn, then the health check.
   */
  const startBackend = (
    name: string,
    preparation: Promise<void>,
    health: Promise<void>
  ) =>
    processes.start(async (hooks: Required<BackendStartHooks>) => {
      await preparation;
      if (hooks.isCancelled()) throw new BackendStartCancelledError();
      const spawned = child(name);
      events.push(`spawn ${name}`);
      hooks.onSpawn(spawned);
      await health;
      return spawned;
    });

  /** The quit handler: stop every backend, then exit. */
  const quit = async (running: () => ChildProcess | null) => {
    events.push('quit');
    const stopped = await processes.quit(running);
    events.push('exit');
    return stopped;
  };

  return {
    events,
    terminations,
    terminate,
    processes,
    child,
    startBackend,
    quit,
  };
}

describe('BackendProcesses', () => {
  it('waits for a backend that becomes ready while the quit is stopping', async () => {
    // A restart's backend passes its health check while the quit is busy.
    // The start must not hand it over, and the quit must not exit before
    // the one shared stop of that backend has finished.
    const h = harness();
    const health = deferred();
    const started = h.startBackend('new', Promise.resolve(), health.promise);
    await flush();
    expect(h.events).toEqual(['spawn new']);

    const quitting = h.quit(() => null);
    await flush();
    health.resolve();
    await flush();

    expect(h.events).toEqual(['spawn new', 'quit', 'stop new']);
    expect(h.terminate).toHaveBeenCalledTimes(1);

    h.terminations.get('new')!.resolve(true);
    expect(await quitting).toBe(true);
    expect(await started).toBeNull();
    expect(h.events).toEqual([
      'spawn new',
      'quit',
      'stop new',
      'stopped new',
      'exit',
    ]);
  });

  it('never spawns after the quit when the start was still preparing', async () => {
    // The restart passed its own checks, then the quit began while it was
    // preparing. It must give up before it spawns, and the quit waits for it.
    const h = harness();
    const preparation = deferred();
    const started = h.startBackend(
      'late',
      preparation.promise,
      deferred().promise
    );
    await flush();

    const quitting = h.quit(() => null);
    await flush();
    expect(h.events).toEqual(['quit']);

    preparation.resolve();
    expect(await quitting).toBe(true);
    expect(await started).toBeNull();
    expect(h.events).toEqual(['quit', 'exit']);
  });

  it('stops the running backend and the one being started, each once', async () => {
    const h = harness();
    const running = h.child('old');
    const health = deferred();
    const started = h.startBackend('new', Promise.resolve(), health.promise);
    await flush();
    // A restart is stopping the old backend at the same time.
    const restartStop = h.processes.stop(running);

    const quitting = h.quit(() => running);
    await flush();
    expect(h.terminate).toHaveBeenCalledTimes(2);

    h.terminations.get('old')!.resolve(true);
    await flush();
    expect(h.events).not.toContain('exit');

    // The stopped backend fails its start.
    h.terminations.get('new')!.resolve(true);
    health.resolve();
    expect(await quitting).toBe(true);
    expect(await restartStop).toBe(true);
    expect(await started).toBeNull();
    expect(h.terminate).toHaveBeenCalledTimes(2);
    expect(h.events.at(-1)).toBe('exit');
  });

  it('reports a backend that did not stop', async () => {
    const h = harness();
    const running = h.child('stuck');
    const quitting = h.quit(() => running);
    await flush();
    h.terminations.get('stuck')!.resolve(false);

    expect(await quitting).toBe(false);
  });

  it('does not wait forever for a start that is still preparing', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      const preparation = deferred();
      void h.startBackend('slow', preparation.promise, deferred().promise);
      await flush();

      const quitting = h.processes.quit(() => null, { joinTimeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await quitting).toBe(true);

      // It can no longer spawn.
      preparation.resolve();
      await flush();
      expect(h.events).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to start once the quit has begun', async () => {
    const h = harness();
    h.processes.cancelStarts();
    const run = vi.fn();

    expect(await h.processes.start(run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('reports a start failure that is not caused by the quit', async () => {
    const h = harness();
    await expect(
      h.processes.start(async () => {
        throw new Error('Port 5001 is already in use');
      })
    ).rejects.toThrow('Port 5001 is already in use');
  });
});
