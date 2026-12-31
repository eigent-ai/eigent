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
  MAX_PROTOCOL_VERSION,
  MIN_PROTOCOL_VERSION,
  onBrainHealth,
  recordBrainHealth,
  resetBrainVersionChecks,
} from '@/lib/brainVersion';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
      brainId: null,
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
        brainId: null,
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

  it('remembers the last health answer of each connection', () => {
    const heard = vi.fn();
    const stop = onBrainHealth(heard);

    recordBrainHealth('local', { protocol_version: 1 });
    recordBrainHealth('office', {
      protocol_version: 2,
      brain_id: 'brain_office',
    });
    stop();
    recordBrainHealth('lab', { protocol_version: 1 });

    // One Brain that is too new says nothing about the others.
    expect(getBrainVersionCheck('local')?.mismatch).toBeNull();
    expect(getBrainVersionCheck('office')).toMatchObject({
      mismatch: 'newer',
      brainId: 'brain_office',
    });
    expect(getBrainVersionCheck('other')).toBeNull();
    expect(heard.mock.calls.map(([id]) => id)).toEqual(['local', 'office']);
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
