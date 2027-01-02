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

import log from 'electron-log';
import type { ChildProcess } from 'node:child_process';
import http from 'node:http';
import { localBrainUrl } from '../brainConnections';

/** A start the app gave up on, because it is quitting. */
export class BackendStartCancelledError extends Error {
  constructor() {
    super('Backend start was cancelled because Eigent is quitting');
    this.name = 'BackendStartCancelledError';
  }
}

export interface BackendReadinessOptions {
  port: number;
  /** How long the backend gets to pass its health check. */
  readyTimeoutMs: number;
  /** How long to wait before the first health check. */
  initialDelayMs: number;
  /** Time between health checks. */
  intervalMs: number;
  /** Time one health check may take. */
  requestTimeoutMs: number;
  /** Stops the backend; resolves once it has stopped. */
  stop: (child: ChildProcess) => Promise<boolean>;
  /** Frees the port after a backend that exited before it was ready. */
  freePort: (port: number) => Promise<unknown>;
  /** The error for a backend that exited before it was ready. */
  exitError: (code: number | null) => Error;
  /** Whether the app no longer wants this backend (it is quitting). */
  isCancelled?: () => boolean;
  /** Every stderr chunk, for logging. */
  onStderr?: (data: Buffer) => void;
  /** Replaced in tests. */
  get?: typeof http.get;
}

/**
 * Wait until a spawned backend passes its health check.
 *
 * Exactly one outcome is delivered. The first event to decide it (a passed
 * check, a timeout, a failed check, a bind error, an exit, a quit) claims it
 * at once; every later callback is ignored and every health request still
 * open is cancelled. A failure is delivered only once the backend has been
 * stopped, so nothing that follows the failure (a retry, a quit) runs while
 * the failed backend still holds the port.
 */
export function waitForBackendReady(
  child: ChildProcess,
  options: BackendReadinessOptions
): Promise<void> {
  const { port, readyTimeoutMs, initialDelayMs, intervalMs, requestTimeoutMs } =
    options;
  const get = options.get ?? http.get;

  return new Promise<void>((resolve, reject) => {
    let claimed = false;
    let interval: NodeJS.Timeout | null = null;
    const requests = new Set<http.ClientRequest>();

    const stopWaiting = () => {
      clearTimeout(readyTimer);
      clearTimeout(initialDelay);
      if (interval) clearInterval(interval);
      interval = null;
      for (const request of requests) request.destroy();
      requests.clear();
    };

    /** Take the outcome. False when another event already took it. */
    const claim = (): boolean => {
      if (claimed) return false;
      claimed = true;
      stopWaiting();
      return true;
    };

    const succeed = () => {
      if (claim()) resolve();
    };

    const fail = (error: Error) => {
      if (!claim()) return;
      void options
        .stop(child)
        .catch((stopError) => {
          log.error(`Failed to stop backend process: ${stopError}`);
        })
        .finally(() => reject(error));
    };

    const readyTimer = setTimeout(() => {
      fail(
        new Error(
          `Backend failed to start within ${Math.round(
            readyTimeoutMs / 1000
          )} seconds`
        )
      );
    }, readyTimeoutMs);

    const pollHealthEndpoint = () => {
      let attempts = 0;
      const maxAttempts = Math.ceil(readyTimeoutMs / intervalMs);

      interval = setInterval(() => {
        if (claimed) return;
        if (options.isCancelled?.()) {
          fail(new BackendStartCancelledError());
          return;
        }
        attempts++;
        const attempt = attempts;
        const lastAttempt = attempt >= maxAttempts;
        const healthUrl = localBrainUrl(port, '/health');
        log.debug(
          `Health check attempt ${attempt}/${maxAttempts}: ${healthUrl}`
        );

        const request = get(
          healthUrl,
          { timeout: requestTimeoutMs },
          (response) => {
            response.resume();
            if (claimed) return;
            if (response.statusCode === 200) {
              if (options.isCancelled?.()) {
                fail(new BackendStartCancelledError());
                return;
              }
              log.info(`Backend health check passed after ${attempt} attempts`);
              succeed();
            } else if (lastAttempt) {
              // Non-200 status (e.g. 404): keep polling until the last attempt.
              log.error(
                `Backend health check failed after ${attempt} attempts with status ${response.statusCode}`
              );
              fail(
                new Error(
                  `Backend health check failed: HTTP ${response.statusCode}`
                )
              );
            }
          }
        );
        requests.add(request);
        request.on('close', () => requests.delete(request));

        request.on('error', () => {
          // Connection error: the backend may not be listening yet.
          if (claimed || !lastAttempt) return;
          log.error(
            `Backend health check failed after ${attempt} attempts: unable to connect`
          );
          fail(new Error('Backend health check failed: unable to connect'));
        });

        request.on('timeout', () => {
          request.destroy();
          if (claimed || !lastAttempt) return;
          log.error(`Backend health check timed out after ${attempt} attempts`);
          fail(new Error('Backend health check timed out'));
        });
      }, intervalMs);
    };

    const initialDelay = setTimeout(() => {
      if (claimed) return;
      log.info('Starting backend health check polling...');
      pollHealthEndpoint();
    }, initialDelayMs);

    child.stderr?.on('data', (data: Buffer) => {
      options.onStderr?.(data);
      const text = data.toString();
      if (
        text.includes('Address already in use') ||
        text.includes('bind() failed')
      ) {
        fail(new Error(`Port ${port} is already in use`));
      }
    });

    child.on('error', (error) => {
      log.error(`Backend process error: ${error.message}`);
      // A spawn failure: there is no process to stop.
      if (claim()) {
        reject(new Error(`Failed to spawn backend process: ${error.message}`));
      }
    });

    child.on('close', (code, signal) => {
      log.info(`Backend process closed with code ${code}, signal ${signal}`);
      if (!claim()) return;
      log.info(`Backend exited before ready, cleaning up port ${port}...`);
      void options
        .freePort(port)
        .catch((portError) => {
          log.error(`Failed to free port ${port}: ${portError}`);
        })
        .finally(() => reject(options.exitError(code)));
    });
  });
}
