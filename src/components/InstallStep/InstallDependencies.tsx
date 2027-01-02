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

import { OnboardingSteps } from '@/components/InstallStep/OnboardingSteps';
import { DsIcon } from '@/components/ui/ds-icon';
import { ProgressInstall } from '@/components/ui/progress-install';
import { cn } from '@/lib/utils';
import {
  startupProgressValue,
  type BackendStartupProgress,
} from '@/shared/backendStartupProgress';
import { useAuthStore } from '@/store/authStore';
import { useInstallationUI } from '@/store/installationStore';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { CheckCircle2 } from 'lucide-react';
import React from 'react';
import { useTranslation } from 'react-i18next';

/** How often the bar moves on while the backend gives no news. */
const STARTUP_TICK_MS = 250;

/** The current time, updated every `intervalMs` while `enabled`. */
function useNow(enabled: boolean, intervalMs: number): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs]);
  return now;
}

/** The step title and its detail line while the app waits for the backend. */
function useStartupStepText(
  startupProgress: BackendStartupProgress | null,
  now: number
): { title: string; detail: string | null } {
  const { t, i18n } = useTranslation();
  const formatCount = (value: number) =>
    new Intl.NumberFormat(i18n.language).format(value);

  switch (startupProgress?.step) {
    case 'copying-runtime':
    case 'copying-agent-tools': {
      const title =
        startupProgress.step === 'copying-runtime'
          ? t('layout.install-step-copying-runtime')
          : t('layout.install-step-copying-agent-tools');
      const { copiedFiles, totalFiles } = startupProgress;
      const detail =
        totalFiles && totalFiles > 0
          ? t('layout.install-step-copying-files', {
              copied: formatCount(copiedFiles ?? 0),
              total: formatCount(totalFiles),
            })
          : null;
      return { title, detail };
    }
    case 'starting-engine': {
      const seconds = Math.max(
        0,
        Math.floor((now - startupProgress.stepStartedAt) / 1000)
      );
      return {
        title: t('layout.install-step-starting-engine'),
        detail: t('layout.install-step-starting-engine-detail', { seconds }),
      };
    }
    default:
      return { title: t('layout.install-starting-up'), detail: null };
  }
}

export const InstallDependencies: React.FC = () => {
  const shouldReduceMotion = useReducedMotion();
  const { t } = useTranslation();
  const {
    progress,
    latestLog,
    isInstalling,
    installationState,
    startupProgress,
    waitStartedAt,
  } = useInstallationUI();
  const isWaitingBackend = installationState === 'waiting-backend';
  const now = useNow(isWaitingBackend, STARTUP_TICK_MS);
  const startupText = useStartupStepText(startupProgress, now);
  const {
    isFirstLaunch,
    onboardingCompleted,
    setOnboardingCompleted,
    setIsFirstLaunch,
  } = useAuthStore();

  // Show onboarding panel when it's first launch and user hasn't completed setup
  const showOnboarding = isFirstLaunch && !onboardingCompleted;

  const installDone =
    !isInstalling &&
    installationState !== 'waiting-backend' &&
    installationState !== 'idle';

  // While the backend starts, the bar follows its steps from where the
  // install left it, so it keeps moving instead of resting at one value.
  const waitingProgress = startupProgressValue(
    startupProgress,
    progress,
    now,
    waitStartedAt ?? now
  );
  const displayProgress = isInstalling
    ? progress
    : isWaitingBackend
      ? waitingProgress
      : 100;

  const handleOnboardingComplete = () => {
    setOnboardingCompleted(true);
    setIsFirstLaunch(false);
  };

  return (
    <div className="absolute inset-0 flex min-h-0 flex-row overflow-hidden px-1 pt-10 pb-1">
      <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-row gap-2 rounded-2xl bg-ds-neutral-default-default p-1">
        {/* ── Left: installation progress ───────────────────── */}
        <div
          className={cn(
            'flex flex-col px-6 py-8',
            showOnboarding ? 'w-1/3' : 'w-full'
          )}
        >
          <div className="flex w-full flex-col gap-4">
            <ProgressInstall
              value={displayProgress}
              working={isInstalling || isWaitingBackend}
              aria-label={t('layout.install-progress-label')}
              className="w-full"
            />

            <div className="flex w-full flex-row items-start justify-between gap-ds-control-gap">
              <div
                className="text-ds-text-base font-medium text-ds-ink-default-default"
                aria-live="polite"
              >
                {isInstalling
                  ? t('layout.install-system-installing')
                  : isWaitingBackend
                    ? startupText.title
                    : installDone
                      ? t('layout.install-ready')
                      : ''}
              </div>
              <div className="text-ds-text-base font-medium text-ds-ink-default-default tabular-nums">
                {Math.round(displayProgress ?? 0)}%
              </div>
            </div>

            {/* What the current step is doing */}
            {isWaitingBackend && startupText.detail ? (
              <div className="text-ds-text-base leading-normal font-normal text-ds-ink-muted-default tabular-nums">
                {startupText.detail}
              </div>
            ) : null}

            {/* Latest log line */}
            {latestLog?.data && (
              <div className="text-ds-text-base leading-normal font-normal text-ds-ink-muted-default">
                {latestLog.data}
              </div>
            )}

            {/* Done state */}
            <AnimatePresence initial={false}>
              {installDone && !isInstalling ? (
                <motion.div
                  key="install-complete"
                  initial={{
                    opacity: 0,
                    transform: shouldReduceMotion
                      ? 'scale(1) translateY(0px)'
                      : 'scale(0.95) translateY(4px)',
                  }}
                  animate={{
                    opacity: 1,
                    transform: 'scale(1) translateY(0px)',
                  }}
                  exit={{
                    opacity: 0,
                    transform: 'scale(1) translateY(0px)',
                    transition: {
                      duration: shouldReduceMotion ? 0.16 : 0.14,
                      ease: [0.23, 1, 0.32, 1],
                    },
                  }}
                  transition={{
                    duration: shouldReduceMotion ? 0.16 : 0.22,
                    ease: [0.23, 1, 0.32, 1],
                  }}
                  style={{ transformOrigin: 'left center' }}
                  className="flex items-center gap-2 text-ds-text-base font-medium text-ds-ink-muted-default"
                >
                  <DsIcon icon={CheckCircle2} className="text-green-500" />
                  {t('layout.install-complete')}
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        </div>

        {/* ── Right: onboarding steps (first launch only) ────── */}
        <AnimatePresence mode="popLayout">
          {showOnboarding ? (
            <motion.div
              key="onboarding-steps"
              initial={{
                opacity: 0,
                transform: shouldReduceMotion
                  ? 'translateX(0px)'
                  : 'translateX(12px)',
              }}
              animate={{ opacity: 1, transform: 'translateX(0px)' }}
              exit={{
                opacity: 0,
                transform: shouldReduceMotion
                  ? 'translateX(0px)'
                  : 'translateX(12px)',
                transition: {
                  duration: shouldReduceMotion ? 0.16 : 0.18,
                  ease: [0.23, 1, 0.32, 1],
                },
              }}
              transition={{
                duration: shouldReduceMotion ? 0.18 : 0.25,
                ease: [0.23, 1, 0.32, 1],
              }}
              className="h-full w-2/3 min-w-0 overflow-hidden"
            >
              <OnboardingSteps onComplete={handleOnboardingComplete} />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
};
