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

// Load the HTTP client first, as the app does at boot, so the auth store
// and i18n settle their import cycle in the same order.
import '@/api/http';

import { SpaceLocationDialog } from '@/components/SpaceHome/SpaceLocationDialog';
import {
  registerBrainConnection,
  resetBrainConnections,
} from '@/lib/connections/registry';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import { useSpaceStore, type Space } from '@/store/spaceStore';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  attention: {} as Record<string, unknown>,
  brainId: vi.fn(),
  moveHere: vi.fn(),
  moveThere: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/hooks/useSpaceAttention', () => ({
  useSpaceAttention: () => mocks.attention,
}));
vi.mock('@/lib/connections/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/connections/identity')>()),
  brainIdOfConnection: mocks.brainId,
  refreshBrainIdentities: mocks.refresh,
}));
vi.mock('@/lib/spaceHomeClaims', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/spaceHomeClaims')>()),
  moveSpaceHomeHere: mocks.moveHere,
  moveSpaceToConnection: mocks.moveThere,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const setSpace = (overrides: Partial<Space> = {}) =>
  useSpaceStore.setState({
    spaces: {
      s1: {
        id: 's1',
        name: 'Research',
        sourceType: 'blank',
        rootPath: null,
        status: 'active',
        schemaVersion: 2,
        createdAt: 1,
        updatedAt: 1,
        metadata: { homeDevice: { id: 'desk_here', name: 'Studio iMac' } },
        ...overrides,
      },
    },
  });

async function choose(name: RegExp) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  screen.getByRole('combobox').focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name }));
  return user;
}
const confirm = () => screen.getByRole('button', { name: 'Move Space' });

describe('SpaceLocationDialog', () => {
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn();
    mocks.attention = {};
    mocks.brainId.mockReturnValue('brain_office');
    mocks.refresh.mockResolvedValue(undefined);
    mocks.moveThere.mockResolvedValue(true);
    mocks.moveHere.mockResolvedValue(true);
    useSpaceHomeStore.setState({
      device: { id: 'desk_here', name: 'Studio iMac', platform: 'darwin' },
      brains: {},
    });
    registerBrainConnection({
      id: 'office',
      name: 'Office server',
      endpoint: 'http://192.168.1.20:5001',
      getAccessToken: () => 'office-token',
      unencrypted: true,
    });
    setSpace();
  });
  afterEach(() => resetBrainConnections());

  it('moves a Space and warns about an address that is not encrypted', async () => {
    render(<SpaceLocationDialog spaceId="s1" onClose={onClose} />);
    expect(confirm()).toBeDisabled();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    const user = await choose(/Office server/);

    expect(screen.getByRole('note')).toHaveTextContent(
      'http://192.168.1.20:5001'
    );
    await waitFor(() => expect(confirm()).toBeEnabled());
    await user.click(confirm());

    expect(mocks.moveThere).toHaveBeenCalledWith({
      spaceId: 's1',
      connectionId: 'office',
      folderPath: '',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('asks for the folder on that computer', async () => {
    setSpace({ sourceType: 'folder', rootPath: '/Users/ana/work' });
    render(<SpaceLocationDialog spaceId="s1" onClose={onClose} />);

    const user = await choose(/Office server/);
    const folder = screen.getByRole('textbox', {
      name: 'Folder on that computer',
    });
    expect(confirm()).toBeDisabled();
    await user.type(folder, '/home/dev/work');
    await user.click(confirm());

    expect(mocks.moveThere).toHaveBeenCalledWith(
      expect.objectContaining({ folderPath: '/home/dev/work' })
    );
  });

  it('stays open and says why when the token is refused', async () => {
    mocks.moveThere.mockRejectedValue(
      Object.assign(new Error('HTTP 401'), { status: 401 })
    );
    render(<SpaceLocationDialog spaceId="s1" onClose={onClose} />);

    const user = await choose(/Office server/);
    await user.click(confirm());

    expect(
      await screen.findByText(/Office server refused the access token/)
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not move a Space while a Task runs or waits in it', async () => {
    mocks.attention = { s1: { running: 0, waiting: 1 } };
    render(<SpaceLocationDialog spaceId="s1" onClose={onClose} />);

    await choose(/Office server/);

    expect(screen.getByText(/A Task is running or waiting/)).toBeVisible();
    expect(confirm()).toBeDisabled();
  });

  it('does not offer an Eigent that is too old to be a home', async () => {
    mocks.brainId.mockReturnValue(null);
    render(<SpaceLocationDialog spaceId="s1" onClose={onClose} />);

    await choose(/Office server/);

    expect(await screen.findByText(/is too old for this/)).toBeVisible();
    expect(confirm()).toBeDisabled();
  });
});
