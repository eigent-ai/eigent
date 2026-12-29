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

import {
  codexPlanName,
  codexUsagePeak,
  codexUsageSummary,
  codexUsageTone,
  codexUsageWindowName,
  formatCodexReset,
} from '@/lib/codexUsage';
import type { CodexUsage } from '@/types/codexSubscription';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

// Echoes the key and its values, so the tests read what the UI would ask for.
const t = ((key: string, values?: Record<string, unknown>) =>
  values
    ? `${key.replace('setting.codex.', '')}(${Object.values(values).join(',')})`
    : key.replace('setting.codex.', '')) as unknown as TFunction;

const usage = (
  primary: number | null,
  secondary: number | null
): CodexUsage => ({
  plan_type: 'plus',
  limit_reached: false,
  primary:
    primary === null
      ? null
      : { used_percent: primary, window_minutes: 300, resets_at: null },
  secondary:
    secondary === null
      ? null
      : { used_percent: secondary, window_minutes: 10080, resets_at: null },
  fetched_at: '2026-12-17T12:00:00Z',
});

describe('codexUsage', () => {
  it('names a window by its length', () => {
    expect(codexUsageWindowName(300, t)).toBe('window-hours(5)');
    expect(codexUsageWindowName(10080, t)).toBe('window-weekly');
    expect(codexUsageWindowName(2880, t)).toBe('window-days(2)');
    expect(codexUsageWindowName(45, t)).toBe('window-minutes(45)');
    expect(codexUsageWindowName(null, t)).toBe('window-unknown');
  });

  it('summarises each window on one line', () => {
    expect(codexUsageSummary(usage(23.4, 41), t)).toBe(
      'usage-window-percent(window-hours(5),23) · usage-window-percent(window-weekly,41)'
    );
    expect(codexUsageSummary(usage(null, 12), t)).toBe(
      'usage-window-percent(window-weekly,12)'
    );
    expect(codexUsageSummary(null, t)).toBeNull();
    expect(
      codexUsageSummary({ ...usage(null, null), limit_reached: true }, t)
    ).toBe('usage-limit-reached');
  });

  it('warns as the most used window fills up', () => {
    expect(codexUsagePeak(usage(23, 41))).toBe(41);
    expect(codexUsageTone(usage(23, 41))).toBe('neutral');
    expect(codexUsageTone(usage(85, 41))).toBe('warning');
    expect(codexUsageTone(usage(100, 41))).toBe('error');
    expect(codexUsageTone({ ...usage(10, 10), limit_reached: true })).toBe(
      'error'
    );
    expect(codexUsageTone(null)).toBe('neutral');
  });

  it('shows a reset today as a time and a later one with its weekday', () => {
    const now = new Date(2026, 11, 17, 9, 0);
    expect(
      formatCodexReset(
        new Date(2026, 11, 17, 14, 5).toISOString(),
        'en-US',
        now
      )
    ).toMatch(/^2:05\sPM$/u);
    expect(
      formatCodexReset(
        new Date(2026, 11, 19, 14, 5).toISOString(),
        'en-US',
        now
      )
    ).toMatch(/^Sat,?\s2:05\sPM$/u);
    expect(formatCodexReset(null, 'en-US', now)).toBeNull();
  });

  it('capitalises plan names', () => {
    expect(codexPlanName('plus')).toBe('Plus');
    expect(codexPlanName('team_business')).toBe('Team Business');
    expect(codexPlanName(null)).toBeNull();
  });
});
