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

import { createHost } from '@/host';
import {
  recordAppLaunchFailed,
  recordOnboardingStepCompleted,
} from '@/lib/events/appEvents';
import type { BackendStartupProgress } from '@/shared/backendStartupProgress';
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';

// Define all possible installation states
export type InstallationState =
  | 'idle'
  | 'checking-permissions'
  | 'showing-carousel'
  | 'installing'
  | 'waiting-backend' // New state: tools installed, waiting for backend to be ready
  | 'error'
  | 'completed';

// Installation log entry
export interface InstallationLog {
  type: 'stdout' | 'stderr';
  data: string;
  timestamp: Date;
}

// Installation store state
interface InstallationStoreState {
  // Core state
  state: InstallationState;
  progress: number;
  logs: InstallationLog[];
  error?: string;
  backendError?: string; // Separate error for backend startup failures
  isVisible: boolean;
  isBackendReady: boolean; // Non-persisted, defaults to false on each app launch
  backendReadyRevision: number; // Advances for every readiness confirmation, including true → true
  needsBackendRestart: boolean; // Flag to indicate backend is restarting after logout
  /** What the backend start is doing, from the main process. */
  startupProgress: BackendStartupProgress | null;
  /** When the current wait for the backend began (ms since the epoch). */
  waitStartedAt: number | null;

  // Actions
  startInstallation: () => void;
  addLog: (log: InstallationLog) => void;
  setSuccess: () => void;
  setError: (error: string) => void;
  setBackendError: (error: string) => void;
  setWaitingBackend: () => void;
  setNeedsBackendRestart: (needs: boolean) => void;
  setStartupProgress: (progress: BackendStartupProgress | null) => void;
  retryInstallation: () => void;
  retryBackend: () => Promise<void>;
  completeSetup: () => void;
  updateProgress: (progress: number) => void;
  setVisible: (visible: boolean) => void;
  reset: () => void;

  // Async actions
  performInstallation: () => Promise<void>;
  exportLog: () => Promise<void>;
}

// Initial state
const initialState = {
  state: 'idle' as InstallationState,
  progress: 20,
  logs: [] as InstallationLog[],
  error: undefined,
  backendError: undefined,
  isVisible: false,
  isBackendReady: false,
  backendReadyRevision: 0,
  needsBackendRestart: false,
  startupProgress: null as BackendStartupProgress | null,
  waitStartedAt: null as number | null,
};

const getElectronAPI = () => createHost().electronAPI;

// Create the installation store
export const useInstallationStore = create<InstallationStoreState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    ...initialState,

    // Basic actions
    startInstallation: () =>
      set({
        state: 'installing',
        progress: 20,
        logs: [],
        error: undefined,
        isBackendReady: false,
        isVisible: true,
      }),

    addLog: (log: InstallationLog) =>
      set((state) => {
        const newProgress = Math.min(state.progress + 5, 90);
        return {
          logs: [...state.logs, log],
          progress: newProgress,
        };
      }),

    setSuccess: () =>
      set((state) => ({
        state: 'completed',
        progress: 100,
        isBackendReady: true,
        backendReadyRevision: state.backendReadyRevision + 1,
        startupProgress: null,
        waitStartedAt: null,
      })),

    setError: (error: string) =>
      set((state) => ({
        state: 'error',
        error,
        logs: [
          ...state.logs,
          {
            type: 'stderr',
            data: error,
            timestamp: new Date(),
          },
        ],
      })),

    // The bar continues from where it is: on most launches nothing was
    // installed, and waiting for the backend is the whole wait. The install
    // screen moves it on from here with the backend's startup steps.
    setWaitingBackend: () =>
      set((state) => ({
        state: 'waiting-backend',
        progress:
          state.progress >= 100 ? initialState.progress : state.progress,
        isBackendReady: false,
        isVisible: true,
        waitStartedAt:
          state.state === 'waiting-backend' && state.waitStartedAt !== null
            ? state.waitStartedAt
            : Date.now(),
      })),

    setStartupProgress: (startupProgress: BackendStartupProgress | null) =>
      set({ startupProgress }),

    setNeedsBackendRestart: (needs: boolean) =>
      set({
        needsBackendRestart: needs,
      }),

    setBackendError: (error: string) =>
      set({
        backendError: error,
        state: 'error',
        isBackendReady: false,
      }),

    retryInstallation: () => {
      set({
        ...initialState,
        isVisible: true,
        state: 'installing',
      });
      get().performInstallation();
    },

    retryBackend: async () => {
      try {
        const electronAPI = getElectronAPI();
        // Clear backend error and go back to waiting-backend state
        set({
          backendError: undefined,
          state: 'waiting-backend',
          // The restart goes through the startup steps again.
          progress: initialState.progress,
          isBackendReady: false,
          startupProgress: null,
          waitStartedAt: Date.now(),
        });

        // Call restart-backend via electronAPI
        const result = await electronAPI?.restartBackend();

        if (!result?.success) {
          set({
            backendError: result.error || 'Failed to restart backend',
            state: 'error',
            isBackendReady: false,
          });
        }
      } catch (error) {
        set({
          backendError:
            error instanceof Error ? error.message : 'Unknown error',
          state: 'error',
          isBackendReady: false,
        });
      }
    },

    completeSetup: () =>
      set({
        state: 'completed',
        isVisible: false,
      }),

    updateProgress: (progress: number) => set({ progress }),

    setVisible: (visible: boolean) => set({ isVisible: visible }),

    reset: () => set(initialState),

    // Async actions
    performInstallation: async () => {
      const { startInstallation, setWaitingBackend, setError } = get();

      try {
        startInstallation();
        const electronAPI = getElectronAPI();
        const result = await electronAPI?.checkAndInstallDepsOnUpdate();

        if (result?.success) {
          // Keep waiting state until useInstallationSetup confirms backend readiness.
          setWaitingBackend();
        } else {
          setError('Installation failed');
        }
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Unknown error');
      }
    },

    exportLog: async () => {
      const electronAPI = getElectronAPI();
      if (!electronAPI?.exportLog) return;
      try {
        const response = await electronAPI.exportLog();

        if (!response.success) {
          alert('Export cancelled: ' + response.error);
          return;
        }

        if (response.savedPath) {
          window.location.href =
            'https://github.com/eigent-ai/eigent/issues/new/choose';
          alert('Log saved: ' + response.savedPath);
        }
      } catch (e: any) {
        alert('Export error: ' + e.message);
      }
    },
  }))
);

/**
 * Resolve when the single renderer-side backend readiness authority reports
 * that the local Brain can accept durable work.
 *
 * This intentionally has no wall-clock timeout. A slow local startup must not
 * turn into a permanently skipped reconciliation, and callers must not create
 * competing /health polling loops. The post-subscribe state check closes the
 * race where readiness changes between the initial read and subscription.
 */
export const waitForBackendReadiness = (): Promise<void> => {
  if (useInstallationStore.getState().isBackendReady) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: () => void = () => undefined;
    const resolveOnce = () => {
      if (settled) return;
      settled = true;
      unsubscribe();
      resolve();
    };

    unsubscribe = useInstallationStore.subscribe(
      (state) => state.isBackendReady,
      (isBackendReady) => {
        if (isBackendReady) resolveOnce();
      }
    );

    if (useInstallationStore.getState().isBackendReady) {
      resolveOnce();
    }
  });
};

// Analytics: one subscription tracks the install/setup lifecycle so we don't
// have to instrument every individual setter. Progress phases feed the
// onboarding funnel; an `error` phase is also reported as `app_launch_failed`.
useInstallationStore.subscribe(
  (s) => s.state,
  (state, prevState) => {
    if (state === prevState || state === 'idle') return;
    if (state === 'error') {
      recordAppLaunchFailed('install_error');
      return;
    }
    recordOnboardingStepCompleted({
      step_id: `install:${state}`,
      phase: 'installation',
    });
  }
);

// Computed selectors
export const useLatestLog = () =>
  useInstallationStore((state) => state.logs[state.logs.length - 1]);

export const useInstallationActions = () =>
  useInstallationStore((state) => ({
    startInstallation: state.startInstallation,
    retryInstallation: state.retryInstallation,
    completeSetup: state.completeSetup,
    performInstallation: state.performInstallation,
    exportLog: state.exportLog,
  }));

// Combined hook for components that need multiple pieces of state
export const useInstallationStatus = () => {
  const state = useInstallationStore((state) => state.state);
  const isVisible = useInstallationStore((state) => state.isVisible);

  return {
    isInstalling: state === 'installing',
    installationState: state,
    shouldShowInstallScreen: isVisible && state !== 'completed',
    isInstallationComplete: state === 'completed',
    canRetry: state === 'error',
  };
};

// Hook for the main installation UI component
export const useInstallationUI = () => {
  const state = useInstallationStore((state) => state.state);
  const progress = useInstallationStore((state) => state.progress);
  const logs = useInstallationStore((state) => state.logs);
  const error = useInstallationStore((state) => state.error);
  const backendError = useInstallationStore((state) => state.backendError);
  const isVisible = useInstallationStore((state) => state.isVisible);
  const isBackendReady = useInstallationStore((state) => state.isBackendReady);
  const performInstallation = useInstallationStore(
    (state) => state.performInstallation
  );
  const retryInstallation = useInstallationStore(
    (state) => state.retryInstallation
  );
  const retryBackend = useInstallationStore((state) => state.retryBackend);
  const exportLog = useInstallationStore((state) => state.exportLog);
  const startupProgress = useInstallationStore(
    (state) => state.startupProgress
  );
  const waitStartedAt = useInstallationStore((state) => state.waitStartedAt);

  return {
    installationState: state,
    progress,
    startupProgress,
    waitStartedAt,
    latestLog: logs[logs.length - 1],
    error,
    backendError,
    isInstalling: state === 'installing',
    isBackendReady,
    shouldShowInstallScreen: isVisible && state !== 'completed',
    canRetry: state === 'error',
    performInstallation,
    retryInstallation,
    retryBackend,
    exportLog,
  };
};
