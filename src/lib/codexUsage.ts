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

import type { CodexUsage, CodexUsageWindow } from '@/types/codexSubscription';
import type { TFunction } from 'i18next';

export type CodexUsageTone = 'neutral' | 'warning' | 'error';

const WARNING_PERCENT = 80;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/** The plan's rate-limit windows that the server reported, short one first. */
export function codexUsageWindows(
  usage: CodexUsage | null | undefined
): CodexUsageWindow[] {
  return usage
    ? [usage.primary, usage.secondary].filter(
        (window): window is CodexUsageWindow => Boolean(window)
      )
    : [];
}

/** The most used window's percentage, which is what limits the next run. */
export function codexUsagePeak(
  usage: CodexUsage | null | undefined
): number | null {
  const windows = codexUsageWindows(usage);
  if (!windows.length) return usage?.limit_reached ? 100 : null;
  return Math.round(Math.max(...windows.map((window) => window.used_percent)));
}

export function codexUsagePercentTone(percent: number): CodexUsageTone {
  if (percent >= 100) return 'error';
  if (percent >= WARNING_PERCENT) return 'warning';
  return 'neutral';
}

export function codexUsageTone(
  usage: CodexUsage | null | undefined
): CodexUsageTone {
  if (usage?.limit_reached) return 'error';
  const peak = codexUsagePeak(usage);
  return peak === null ? 'neutral' : codexUsagePercentTone(peak);
}

/** "5-hour", "Weekly": the name of a window, from its length. */
export function codexUsageWindowName(
  minutes: number | null,
  t: TFunction
): string {
  if (minutes === MINUTES_PER_WEEK) return t('setting.codex.window-weekly');
  if (minutes && minutes % MINUTES_PER_DAY === 0)
    return t('setting.codex.window-days', { count: minutes / MINUTES_PER_DAY });
  if (minutes && minutes % MINUTES_PER_HOUR === 0)
    return t('setting.codex.window-hours', {
      count: minutes / MINUTES_PER_HOUR,
    });
  if (minutes) return t('setting.codex.window-minutes', { count: minutes });
  return t('setting.codex.window-unknown');
}

/** A reset time: the clock time today, else the weekday and time. */
export function formatCodexReset(
  resetsAt: string | null,
  locale?: string,
  now = new Date()
): string | null {
  if (!resetsAt) return null;
  const date = new Date(resetsAt);
  if (Number.isNaN(date.getTime())) return null;
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: 'numeric', minute: '2-digit' }
      : { weekday: 'short', hour: 'numeric', minute: '2-digit' }
  ).format(date);
}

/** "plus" → "Plus". Plan names come from ChatGPT and are shown as given. */
export function codexPlanName(plan: string | null | undefined): string | null {
  if (!plan) return null;
  return plan
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** One line for a model row or menu: "5-hour 23% · Weekly 41%". */
export function codexUsageSummary(
  usage: CodexUsage | null | undefined,
  t: TFunction
): string | null {
  if (!usage) return null;
  if (usage.limit_reached && !codexUsageWindows(usage).length)
    return t('setting.codex.usage-limit-reached');
  const parts = codexUsageWindows(usage).map((window) =>
    t('setting.codex.usage-window-percent', {
      window: codexUsageWindowName(window.window_minutes, t),
      percent: Math.round(window.used_percent),
    })
  );
  return parts.length ? parts.join(' · ') : null;
}
