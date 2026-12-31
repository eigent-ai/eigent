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
  getRecordedSpaceHome,
  getSpaceElsewhereMessage,
  getSpaceHomeLabel,
  hasWorkspaceFolder,
  newSessionWorkdirMode,
  resolveSpaceHome,
  useSpaceHomeStore,
  withoutLocalWorkspaceMetadata,
  withSpaceHome,
} from '@/lib/spaceHome';
import { isLocalWorkspaceSpace } from '@/lib/spaceLabel';
import type { Space } from '@/store/spaceStore';
import i18next from 'i18next';
import { describe, expect, it } from 'vitest';

const MAC = { id: 'desk_mac', name: 'Studio iMac', platform: 'darwin' };
const PC = { id: 'desk_pc', name: 'DESKTOP-7Q', platform: 'win32' };

const on = (device: typeof MAC | null, usedElsewhere = {}) => ({
  device,
  usedElsewhere,
});

const space = (overrides: Partial<Space> = {}): Space => ({
  id: 'space-1',
  name: 'Research',
  sourceType: 'folder',
  rootPath: '/Users/ana/research',
  status: 'active',
  schemaVersion: 2,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe('resolveSpaceHome', () => {
  it('follows the recorded computer, not the look of the path', () => {
    const recorded = space({ metadata: { homeDevice: MAC } });

    expect(resolveSpaceHome(recorded, on(MAC))).toEqual({ place: 'here' });
    expect(resolveSpaceHome(recorded, on(PC))).toEqual({
      place: 'elsewhere',
      name: 'Studio iMac',
      platform: 'darwin',
    });
    // Two Macs share the same path shape.
    expect(
      resolveSpaceHome(recorded, on({ ...MAC, id: 'desk_other_mac' })).place
    ).toBe('elsewhere');
  });

  it.each([
    ['a Mac folder on Windows', PC, '/Users/ana/research', 'darwin'],
    ['a Linux folder on Windows', PC, '/home/ana/research', undefined],
    ['a Windows folder on a Mac', MAC, 'C:\\Users\\ana\\research', 'win32'],
    ['a Windows share on a Mac', MAC, '\\\\nas\\research', 'win32'],
  ])('reads %s as another computer', (_label, device, rootPath, platform) => {
    expect(resolveSpaceHome(space({ rootPath }), on(device))).toEqual({
      place: 'elsewhere',
      platform,
    });
  });

  it.each([
    ['a folder path this system could have', MAC, space()],
    ['a Windows folder on Windows', PC, space({ rootPath: 'D:\\work' })],
    ['a browser', null, space({ metadata: { homeDevice: MAC } })],
    [
      'a legacy Space',
      PC,
      space({ sourceType: 'legacy', metadata: { legacy: true } }),
    ],
    [
      'broken metadata',
      PC,
      space({ rootPath: null, metadata: { homeDevice: 'x' } }),
    ],
  ])('leaves %s as it was', (_label, device, value) => {
    expect(resolveSpaceHome(value, on(device))).toEqual({ place: 'unknown' });
  });

  it('does not judge a blank Space by the folder this computer made', () => {
    const blank = space({ sourceType: 'blank', rootPath: '/home/ana/eigent' });
    expect(resolveSpaceHome(blank, on(PC)).place).toBe('unknown');
  });

  it('knows a blank Space that was only used on another computer', () => {
    const blank = space({ sourceType: 'blank', rootPath: null });

    expect(resolveSpaceHome(blank, on(MAC)).place).toBe('unknown');
    expect(resolveSpaceHome(blank, on(MAC, { 'space-1': true }))).toEqual({
      place: 'elsewhere',
    });
  });

  it('ignores a home without a device id', () => {
    expect(
      getRecordedSpaceHome({ metadata: { homeDevice: { name: 'Mac' } } })
    ).toBeNull();
  });
});

describe('withSpaceHome', () => {
  it('keeps a folder of another computer out of rootPath', async () => {
    useSpaceHomeStore.setState(on(PC));
    const recorded = space({
      rootFingerprint: { inode: 1 },
      metadata: { homeDevice: MAC },
    });

    const away = withSpaceHome(recorded);
    expect(away).toMatchObject({
      rootPath: null,
      rootFingerprint: null,
      homeRootPath: '/Users/ana/research',
    });
    // Its files can only be read from the cloud here.
    expect(isLocalWorkspaceSpace(away)).toBe(false);

    // Back on its own computer the folder is usable again.
    useSpaceHomeStore.setState(on(MAC));
    const home = withSpaceHome(away);
    expect(home.rootPath).toBe('/Users/ana/research');
    expect(home).not.toHaveProperty('homeRootPath');
    expect(isLocalWorkspaceSpace(home)).toBe(true);
  });

  it("does not show this computer's own empty folder as the other one's", async () => {
    const { useSpaceHomeStore } = await import('@/lib/spaceHome');
    useSpaceHomeStore.setState(on(PC));

    const away = withSpaceHome(
      space({
        sourceType: 'blank',
        rootPath: 'C:\\Users\\ana\\eigent\\spaces\\space-1',
        metadata: { homeDevice: MAC },
      })
    );

    expect(away.rootPath).toBeNull();
    expect(away.homeRootPath).toBeUndefined();
  });
});

describe('Space home texts', () => {
  const t = i18next.t;

  it('names the computer and its system', () => {
    expect(getSpaceHomeLabel({ place: 'here' }, t)).toBe('This computer');
    expect(
      getSpaceHomeLabel(
        { place: 'elsewhere', name: "Ana's iMac", platform: 'darwin' },
        t
      )
    ).toBe("On Ana's iMac · macOS");
    expect(
      getSpaceHomeLabel({ place: 'elsewhere', platform: 'win32' }, t)
    ).toBe('On another computer · Windows');
    expect(getSpaceHomeLabel({ place: 'unknown' }, t)).toBeNull();
  });

  it('says where to run Tasks', () => {
    expect(
      getSpaceElsewhereMessage({ place: 'elsewhere', name: 'DESKTOP-7Q' }, t)
    ).toBe('This Space lives on DESKTOP-7Q. Open Eigent there to run Tasks.');
    expect(getSpaceElsewhereMessage({ place: 'elsewhere' }, t)).toBe(
      'This Space lives on another computer. Open Eigent there to run Tasks.'
    );
  });
});

describe('withoutLocalWorkspaceMetadata', () => {
  it('drops only the keys that name a folder of one computer', () => {
    const metadata = {
      emoji: '🧪',
      homeDevice: MAC,
      localWorkspaceRoot: '/Users/ana/eigent/spaces/space-1',
      localWorkspaceSource: 'scratch',
    };

    expect(withoutLocalWorkspaceMetadata(metadata)).toEqual({
      emoji: '🧪',
      homeDevice: MAC,
    });
    expect(metadata.localWorkspaceRoot).toBeTruthy();
    expect(withoutLocalWorkspaceMetadata(undefined)).toBeUndefined();
  });
});

describe('where a new Session writes', () => {
  const at = (id: string) =>
    withSpaceHome({
      id: 'space',
      name: 'Research',
      sourceType: 'folder',
      rootPath: '/home/dev/research',
      status: 'active',
      schemaVersion: 2,
      createdAt: 1,
      updatedAt: 1,
      metadata: { homeDevice: { id, name: 'Office' } },
    });

  it('is the folder there when a connection leads to it', () => {
    useSpaceHomeStore.setState({
      device: { id: 'desk_here', name: 'Studio iMac', platform: 'darwin' },
      usedElsewhere: {},
      brains: { brain_office: { connectionId: 'office', name: 'Office' } },
    });

    const connected = at('brain_office');
    // Still no path that code here could take for a folder of this computer.
    expect(connected.rootPath).toBeNull();
    expect(hasWorkspaceFolder(connected)).toBe(true);
    expect(newSessionWorkdirMode(connected)).toBe('direct-write');

    // Another computer, or an Eigent this device has no connection to.
    expect(newSessionWorkdirMode(at('desk_other'))).toBe('artifact-only');
    expect(newSessionWorkdirMode(at('brain_other'))).toBe('artifact-only');
    useSpaceHomeStore.setState({ brains: {} });
  });
});
