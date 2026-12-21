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

/** How a caller follows, stops and cancels a backend start. */
export interface BackendStartHooks {
  /** Called with the backend as soon as it is spawned. */
  onSpawn?: (child: ChildProcess) => void;
  /** Whether the start should give up (the app is quitting). */
  isCancelled?: () => boolean;
  /** Stops a backend; resolves once it has stopped. */
  stopChild?: (child: ChildProcess) => Promise<boolean>;
}

/** How long a quit waits for a start that is still preparing. */
const START_JOIN_TIMEOUT_MS = 15000;

/**
 * The backend processes of this app across start, restart and quit.
 *
 * A quit must not exit while a backend is still running, and a restart that
 * overlaps a quit must not leave one behind. So:
 * - once a quit begins, every start gives up before it spawns;
 * - each backend has one stop, shared by everyone who stops it, so a quit
 *   waits for the same termination a start or a restart began;
 * - a quit waits for a start in progress, then stops whatever it produced.
 */
export class BackendProcesses {
  private quitting = false;
  /** Spawned, not yet handed over as the running backend. */
  private readonly starting = new Set<ChildProcess>();
  private readonly stops = new WeakMap<ChildProcess, Promise<boolean>>();
  private readonly inFlight = new Set<Promise<unknown>>();

  readonly hooks: Required<BackendStartHooks>;

  constructor(
    private readonly terminate: (child: ChildProcess) => Promise<boolean>
  ) {
    this.hooks = {
      isCancelled: () => this.quitting,
      onSpawn: (child) => {
        this.starting.add(child);
        const forget = () => this.starting.delete(child);
        child.once('close', forget);
        child.once('error', forget);
      },
      stopChild: (child) => this.stop(child),
    };
  }

  get isQuitting(): boolean {
    return this.quitting;
  }

  /** From now on, no backend starts. The quit's first step. */
  cancelStarts(): void {
    this.quitting = true;
  }

  /** Stop a backend. Everyone who stops the same backend shares one stop. */
  stop(child: ChildProcess): Promise<boolean> {
    let stopping = this.stops.get(child);
    if (!stopping) {
      stopping = this.terminate(child).catch((error) => {
        log.error(`Failed to stop backend process ${child.pid}: ${error}`);
        return false;
      });
      this.stops.set(child, stopping);
    }
    return stopping;
  }

  /**
   * Run one backend start so that a quit can cancel it and wait for it.
   *
   * @returns the ready backend, or `null` when a quit cancelled the start.
   *   Any backend the start spawned is stopped by then.
   */
  async start(
    run: (hooks: Required<BackendStartHooks>) => Promise<ChildProcess>
  ): Promise<ChildProcess | null> {
    if (this.quitting) return null;
    const attempt = (async () => {
      let child: ChildProcess;
      try {
        child = await run(this.hooks);
      } catch (error) {
        // A quit stopped or cancelled it: not a start failure to report.
        if (this.quitting) return null;
        throw error;
      }
      this.starting.delete(child);
      if (this.quitting) {
        // It became ready as the quit began: stop it, do not hand it over.
        await this.stop(child);
        return null;
      }
      return child;
    })();
    this.inFlight.add(attempt);
    try {
      return await attempt;
    } finally {
      this.inFlight.delete(attempt);
    }
  }

  /**
   * Stop every backend: the running one, one being started, and one a start
   * produces before it notices the quit.
   *
   * @returns `true` once every one of them is confirmed stopped.
   */
  async quit(
    running: () => ChildProcess | null,
    { joinTimeoutMs = START_JOIN_TIMEOUT_MS }: { joinTimeoutMs?: number } = {}
  ): Promise<boolean> {
    this.cancelStarts();
    const stopping: Promise<boolean>[] = [];
    const stopVisible = () => {
      for (const child of this.starting) stopping.push(this.stop(child));
      const child = running();
      if (child) stopping.push(this.stop(child));
    };

    stopVisible();
    if (this.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined;
      const joined = await Promise.race([
        Promise.allSettled([...this.inFlight]).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), joinTimeoutMs);
        }),
      ]);
      clearTimeout(timer);
      if (!joined) {
        // Still preparing. It cannot spawn any more, so there is nothing
        // left of it to stop.
        log.warn('A backend start was still preparing when Eigent quit');
      }
    }
    stopVisible();
    return (await Promise.all(stopping)).every(Boolean);
  }
}
