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

import { recordBrainHealth, resetBrainVersionChecks } from '@/lib/brainVersion';
import {
  followBrainIdentities,
  refreshBrainIdentities,
  resetBrainIdentities,
  useConnectionStatusStore,
} from '@/lib/connections/identity';
import {
  registerBrainConnection,
  resetBrainConnections,
  unregisterBrainConnection,
} from '@/lib/connections/registry';
import {
  rememberRequestOwner,
  rememberRun,
  resetRequestOwners,
} from '@/lib/connections/requestOwners';
import {
  connectionForRequest,
  connectionForSpace,
  waitForConnections,
} from '@/lib/connections/routing';
import { resolveSpaceHome, useSpaceHomeStore } from '@/lib/spaceHome';
import { LOCAL_CONNECTION_ID } from '@/store/connectionStore';
import { useSpaceStore, type Space } from '@/store/spaceStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ health: vi.fn() }));
vi.mock('@/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/http')>()),
  checkBackendHealth: mocks.health,
}));

const HERE = { id: 'desk_here', name: 'Studio iMac', platform: 'darwin' };

const space = (id: string, homeId: string | null): Space => ({
  id,
  name: id,
  sourceType: 'blank',
  rootPath: null,
  status: 'active',
  schemaVersion: 2,
  createdAt: 1,
  updatedAt: 1,
  metadata: homeId ? { homeDevice: { id: homeId, name: 'Office' } } : {},
});

const office = (endpoint = 'https://office.example') =>
  registerBrainConnection({
    id: 'office',
    name: 'Office server',
    endpoint,
    getAccessToken: () => 'office-token',
  });

/** The Brain at each connection answers with this id; none when it is off. */
function answers(brains: Record<string, string | null>) {
  mocks.health.mockImplementation(async (connectionId: string) => {
    if (!(connectionId in brains)) return false;
    recordBrainHealth(connectionId, {
      protocol_version: 1,
      ...(brains[connectionId] ? { brain_id: brains[connectionId] } : {}),
    });
    return true;
  });
}

describe('which connection a request goes to', () => {
  let stop: () => void;

  beforeEach(() => {
    resetBrainIdentities();
    resetBrainConnections();
    resetRequestOwners();
    resetBrainVersionChecks();
    mocks.health.mockReset();
    useSpaceHomeStore.setState({ device: HERE, usedElsewhere: {}, brains: {} });
    useSpaceStore.setState({
      spaces: {
        here: space('here', HERE.id),
        fresh: space('fresh', null),
        there: space('there', 'brain_office'),
        away: space('away', 'desk_other'),
      },
      projectsBySpaceId: {
        here: {
          'p-here': { id: 'p-here', spaceId: 'here', name: 'a' } as never,
        },
        there: {
          'p-there': { id: 'p-there', spaceId: 'there', name: 'b' } as never,
        },
      },
      projectIdIndex: { 'p-here': 'here', 'p-there': 'there' },
    });
    stop = followBrainIdentities();
  });

  afterEach(() => {
    stop();
    resetBrainIdentities();
    resetBrainConnections();
    resetRequestOwners();
  });

  it('is always this computer when no connection is set up', () => {
    for (const path of ['/runs/r1', '/chat/p-there', '/settings']) {
      expect(connectionForRequest(path)).toBe(LOCAL_CONNECTION_ID);
    }
  });

  it('follows the home of the Space, not the screen', async () => {
    office();
    answers({ office: 'brain_office' });
    await refreshBrainIdentities();
    rememberRun('run-there', 'p-there');
    rememberRun('run-here', 'p-here');
    rememberRequestOwner('approval-1', { projectId: 'p-there' });
    // A Space of this computer is on screen all along.
    useSpaceStore.setState({ activeSpaceId: 'here' });

    for (const [path, data] of [
      ['/chat/p-there'],
      ['/chat/p-there/human-reply', { reply: 'yes' }],
      ['/chat', { space_id: 'there', project_id: 'new' }],
      ['/task/p-there/add-agent'],
      ['/runs/run-there/stream?after_sequence=3'],
      ['/runs/run-there/cancel', { request_id: 'x' }],
      ['/runs?project_id=p-there'],
      ['/projects/p-there/runs'],
      ['/files?space_id=there'],
      ['/files?project_id=p-there&email=a%40b.c'],
      ['/spaces/there/control-policy'],
      ['/workspace/bind', { space_id: 'there' }],
      ['/memory/scopes/space/there'],
      ['/memory/scopes/project/p-there'],
    ] as [string, unknown?][]) {
      expect([path, connectionForRequest(path, data)]).toEqual([
        path,
        'office',
      ]);
    }
    for (const [path, data] of [
      ['/chat/p-here'],
      ['/runs/run-here/cancel'],
      ['/runs/unknown'],
      ['/chat', { space_id: 'fresh' }],
      ['/files?space_id=away'],
      ['/spaces/here/control-policy'],
    ] as [string, unknown?][]) {
      expect([path, connectionForRequest(path, data)]).toEqual([
        path,
        LOCAL_CONNECTION_ID,
      ]);
    }
  });

  it('keeps Settings, connectors and Remote Control on this computer', async () => {
    office();
    answers({ office: 'brain_office' });
    await refreshBrainIdentities();

    for (const path of [
      '/settings/models',
      '/mcp/servers',
      '/skills',
      '/browser/cookies',
      '/device-settings/model-providers',
      '/remote-control/commands/inbox?space_id=there',
      '/follow-ups?project_id=p-there',
      '/health',
      'https://account.example/spaces/there',
    ]) {
      expect([path, connectionForRequest(path, { space_id: 'there' })]).toEqual(
        [path, LOCAL_CONNECTION_ID]
      );
    }
  });

  it('stops using a connection that was removed', async () => {
    office();
    answers({ office: 'brain_office' });
    await refreshBrainIdentities();
    expect(connectionForSpace('there')).toBe('office');

    // Taken out of connections.json: nothing on this device still names it.
    unregisterBrainConnection('office');

    expect(connectionForSpace('there')).toBe(LOCAL_CONNECTION_ID);
    expect(
      resolveSpaceHome(useSpaceStore.getState().spaces.there)
    ).toMatchObject({ place: 'elsewhere', needsConnection: true });
  });

  it('remembers the Brain while it is off', async () => {
    office();
    answers({ office: 'brain_office' });
    await refreshBrainIdentities();

    answers({});
    await refreshBrainIdentities();

    expect(useConnectionStatusStore.getState().byId.office).toBe('offline');
    // Requests fail there; they do not turn up on this computer.
    expect(connectionForSpace('there')).toBe('office');
  });

  it('sends nothing to another Brain that answers at the address', async () => {
    office();
    answers({ office: 'brain_office' });
    await refreshBrainIdentities();

    answers({ office: 'brain_other' });
    await refreshBrainIdentities();
    expect(connectionForSpace('there')).toBe(LOCAL_CONNECTION_ID);

    // An older Eigent that names no id is not taken for it either.
    answers({ office: null });
    await refreshBrainIdentities();
    expect(connectionForSpace('there')).toBe(LOCAL_CONNECTION_ID);

    // Nor is a new address, until the Brain there has answered.
    answers({ office: 'brain_office' });
    await refreshBrainIdentities();
    office('https://moved.example');
    expect(connectionForSpace('there')).toBe(LOCAL_CONNECTION_ID);
  });

  it('waits for the connections and the first answer at start', async () => {
    let loaded!: () => void;
    waitForConnections(new Promise<void>((resolve) => (loaded = resolve)));
    const waiting = connectionForRequest('/chat/p-there');
    expect(waiting).toBeInstanceOf(Promise);
    // What is not about a Space never waits.
    expect(connectionForRequest('/settings')).toBe(LOCAL_CONNECTION_ID);

    office();
    answers({ office: 'brain_office' });
    void refreshBrainIdentities();
    loaded();

    await expect(waiting).resolves.toBe('office');
  });
});
