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

import { SpaceHomeNotice } from '@/components/SpaceHome/SpaceHomeNotice';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import type { Space } from '@/store/spaceStore';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ move: vi.fn() }));

vi.mock('@/lib/spaceHomeClaims', () => ({ moveSpaceHomeHere: mocks.move }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const space = (overrides: Partial<Space> = {}): Space => ({
  id: 'space-1',
  name: 'Research',
  sourceType: 'blank',
  rootPath: null,
  status: 'active',
  schemaVersion: 2,
  createdAt: 1,
  updatedAt: 1,
  metadata: {
    homeDevice: { id: 'desk_mac', name: 'Studio iMac', platform: 'darwin' },
  },
  ...overrides,
});

describe('SpaceHomeNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.move.mockResolvedValue(true);
    useSpaceHomeStore.setState({
      device: { id: 'desk_pc', name: 'DESKTOP-7Q', platform: 'win32' },
      usedElsewhere: {},
    });
  });

  it('names the computer and keeps the controls it was given', () => {
    render(
      <SpaceHomeNotice
        space={space()}
        leading={<button>Pick a Space</button>}
      />
    );

    const notice = screen.getByRole('note');
    expect(notice).toHaveTextContent('This Space lives on Studio iMac');
    expect(notice).toHaveTextContent(
      'Open Eigent there to run Tasks. You can still read its Sessions here.'
    );
    expect(
      within(notice).getByRole('button', { name: 'Pick a Space' })
    ).toBeInTheDocument();
  });

  it('shows nothing on the computer the Space is on', () => {
    useSpaceHomeStore.setState({
      device: { id: 'desk_mac', name: 'Studio iMac', platform: 'darwin' },
    });
    const { container } = render(<SpaceHomeNotice space={space()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('moves the Space only after a confirmation that no files are copied', async () => {
    const user = userEvent.setup();
    render(<SpaceHomeNotice space={space()} />);

    await user.click(screen.getByRole('button', { name: 'Use this computer' }));
    expect(mocks.move).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent("aren't copied");

    await user.click(
      within(dialog).getByRole('button', { name: 'Use this computer' })
    );
    await waitFor(() =>
      expect(mocks.move).toHaveBeenCalledWith(
        expect.objectContaining({ spaceId: 'space-1' })
      )
    );
  });

  it('asks for a folder when the Space has one, and says why it failed', async () => {
    const user = userEvent.setup();
    mocks.move.mockRejectedValue(new Error('offline'));
    render(
      <SpaceHomeNotice
        space={space({ sourceType: 'folder', homeRootPath: '/Users/ana/work' })}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Use this computer' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Choose folder',
      })
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't use this computer for this Space. Try again."
      )
    );
    // The confirmation hides the page until it has closed.
    expect(
      await screen.findByRole('button', { name: 'Use this computer' })
    ).toBeEnabled();
  });
});
