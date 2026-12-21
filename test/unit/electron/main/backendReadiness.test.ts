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

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron-log', () => {
  const noop = () => undefined;
  const logger = { info: noop, warn: noop, error: noop, debug: noop };
  return { default: logger, ...logger };
});

import {
  BackendStartCancelledError,
  waitForBackendReady,
} from '../../../../electron/main/utils/backendReadiness';

/** A backend process stand-in with a stderr stream. */
class FakeBackend extends EventEmitter {
  pid = 1234;
  stderr = new EventEmitter();
}

/** A health request whose response the test delivers by hand. */
class FakeRequest extends EventEmitter {
  destroyed = false;

  constructor(readonly respond: (statusCode: number) => void) {
    super();
  }

  destroy() {
    this.destroyed = true;
    this.emit('close');
    return this;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let requests: FakeRequest[];
const get = ((_url: string, _options: unknown, onResponse: any) => {
  const request = new FakeRequest((statusCode) =>
    onResponse({ statusCode, resume: () => undefined })
  );
  requests.push(request);
  return request;
}) as never;

function start(stop: () => Promise<boolean>, isCancelled = () => false) {
  const backend = new FakeBackend();
  const outcome = { ready: false, error: null as Error | null };
  const stopCalls: unknown[] = [];
  const ready = waitForBackendReady(backend as never, {
    port: 5001,
    readyTimeoutMs: 1000,
    initialDelayMs: 0,
    intervalMs: 100,
    requestTimeoutMs: 50,
    stop: (child) => {
      stopCalls.push(child);
      return stop();
    },
    freePort: async () => undefined,
    exitError: (code) => new Error(`exited with ${code}`),
    isCancelled,
    get,
  });
  ready.then(
    () => {
      outcome.ready = true;
    },
    (error: Error) => {
      outcome.error = error;
    }
  );
  return { backend, outcome, stopCalls };
}

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('waitForBackendReady', () => {
  it('reports ready when the health check passes', async () => {
    const { outcome } = start(async () => true);
    await vi.advanceTimersByTimeAsync(100);
    requests[0].respond(200);
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome.ready).toBe(true);
  });

  it.each([
    [
      'the start timeout',
      async () => {
        // Leave the last request open, then let the deadline pass.
        await vi.advanceTimersByTimeAsync(1000);
      },
      'Backend failed to start within 1 seconds',
    ],
    [
      'a bind error',
      async (backend: FakeBackend) => {
        await vi.advanceTimersByTimeAsync(100);
        backend.stderr.emit(
          'data',
          Buffer.from('ERROR: [Errno 98] Address already in use')
        );
      },
      'Port 5001 is already in use',
    ],
  ])(
    'ignores a health check that passes after %s',
    async (_name, failure, message) => {
      // The failure is decided first, while a health request is still open.
      // Its late 200 must not announce a backend that is being stopped, and
      // the failure is reported only once the backend has stopped.
      const stopped = deferred<boolean>();
      const { backend, outcome, stopCalls } = start(() => stopped.promise);

      await failure(backend);
      const open = requests[requests.length - 1];
      expect(stopCalls).toHaveLength(1);
      expect(open.destroyed).toBe(true);

      open.respond(200);
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome.ready).toBe(false);
      expect(outcome.error).toBeNull();
      expect(requests.every((request) => request.destroyed)).toBe(true);

      stopped.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome.ready).toBe(false);
      expect(outcome.error?.message).toBe(message);
      expect(stopCalls).toHaveLength(1);
    }
  );

  it('stops polling and stops the backend when the app quits', async () => {
    let quitting = false;
    const { outcome, stopCalls } = start(
      async () => true,
      () => quitting
    );
    await vi.advanceTimersByTimeAsync(100);
    quitting = true;
    await vi.advanceTimersByTimeAsync(100);

    expect(stopCalls).toHaveLength(1);
    expect(outcome.error).toBeInstanceOf(BackendStartCancelledError);
    const sent = requests.length;
    await vi.advanceTimersByTimeAsync(500);
    expect(requests).toHaveLength(sent);
  });

  it('does not report ready when the app quits before the 200 arrives', async () => {
    let quitting = false;
    const { outcome, stopCalls } = start(
      async () => true,
      () => quitting
    );
    await vi.advanceTimersByTimeAsync(100);
    quitting = true;
    requests[0].respond(200);
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome.ready).toBe(false);
    expect(outcome.error).toBeInstanceOf(BackendStartCancelledError);
    expect(stopCalls).toHaveLength(1);
  });
});
