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
  brainVersionMismatchMessage,
  checkBrainVersion,
  getBrainVersionCheck,
  latestBrainVersionCheck,
  MAX_PROTOCOL_VERSION,
  MIN_PROTOCOL_VERSION,
  recordBrainHealth,
  resetBrainVersionChecks,
} from '@/lib/brainVersion';
import { beforeEach, describe, expect, it } from 'vitest';

describe('brain version check', () => {
  beforeEach(() => resetBrainVersionChecks());

  it('accepts a Brain that speaks a protocol version this app knows', () => {
    expect(
      checkBrainVersion({
        status: 'ok',
        service: 'eigent',
        version: '1.2.3',
        protocol_version: MAX_PROTOCOL_VERSION,
      })
    ).toEqual({
      mismatch: null,
      version: '1.2.3',
      protocolVersion: MAX_PROTOCOL_VERSION,
    });
  });

  it('treats a health answer without versions as protocol version 1', () => {
    for (const health of [
      { status: 'ok', service: 'eigent' },
      null,
      'ok',
      { protocol_version: '2' },
    ]) {
      expect(checkBrainVersion(health)).toEqual({
        mismatch: null,
        version: null,
        protocolVersion: 1,
      });
    }
  });

  it('names which side is too old', () => {
    expect(
      checkBrainVersion({ protocol_version: MAX_PROTOCOL_VERSION + 1 }).mismatch
    ).toBe('newer');
    expect(
      checkBrainVersion({ protocol_version: MIN_PROTOCOL_VERSION - 1 }).mismatch
    ).toBe('older');
  });

  it('does not show an unknown version as a version', () => {
    expect(checkBrainVersion({ version: 'unknown' }).version).toBeNull();
  });

  it('remembers the last health answer of each address', () => {
    expect(latestBrainVersionCheck()).toBeNull();

    recordBrainHealth('http://localhost:5001', { protocol_version: 1 });
    recordBrainHealth('https://brain.example', { protocol_version: 2 });

    expect(getBrainVersionCheck('http://localhost:5001')?.mismatch).toBeNull();
    expect(getBrainVersionCheck('https://brain.example')?.mismatch).toBe(
      'newer'
    );
    expect(getBrainVersionCheck('http://other')).toBeNull();
    expect(latestBrainVersionCheck()?.mismatch).toBe('newer');
  });

  it('says in plain words what to update', () => {
    expect(brainVersionMismatchMessage(null)).toBeNull();
    expect(
      brainVersionMismatchMessage(checkBrainVersion({ protocol_version: 1 }))
    ).toBeNull();
    expect(
      brainVersionMismatchMessage(checkBrainVersion({ protocol_version: 2 }))
    ).toContain('Update this app');
    expect(
      brainVersionMismatchMessage(checkBrainVersion({ protocol_version: 0 }))
    ).toContain('Update that Eigent');
  });
});
