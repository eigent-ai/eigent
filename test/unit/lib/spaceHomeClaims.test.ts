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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { email: 'ana@example.com', user_id: 2 },
  bind: vi.fn(),
  brainId: vi.fn(),
  capabilities: vi.fn(),
  current: vi.fn(),
  fetchProjects: vi.fn(),
  fetchSpace: vi.fn(),
  identity: vi.fn(),
  relocate: vi.fn(),
  scratch: vi.fn(),
  unbind: vi.fn(),
  update: vi.fn(),
  usedHere: vi.fn(),
}));

vi.mock('@/store/authStore', () => ({ getAuthStore: () => mocks.auth }));
vi.mock('@/service/spaceApi', () => ({
  proxyFetchSpace: mocks.fetchSpace,
  proxyFetchSpaceProjects: mocks.fetchProjects,
  proxyRelocateSpace: mocks.relocate,
  proxyUpdateSpace: mocks.update,
}));
vi.mock('@/service/workspaceApi', () => ({
  bindWorkspaceToSpace: mocks.bind,
  createScratchWorkspaceForSpace: mocks.scratch,
  fetchSpacesUsedHere: mocks.usedHere,
  fetchWorkspaceCapabilities: mocks.capabilities,
  fetchWorkspaceCurrent: mocks.current,
  unbindWorkspaceFromBrain: mocks.unbind,
}));

vi.mock('@/lib/connections/identity', () => ({
  brainIdOfConnection: mocks.brainId,
  refreshBrainIdentity: mocks.identity,
}));

import {
  registerBrainConnection,
  resetBrainConnections,
} from '@/lib/connections/registry';
import { isSpaceElsewhere, useSpaceHomeStore } from '@/lib/spaceHome';
import {
  claimSpaceHome,
  moveSpaceHomeHere,
  moveSpaceToConnection,
  refreshSpaceHome,
  settleSpaceHomes,
} from '@/lib/spaceHomeClaims';
import { useSpaceStore, type Space } from '@/store/spaceStore';

const HERE = { id: 'desk_here', name: 'Studio iMac', platform: 'darwin' };
const OTHER = { id: 'desk_other', name: 'DESKTOP-7Q', platform: 'win32' };

const space = (id: string, overrides: Partial<Space> = {}): Space => ({
  id,
  name: id,
  userId: '2',
  sourceType: 'blank',
  rootPath: null,
  status: 'active',
  schemaVersion: 2,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

/** The server's copies; `update` merges metadata as both servers do. */
let server: Record<string, Space>;

const store = (...spaces: Space[]) => {
  server = Object.fromEntries(spaces.map((item) => [item.id, item]));
  useSpaceStore.setState({
    spaces: { ...server },
    projectsBySpaceId: {},
    projectIdIndex: {},
  });
};
const stored = (id: string) => useSpaceStore.getState().spaces[id];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.auth = { email: 'ana@example.com', user_id: 2 };
  mocks.fetchSpace.mockImplementation(async (id: string) => server[id]);
  mocks.update.mockImplementation(
    async (id: string, patch: { metadata: Record<string, unknown> }) =>
      (server[id] = {
        ...server[id],
        metadata: { ...server[id].metadata, ...patch.metadata },
      })
  );
  mocks.relocate.mockImplementation(
    async (id: string, { root_path }: { root_path: string }) =>
      (server[id] = { ...server[id], rootPath: root_path })
  );
  mocks.fetchProjects.mockResolvedValue([]);
  mocks.usedHere.mockResolvedValue({});
  mocks.current.mockResolvedValue({ binding: null });
  mocks.bind.mockResolvedValue({});
  mocks.unbind.mockResolvedValue({});
  useSpaceHomeStore.setState({ device: HERE, usedElsewhere: {} });
});

describe('claimSpaceHome', () => {
  it('records this computer once for concurrent Task starts', async () => {
    store(space('a', { metadata: { emoji: '🧪' } }));

    await Promise.all([claimSpaceHome('a'), claimSpaceHome('a')]);

    expect(mocks.update).toHaveBeenCalledOnce();
    expect(mocks.update).toHaveBeenCalledWith('a', {
      metadata: { homeDevice: HERE },
    });
    expect(stored('a').metadata).toEqual({ emoji: '🧪', homeDevice: HERE });
  });

  it('keeps the claim another computer made first', async () => {
    store(space('a'));
    server.a = space('a', { metadata: { homeDevice: OTHER } });

    await claimSpaceHome('a');

    expect(mocks.update).not.toHaveBeenCalled();
    expect(isSpaceElsewhere(stored('a'))).toBe(true);
  });

  it('sends nothing for a claimed Space, a legacy Space or in a browser', async () => {
    store(
      space('claimed', { metadata: { homeDevice: HERE } }),
      space('legacy', { sourceType: 'legacy', metadata: { legacy: true } })
    );
    await claimSpaceHome('claimed');
    await claimSpaceHome('legacy');

    expect(mocks.fetchSpace).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('does not store an answer for an account that signed out', async () => {
    store(space('a'));
    mocks.fetchSpace.mockImplementation(async (id: string) => {
      mocks.auth = { email: 'ben@example.com', user_id: 3 };
      return server[id];
    });

    await claimSpaceHome('a');

    expect(mocks.update).not.toHaveBeenCalled();
    expect(stored('a').metadata).toBeUndefined();
  });

  it('lets a Task go on when the server is away', async () => {
    store(space('a'));
    mocks.fetchSpace.mockRejectedValue(new Error('offline'));

    await expect(claimSpaceHome('a')).resolves.toBeUndefined();
  });
});

describe('refreshSpaceHome', () => {
  it('sees a Space that moved while this app was open', async () => {
    store(space('a', { metadata: { homeDevice: HERE } }));
    server.a = space('a', { metadata: { homeDevice: OTHER } });

    await refreshSpaceHome('a');

    expect(isSpaceElsewhere(stored('a'))).toBe(true);
  });

  it('does not hold up a Task when the server does not answer', async () => {
    vi.useFakeTimers();
    try {
      store(space('a'));
      mocks.fetchSpace.mockReturnValue(new Promise(() => {}));
      const refresh = refreshSpaceHome('a');
      await vi.advanceTimersByTimeAsync(3000);
      await expect(refresh).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('settleSpaceHomes', () => {
  it('claims what this computer holds, oldest first, and leaves the rest', async () => {
    store(
      space('newer', { updatedAt: 20 }),
      space('older', {
        updatedAt: 10,
        sourceType: 'folder',
        rootPath: '/Users/ana/work',
      }),
      space('missing-folder', {
        sourceType: 'folder',
        rootPath: '/Users/ana/gone',
      }),
      space('empty'),
      space('from-pc', { sourceType: 'folder', homeRootPath: 'C:\\work' }),
      space('archived', { status: 'archived' }),
      space('claimed', { metadata: { homeDevice: OTHER } })
    );
    mocks.usedHere.mockResolvedValue({
      newer: true,
      older: true,
      'missing-folder': false,
      empty: false,
    });

    await settleSpaceHomes(() => true);

    expect(
      mocks.usedHere.mock.calls[0][1].map(
        (query: { space_id: string }) => query.space_id
      )
    ).toEqual(['missing-folder', 'empty', 'older', 'newer']);
    expect(mocks.update.mock.calls.map(([id]) => id)).toEqual([
      'older',
      'newer',
    ]);
    // A folder on an unplugged drive, or a Space nobody used yet, is no proof.
    expect(isSpaceElsewhere(stored('missing-folder'))).toBe(false);
    expect(isSpaceElsewhere(stored('empty'))).toBe(false);
  });

  it('marks a blank Space whose Sessions never ran here', async () => {
    store(space('away'), space('ran-here'));
    mocks.fetchProjects.mockImplementation(async (id: string) => [
      { id: `${id}-session` },
    ]);
    mocks.usedHere.mockImplementation(
      async (
        _email: string,
        queries: { space_id: string; project_ids: string[] }[]
      ) =>
        Object.fromEntries(
          queries.map(({ space_id, project_ids }) => [
            space_id,
            project_ids.includes('ran-here-session'),
          ])
        )
    );

    await settleSpaceHomes(() => true);

    expect(isSpaceElsewhere(stored('away'))).toBe(true);
    expect(stored('ran-here').metadata).toEqual({ homeDevice: HERE });
    // Another computer has to claim it, so this one records nothing.
    expect(server.away.metadata).toBeUndefined();
  });

  it('stops when the account changes', async () => {
    store(space('a'));
    let current = true;
    mocks.usedHere.mockImplementation(async () => {
      current = false;
      return { a: true };
    });

    await settleSpaceHomes(() => current);

    expect(mocks.update).not.toHaveBeenCalled();
  });
});

describe('moveSpaceHomeHere', () => {
  const picker = (filePath?: string) =>
    ({
      electronAPI: {
        selectFile: vi.fn(async () =>
          filePath
            ? { success: true, files: [{ filePath }] }
            : { success: false }
        ),
      },
    }) as never;

  it('moves a blank Space without asking for a folder', async () => {
    store(space('a', { metadata: { homeDevice: OTHER } }));

    await expect(
      moveSpaceHomeHere({ spaceId: 'a', host: picker('/unused') })
    ).resolves.toBe(true);

    expect(isSpaceElsewhere(stored('a'))).toBe(false);
    expect(stored('a').metadata?.homeDevice).toEqual(HERE);
    expect(mocks.bind).not.toHaveBeenCalled();
    expect(mocks.relocate).not.toHaveBeenCalled();
  });

  const folderSpace = () =>
    space('a', {
      sourceType: 'folder',
      rootPath: 'C:\\work',
      metadata: { homeDevice: OTHER },
    });

  it('gives a folder Space the chosen folder', async () => {
    store(folderSpace());

    await expect(
      moveSpaceHomeHere({ spaceId: 'a', host: picker('/Users/ana/work') })
    ).resolves.toBe(true);

    expect(mocks.bind).toHaveBeenCalledWith(
      expect.objectContaining({ space_id: 'a', path: '/Users/ana/work' }),
      { connectionId: 'local' }
    );
    expect(mocks.relocate).toHaveBeenCalledWith('a', {
      root_path: '/Users/ana/work',
      force: true,
    });
    expect(stored('a')).toMatchObject({
      rootPath: '/Users/ana/work',
      metadata: { homeDevice: HERE },
    });
  });

  it('changes nothing when the folder picker is closed', async () => {
    store(folderSpace());

    await expect(
      moveSpaceHomeHere({ spaceId: 'a', host: picker() })
    ).resolves.toBe(false);

    expect(mocks.bind).not.toHaveBeenCalled();
    expect(mocks.relocate).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('puts the folder back when recording the home fails', async () => {
    store(folderSpace());
    mocks.update.mockRejectedValueOnce(new Error('offline'));

    await expect(
      moveSpaceHomeHere({ spaceId: 'a', host: picker('/Users/ana/work') })
    ).rejects.toThrow('offline');

    expect(server.a.rootPath).toBe('C:\\work');
    expect(server.a.metadata?.homeDevice).toEqual(OTHER);
    expect(mocks.unbind).toHaveBeenCalledWith('a', 'ana@example.com', 2, {
      connectionId: 'local',
    });
  });
});

describe('moveSpaceToConnection', () => {
  const OFFICE = { connectionId: 'office' };

  beforeEach(() => {
    registerBrainConnection({
      id: 'office',
      name: 'Office server',
      endpoint: 'https://office.example',
      getAccessToken: () => 'office-token',
    });
    mocks.identity.mockResolvedValue(true);
    mocks.brainId.mockReturnValue('brain_office');
    mocks.capabilities.mockResolvedValue({});
  });
  afterEach(() => resetBrainConnections());

  it('records the Eigent there as the home, for every device', async () => {
    store(space('a', { metadata: { homeDevice: HERE } }));

    await expect(
      moveSpaceToConnection({ spaceId: 'a', connectionId: 'office' })
    ).resolves.toBe(true);

    expect(mocks.update).toHaveBeenCalledWith('a', {
      metadata: {
        homeDevice: {
          id: 'brain_office',
          name: 'Office server',
          platform: '',
        },
      },
    });
    expect(mocks.capabilities).toHaveBeenCalledWith(OFFICE);
    expect(mocks.scratch).toHaveBeenCalledWith(
      { space_id: 'a', email: 'ana@example.com', user_id: 2 },
      OFFICE
    );
    expect(mocks.bind).not.toHaveBeenCalled();
  });

  it('checks the folder there and keeps the path that Eigent names', async () => {
    store(space('a', { sourceType: 'folder', rootPath: '/Users/ana/work' }));
    mocks.bind.mockResolvedValue({
      binding: { workspace_root: '/home/dev/work' },
    });

    await moveSpaceToConnection({
      spaceId: 'a',
      connectionId: 'office',
      folderPath: ' ~/work ',
    });

    expect(mocks.current).toHaveBeenCalledWith(
      'a',
      'ana@example.com',
      2,
      OFFICE
    );
    expect(mocks.bind).toHaveBeenCalledWith(
      expect.objectContaining({ space_id: 'a', path: '~/work' }),
      OFFICE
    );
    expect(mocks.relocate).toHaveBeenCalledWith('a', {
      root_path: '/home/dev/work',
      force: true,
    });
  });

  it.each([
    ['is off', false, 'brain_office', 'offline'],
    ['does not say who it is', true, null, 'no-identity'],
  ])(
    'changes nothing when that Eigent %s',
    async (_, online, brainId, reason) => {
      store(space('a', { metadata: { homeDevice: HERE } }));
      mocks.identity.mockResolvedValue(online);
      mocks.brainId.mockReturnValue(brainId);

      await expect(
        moveSpaceToConnection({ spaceId: 'a', connectionId: 'office' })
      ).rejects.toMatchObject({ reason });
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it('changes nothing when the access token is refused', async () => {
    store(space('a', { metadata: { homeDevice: HERE } }));
    mocks.capabilities.mockRejectedValue(
      Object.assign(new Error('HTTP 401'), { status: 401 })
    );

    await expect(
      moveSpaceToConnection({ spaceId: 'a', connectionId: 'office' })
    ).rejects.toMatchObject({ status: 401 });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
