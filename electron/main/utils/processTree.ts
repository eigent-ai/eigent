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
import { ChildProcess, exec, spawn } from 'node:child_process';
import { TerminalProcessTree } from '../terminalProcessTree';

/**
 * Termination of the backend process tree, verified against actual exit.
 *
 * Both the startup-failure path and the app-quit path used to resolve as soon
 * as a signal had been *delivered*, and kill only the parent PID. Three
 * consequences, each of which leaves an orphaned backend holding its port:
 *
 * - `kill()` completing means the signal was sent, not that the process
 *   handled it. The backend's own `cleanup_resources()` drains execution
 *   services, the cloud sync worker and a WebSocket pool, which takes seconds.
 * - The `setTimeout(..., 1000)` that sends SIGKILL is dropped if the app exits
 *   first, which is exactly what happens during a quit.
 * - The backend spawns children. Signalling the parent PID alone leaves the
 *   workers running, and the workers are what hold the port. Some of them
 *   (terminal commands, workspace workers) start their own session, so a
 *   signal to the backend's process group does not reach them either.
 */

/** How long the processes get to exit on their own after SIGTERM. */
const GRACE_PERIOD_MS = 2000;

/** How long we then wait for SIGKILL to take effect before giving up. */
const FORCE_WAIT_MS = 3000;

/** How long `taskkill` itself may run before we stop waiting for it. */
const TASKKILL_TIMEOUT_MS = 5000;

/** How often the remaining processes are checked while waiting. */
const POLL_INTERVAL_MS = 100;

/** Whether a process with this id currently exists. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists but belongs to another user, which still counts
    // as alive: we have not managed to stop it.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Wait until the child reports it has exited, or the timeout elapses.
 *
 * The listener is attached before anything else touches the emitter, because
 * the previous implementation called `removeAllListeners()` first and thereby
 * discarded the only event that reports real termination.
 */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (exited: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('close', onClose);
      child.off('exit', onClose);
      child.off('error', onClose);
      resolve(exited);
    };

    const onClose = () => finish(true);

    child.once('close', onClose);
    child.once('exit', onClose);
    // A spawn failure is not a running process either.
    child.once('error', onClose);

    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/**
 * Stop a process and its children, and confirm they actually stopped.
 *
 * @returns `true` once the process and every child it was seen to start are
 *   gone, `false` if any is still running after the force window or could not
 *   be checked. A `false` is worth logging: the caller may be about to exit
 *   with the port still held.
 */
export async function terminateProcessTree(
  child: ChildProcess | null | undefined,
  { gracePeriodMs = GRACE_PERIOD_MS }: { gracePeriodMs?: number } = {}
): Promise<boolean> {
  const pid = child?.pid;
  if (!pid) return true;

  if (process.platform === 'win32') {
    return terminateWindowsTree(child, pid, gracePeriodMs);
  }

  // The leader is already gone, but the workers it started may still run
  // in its process group and hold the port.
  if (hasExited(child) || !isAlive(pid)) {
    return reapProcessGroup(pid, { gracePeriodMs });
  }

  const tree = new BackendTree(child, pid);
  try {
    await tree.signal('SIGTERM');
    if (await tree.waitUntilStopped(gracePeriodMs)) {
      log.info(`Backend process ${pid} and its children exited after SIGTERM`);
      return tree.verified;
    }

    log.warn(
      `Backend process ${pid} or its children ignored SIGTERM, sending SIGKILL`
    );
    await tree.signal('SIGKILL');
    if (await tree.waitUntilStopped(FORCE_WAIT_MS)) {
      log.info(`Backend process ${pid} and its children exited after SIGKILL`);
      return tree.verified;
    }
  } finally {
    tree.dispose();
  }

  log.error(
    `Backend process ${pid} or one of its children is still alive ` +
      `${FORCE_WAIT_MS}ms after SIGKILL; its port may stay held after exit`
  );
  return false;
}

/**
 * The backend, its process group and every descendant it was seen to start.
 *
 * Descendants are recorded with their birth identity before the first signal
 * and kept after their parent exits, so a worker that started its own session
 * and was reparented is still signalled and still waited for, and a reused
 * pid is never signalled.
 */
class BackendTree {
  private descendants: TerminalProcessTree | null = null;
  private leaderExited: boolean;
  private inspectable = true;
  private readonly onExit = () => {
    this.leaderExited = true;
  };

  constructor(
    private readonly child: ChildProcess,
    private readonly pid: number
  ) {
    this.leaderExited = hasExited(child);
    child.once('exit', this.onExit);
    child.once('close', this.onExit);
    try {
      this.descendants = new TerminalProcessTree(pid);
    } catch (error) {
      this.lose(error);
    }
  }

  /** Whether every process could be checked, not just the group. */
  get verified(): boolean {
    return this.inspectable;
  }

  async signal(signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
    // Descendants first: listing them before the group is signalled keeps
    // the leader alive while its children are recorded.
    if (this.descendants) {
      try {
        await this.descendants.signal(signal);
      } catch (error) {
        this.lose(error);
      }
    }
    // Negative pid targets the process group, so same-group workers die
    // with the parent. Fall back to the bare pid when the child was not made
    // a group leader, which is what happens if spawning used the shell.
    signalGroup(this.pid, signal);
  }

  async waitUntilStopped(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (await this.isRunning()) {
      if (Date.now() >= deadline) return false;
      await delay(POLL_INTERVAL_MS);
    }
    return true;
  }

  dispose(): void {
    this.child.off('exit', this.onExit);
    this.child.off('close', this.onExit);
  }

  private async isRunning(): Promise<boolean> {
    if (!this.leaderExited || isGroupAlive(this.pid)) return true;
    if (!this.descendants) return false;
    try {
      return await this.descendants.isRunning();
    } catch (error) {
      this.lose(error);
      return false;
    }
  }

  /** Continue with the process group alone, and report the result unverified. */
  private lose(error: unknown): void {
    if (this.inspectable) {
      log.warn(
        `Cannot list the child processes of backend ${this.pid}; only its ` +
          `process group is stopped: ${(error as Error)?.message ?? error}`
      );
    }
    this.inspectable = false;
    this.descendants = null;
  }
}

type TaskkillResult = 'killed' | 'not_found' | 'failed' | 'timed_out';

/**
 * Force-stop a process tree with `taskkill /T /F`, waiting at most
 * `timeoutMs` for the utility itself.
 */
function runTaskkill(
  pid: number,
  timeoutMs = TASKKILL_TIMEOUT_MS
): Promise<TaskkillResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: TaskkillResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    let killer: ChildProcess;
    try {
      killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
      });
    } catch {
      finish('failed');
      return;
    }
    timer = setTimeout(() => {
      try {
        killer.kill();
      } catch {
        // Already gone.
      }
      finish('timed_out');
    }, timeoutMs);
    killer.once('error', () => finish('failed'));
    killer.once('close', (code: number | null) => {
      // taskkill exits 128 when the process does not exist.
      if (code === 0) finish('killed');
      else if (code === 128) finish('not_found');
      else finish('failed');
    });
  });
}

/**
 * Windows has no process groups here: `taskkill /T` walks the tree, and only
 * from a leader that is still running.
 */
async function terminateWindowsTree(
  child: ChildProcess,
  pid: number,
  gracePeriodMs: number
): Promise<boolean> {
  if (hasExited(child) || !isAlive(pid)) {
    // Nothing can list the children of a process that is gone.
    log.warn(
      `Backend process ${pid} already exited; its child processes could ` +
        `not be checked`
    );
    return false;
  }

  const exited = waitForExit(child, gracePeriodMs + FORCE_WAIT_MS);
  const result = await runTaskkill(pid);
  if (result !== 'killed') {
    log.warn(`taskkill for backend process ${pid} ended with: ${result}`);
  }
  if (!(await exited)) {
    log.error(
      `Backend process ${pid} is still alive after taskkill; its port may ` +
        `stay held after exit`
    );
    return false;
  }
  // The children are known to be gone only if taskkill walked the tree.
  return result === 'killed';
}

/** Whether any process is left in the group this pid led. */
function isGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Wait until the group is empty, or the timeout elapses. */
async function waitForGroupExit(
  pid: number,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isGroupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
  return true;
}

/** Send a signal to the group only; its leader's pid may be reused. */
function signalGroupOnly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: the group is already empty.
  }
}

/**
 * Stop what is left of a process group after its leader exited.
 *
 * Children that started their own session cannot be found once the leader
 * is gone: their parent link now points elsewhere.
 */
async function reapProcessGroup(
  pid: number,
  { gracePeriodMs }: { gracePeriodMs: number }
): Promise<boolean> {
  if (!isGroupAlive(pid)) return true;

  signalGroupOnly(pid, 'SIGTERM');
  if (await waitForGroupExit(pid, gracePeriodMs)) return true;

  log.warn(`Backend process group ${pid} outlived its leader, sending SIGKILL`);
  signalGroupOnly(pid, 'SIGKILL');
  if (await waitForGroupExit(pid, FORCE_WAIT_MS)) return true;

  log.error(
    `Backend process group ${pid} is still alive ${FORCE_WAIT_MS}ms after ` +
      `SIGKILL; its port may stay held after exit`
  );
  return false;
}

/** Signal a process group, falling back to the process itself. */
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (groupError) {
    const code = (groupError as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return;
    try {
      process.kill(pid, signal);
    } catch (processError) {
      log.error(
        `Failed to send ${signal} to ${pid}:`,
        (processError as Error).message
      );
    }
  }
}

/** Remove the non-essential listeners a long-lived child accumulates. */
export function releaseChildListeners(child: ChildProcess): void {
  // `close`/`exit`/`error` are deliberately kept: they are how termination is
  // observed, and dropping them is what made the old cleanup unverifiable.
  for (const event of ['stdout', 'stderr'] as const) {
    child.removeAllListeners(event);
  }
}

/** Wait for a child to exit without signalling it. */
export { delay, waitForExit };

/** Re-exported for callers that only need a one-shot spawn wrapper. */
export { exec };
