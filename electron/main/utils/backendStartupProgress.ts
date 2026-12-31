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

import type {
  BackendStartupProgress,
  BackendStartupStep,
} from '../../../src/shared/backendStartupProgress';

type Listener = (progress: BackendStartupProgress | null) => void;

/** At most this often for file counts; a step change is sent at once. */
const COPY_UPDATE_INTERVAL_MS = 150;

/**
 * The step a backend start is on, for the install screen. The window can open
 * after a start began, so the latest value is kept for it to ask for.
 */
export class BackendStartupProgressTracker {
  private current: BackendStartupProgress | null = null;
  private readonly listeners = new Set<Listener>();
  private lastCopyEmit = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** The latest progress, or null when no start is under way. */
  get(): BackendStartupProgress | null {
    return this.current;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A backend start begins. */
  begin(): void {
    const now = this.now();
    this.set({ step: 'preparing', startedAt: now, stepStartedAt: now });
  }

  /** Moves to `step`, unless the start is already on it. */
  step(step: BackendStartupStep): void {
    if (!this.current || this.current.step === step) return;
    this.set({
      step,
      startedAt: this.current.startedAt,
      stepStartedAt: this.now(),
    });
  }

  /** Files copied by a copying step. Throttled, except the first and last. */
  copied(
    step: Extract<
      BackendStartupStep,
      'copying-runtime' | 'copying-agent-tools'
    >,
    copiedFiles: number,
    totalFiles: number
  ): void {
    if (!this.current) return;
    const now = this.now();
    const isNewStep = this.current.step !== step;
    const isLast = copiedFiles >= totalFiles;
    if (
      !isNewStep &&
      !isLast &&
      now - this.lastCopyEmit < COPY_UPDATE_INTERVAL_MS
    ) {
      return;
    }
    this.lastCopyEmit = now;
    this.set({
      step,
      copiedFiles,
      totalFiles,
      startedAt: this.current.startedAt,
      stepStartedAt: isNewStep ? now : this.current.stepStartedAt,
    });
  }

  /** The start ended, either way. */
  end(): void {
    if (!this.current) return;
    this.current = null;
    this.emit();
  }

  private set(progress: BackendStartupProgress): void {
    this.current = progress;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.current);
  }
}

export const backendStartupProgress = new BackendStartupProgressTracker();
