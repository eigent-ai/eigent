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
  registerBrainConnection,
  resetBrainConnections,
} from '@/lib/connections/registry';
import {
  followActiveSpace,
  getSpaceConnectionId,
  listSpaceConnections,
  resetSpaceConnections,
  setSpaceConnection,
} from '@/lib/connections/spaceConnections';
import {
  getBrainConnectionGeneration,
  getCurrentConnectionId,
  LOCAL_CONNECTION_ID,
} from '@/store/connectionStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A stand-in for the Space store: the active Space and its subscribers. */
function spaces(initial: string | null) {
  let active = initial;
  const listeners = new Set<() => void>();
  return {
    source: {
      getActiveSpaceId: () => active,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    open(spaceId: string | null) {
      active = spaceId;
      listeners.forEach((listener) => listener());
    },
    subscribers: () => listeners.size,
  };
}

describe('the connection of a Space', () => {
  beforeEach(() => {
    resetSpaceConnections();
    resetBrainConnections();
    registerBrainConnection({
      id: 'office',
      endpoint: 'https://office.example',
      getAccessToken: () => 'office-token',
    });
  });

  afterEach(() => {
    resetSpaceConnections();
    resetBrainConnections();
  });

  it('is the Brain inside the app unless the Space names another', () => {
    expect(getSpaceConnectionId('space-a')).toBe(LOCAL_CONNECTION_ID);
    expect(getSpaceConnectionId(null)).toBe(LOCAL_CONNECTION_ID);

    setSpaceConnection('space-a', 'office');

    expect(getSpaceConnectionId('space-a')).toBe('office');
    expect(getSpaceConnectionId('space-b')).toBe(LOCAL_CONNECTION_ID);
    expect(listSpaceConnections()).toEqual({ 'space-a': 'office' });
  });

  it('is kept on this device across restarts', () => {
    setSpaceConnection('space-a', 'office');
    expect(
      JSON.parse(localStorage.getItem('eigent-space-connections') || '{}')
    ).toEqual({ version: 1, bySpace: { 'space-a': 'office' } });

    // A new start of the app reads it back.
    const stored = localStorage.getItem('eigent-space-connections')!;
    resetSpaceConnections();
    localStorage.setItem('eigent-space-connections', stored);
    expect(getSpaceConnectionId('space-a')).toBe('office');

    setSpaceConnection('space-a', null);
    expect(listSpaceConnections()).toEqual({});
    setSpaceConnection('space-a', LOCAL_CONNECTION_ID);
    expect(listSpaceConnections()).toEqual({});
  });

  it('ignores stored data that is not its own', () => {
    for (const stored of [
      'not json',
      '[]',
      '{"version":2,"bySpace":{"space-a":"office"}}',
      '{"version":1,"bySpace":{"space-a":7,"space-b":""}}',
    ]) {
      resetSpaceConnections();
      localStorage.setItem('eigent-space-connections', stored);
      expect(getSpaceConnectionId('space-a')).toBe(LOCAL_CONNECTION_ID);
      expect(listSpaceConnections()).toEqual({});
    }
  });
});

describe('the current connection', () => {
  beforeEach(() => {
    resetSpaceConnections();
    resetBrainConnections();
    registerBrainConnection({
      id: 'office',
      endpoint: 'https://office.example',
      getAccessToken: () => 'office-token',
    });
  });

  afterEach(() => {
    resetSpaceConnections();
    resetBrainConnections();
  });

  it('never moves while no Space names a connection', () => {
    const app = spaces('space-a');
    const onSwitch = vi.fn();
    const generation = getBrainConnectionGeneration();
    const stop = followActiveSpace(app.source, onSwitch);

    app.open('space-b');
    app.open(null);
    app.open('space-a');

    expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);
    expect(getBrainConnectionGeneration()).toBe(generation);
    expect(onSwitch).not.toHaveBeenCalled();
    stop();
  });

  it('follows the Space on screen', () => {
    setSpaceConnection('space-office', 'office');
    const app = spaces('space-local');
    const onSwitch = vi.fn();
    const stop = followActiveSpace(app.source, onSwitch);
    expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);

    app.open('space-office');
    expect(getCurrentConnectionId()).toBe('office');
    expect(onSwitch).toHaveBeenLastCalledWith('office');

    // Two Spaces on the same Brain: nothing to switch.
    setSpaceConnection('space-office-2', 'office');
    app.open('space-office-2');
    expect(onSwitch).toHaveBeenCalledTimes(1);

    app.open('space-local');
    expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);
    expect(onSwitch).toHaveBeenLastCalledWith(LOCAL_CONNECTION_ID);
    expect(onSwitch).toHaveBeenCalledTimes(2);
    stop();
  });

  it('starts on the connection of the Space that is already open', () => {
    setSpaceConnection('space-office', 'office');
    const stop = followActiveSpace(spaces('space-office').source);
    expect(getCurrentConnectionId()).toBe('office');
    stop();
  });

  it('moves at once when the open Space is given another connection', () => {
    const app = spaces('space-a');
    const stop = followActiveSpace(app.source);

    setSpaceConnection('space-a', 'office');
    expect(getCurrentConnectionId()).toBe('office');

    setSpaceConnection('space-a', null);
    expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);
    stop();
  });

  it('selects a connection that is not set up instead of another Brain', () => {
    setSpaceConnection('space-a', 'removed');
    const stop = followActiveSpace(spaces('space-a').source);

    // Requests for this Space now fail with a clear error (see the HTTP
    // tests); they are not sent to the Brain inside the app.
    expect(getCurrentConnectionId()).toBe('removed');
    stop();
  });

  it('stops following when asked', () => {
    setSpaceConnection('space-office', 'office');
    const app = spaces('space-local');
    const stop = followActiveSpace(app.source);

    stop();
    app.open('space-office');
    setSpaceConnection('space-local', 'office');

    expect(app.subscribers()).toBe(0);
    expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);
  });
});
