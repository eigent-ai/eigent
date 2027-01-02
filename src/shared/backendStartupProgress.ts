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

/**
 * What the main process is doing while the backend starts, for the install
 * screen. On the first launch of a version this is about a minute: the bundled
 * Python runtime is copied to ~/.eigent, then Python compiles the backend's
 * modules as it imports them, and none of it had any sign on the screen.
 */

export const BACKEND_STARTUP_PROGRESS_CHANNEL = 'backend-startup-progress';
export const GET_BACKEND_STARTUP_PROGRESS_CHANNEL =
  'get-backend-startup-progress';

export type BackendStartupStep =
  /** Before anything slow starts, and on launches that copy nothing. */
  | 'preparing'
  /** Copying the backend's Python runtime to ~/.eigent/venvs. */
  | 'copying-runtime'
  /** Copying the agents' Python tools (terminal venv) to ~/.eigent/venvs. */
  | 'copying-agent-tools'
  /** The backend is spawned; waiting for its health check to pass. */
  | 'starting-engine';

export interface BackendStartupProgress {
  step: BackendStartupStep;
  /** Files copied so far, for the copying steps. */
  copiedFiles?: number;
  /** Files to copy, for the copying steps. */
  totalFiles?: number;
  /** When this backend start began (ms since the epoch, main-process clock). */
  startedAt: number;
  /** When the current step began. */
  stepStartedAt: number;
}

/** Highest value shown before the backend answers. */
export const STARTUP_PROGRESS_CEILING = 99;

/**
 * Share of the startup part of the bar that each step ends at. The engine
 * start gets half the bar: on a first launch it is the longest step, and it is
 * the only one on later launches.
 */
const STEP_RANGES: Record<BackendStartupStep, [number, number]> = {
  preparing: [0, 0.05],
  'copying-runtime': [0.05, 0.4],
  'copying-agent-tools': [0.4, 0.5],
  'starting-engine': [0.5, 1],
};

/** Time constant of the engine start's approach to the ceiling. */
const ENGINE_TIME_CONSTANT_MS = 25_000;
const PREPARING_TIME_CONSTANT_MS = 4_000;

function easeOverTime(elapsedMs: number, timeConstantMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  return 1 - Math.exp(-elapsedMs / timeConstantMs);
}

function copiedShare(progress: BackendStartupProgress): number {
  const { copiedFiles, totalFiles } = progress;
  if (!totalFiles || totalFiles <= 0 || !copiedFiles) return 0;
  return Math.min(1, Math.max(0, copiedFiles / totalFiles));
}

/**
 * The bar's value while the app waits for the backend, from `base` (the value
 * the bar had when the wait began) up to just below 100. The copying steps
 * move with the files copied; the other steps have no measure of their own, so
 * they approach the end of their range over time and never reach it.
 */
export function startupProgressValue(
  progress: BackendStartupProgress | null,
  base: number,
  now: number,
  waitStartedAt: number
): number {
  const start = Math.min(Math.max(base, 0), STARTUP_PROGRESS_CEILING);
  const span = STARTUP_PROGRESS_CEILING - start;

  let share: number;
  if (!progress) {
    const [from, to] = STEP_RANGES.preparing;
    share =
      from +
      (to - from) *
        easeOverTime(now - waitStartedAt, PREPARING_TIME_CONSTANT_MS);
  } else {
    const [from, to] = STEP_RANGES[progress.step];
    const elapsed = now - progress.stepStartedAt;
    const withinStep =
      progress.step === 'copying-runtime' ||
      progress.step === 'copying-agent-tools'
        ? copiedShare(progress)
        : easeOverTime(
            elapsed,
            progress.step === 'starting-engine'
              ? ENGINE_TIME_CONSTANT_MS
              : PREPARING_TIME_CONSTANT_MS
          );
    share = from + (to - from) * withinStep;
  }

  return start + span * share;
}
