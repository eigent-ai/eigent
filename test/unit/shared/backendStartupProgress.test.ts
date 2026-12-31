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
  STARTUP_PROGRESS_CEILING,
  startupProgressValue,
  type BackendStartupProgress,
} from '@/shared/backendStartupProgress';
import { describe, expect, it } from 'vitest';

const T0 = 1_000_000;

const at = (
  step: BackendStartupProgress['step'],
  extra: Partial<BackendStartupProgress> = {}
): BackendStartupProgress => ({
  step,
  startedAt: T0,
  stepStartedAt: T0,
  ...extra,
});

describe('startupProgressValue', () => {
  it('starts where the bar was when the wait began', () => {
    expect(startupProgressValue(null, 20, T0, T0)).toBe(20);
    expect(startupProgressValue(at('preparing'), 90, T0, T0)).toBe(90);
  });

  it('moves with the files copied', () => {
    const value = (copiedFiles: number) =>
      startupProgressValue(
        at('copying-runtime', { copiedFiles, totalFiles: 1000 }),
        20,
        T0,
        T0
      );
    expect(value(0)).toBeLessThan(value(500));
    expect(value(500)).toBeLessThan(value(1000));
  });

  it('never goes back as the steps follow each other', () => {
    const values = [
      startupProgressValue(null, 20, T0 + 60_000, T0),
      startupProgressValue(at('preparing'), 20, T0 + 60_000, T0),
      startupProgressValue(
        at('copying-runtime', { copiedFiles: 0, totalFiles: 24_754 }),
        20,
        T0,
        T0
      ),
      startupProgressValue(
        at('copying-runtime', { copiedFiles: 24_754, totalFiles: 24_754 }),
        20,
        T0,
        T0
      ),
      startupProgressValue(
        at('copying-agent-tools', { copiedFiles: 0, totalFiles: 7_743 }),
        20,
        T0,
        T0
      ),
      startupProgressValue(
        at('copying-agent-tools', { copiedFiles: 7_743, totalFiles: 7_743 }),
        20,
        T0,
        T0
      ),
      startupProgressValue(at('starting-engine'), 20, T0, T0),
      startupProgressValue(at('starting-engine'), 20, T0 + 10_000, T0),
      startupProgressValue(at('starting-engine'), 20, T0 + 60_000, T0),
    ];
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]);
    }
  });

  it('keeps moving while the engine starts but stays below 100', () => {
    const later = (ms: number) =>
      startupProgressValue(at('starting-engine'), 20, T0 + ms, T0);
    expect(later(5_000)).toBeGreaterThan(later(0));
    expect(later(40_000)).toBeGreaterThan(later(5_000));
    expect(later(10 * 60_000)).toBeLessThanOrEqual(STARTUP_PROGRESS_CEILING);
    expect(Math.round(later(10 * 60_000))).toBeLessThan(100);
  });

  it('copes with a missing or empty count and a clock that runs back', () => {
    expect(
      startupProgressValue(at('copying-runtime'), 20, T0, T0)
    ).toBeGreaterThanOrEqual(20);
    expect(
      startupProgressValue(
        at('copying-runtime', { copiedFiles: 5, totalFiles: 0 }),
        20,
        T0,
        T0
      )
    ).toBeGreaterThanOrEqual(20);
    expect(
      startupProgressValue(at('starting-engine'), 20, T0 - 5_000, T0)
    ).toBeGreaterThanOrEqual(20);
    expect(startupProgressValue(null, 150, T0, T0)).toBe(
      STARTUP_PROGRESS_CEILING
    );
  });
});
