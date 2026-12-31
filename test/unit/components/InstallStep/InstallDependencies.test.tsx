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

import { InstallDependencies } from '@/components/InstallStep/InstallDependencies';
import type { BackendStartupProgress } from '@/shared/backendStartupProgress';
import { useInstallationStore } from '@/store/installationStore';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/store/authStore', () => {
  const state = {
    isFirstLaunch: false,
    onboardingCompleted: true,
    setOnboardingCompleted: vi.fn(),
    setIsFirstLaunch: vi.fn(),
  };
  return {
    useAuthStore: Object.assign(() => state, { getState: () => state }),
    getAuthStore: () => state,
  };
});

const percent = () =>
  Number(screen.getByText(/^\d+%$/).textContent?.replace('%', ''));

describe('InstallDependencies while the backend starts', () => {
  const now = new Date('2026-12-31T10:00:00Z').getTime();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    useInstallationStore.getState().reset();
    useInstallationStore.setState({
      state: 'waiting-backend',
      progress: 20,
      waitStartedAt: now,
      startupProgress: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    useInstallationStore.getState().reset();
  });

  const setStep = (progress: BackendStartupProgress) =>
    act(() => useInstallationStore.getState().setStartupProgress(progress));

  it('names each step and keeps the bar moving', () => {
    render(<InstallDependencies />);
    expect(
      screen.getByText('Starting up… First launch may take a minute.')
    ).toBeInTheDocument();
    expect(percent()).toBe(20);
    expect(screen.getByTestId('progress-install-sheen')).toBeInTheDocument();

    setStep({
      step: 'copying-runtime',
      copiedFiles: 12_377,
      totalFiles: 24_754,
      startedAt: now,
      stepStartedAt: now,
    });
    expect(
      screen.getByText("Setting up Eigent's Python runtime…")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Copied 12,377 of 24,754 files. This happens once for each new version.'
      )
    ).toBeInTheDocument();
    const copying = percent();
    expect(copying).toBeGreaterThan(20);

    setStep({
      step: 'starting-engine',
      startedAt: now,
      stepStartedAt: now + 20_000,
    });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText('Starting Eigent…')).toBeInTheDocument();
    expect(
      screen.getByText(/Loading Eigent's Python modules \(10 s\)/)
    ).toBeInTheDocument();
    expect(percent()).toBeGreaterThan(copying);
    expect(percent()).toBeLessThan(100);
  });
});
