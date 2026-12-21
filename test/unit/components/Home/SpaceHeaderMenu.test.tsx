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

import { SpaceHeaderMenu } from '@/components/Home/SpaceHeaderMenu';
import { useSpaceStore, type Space } from '@/store/spaceStore';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  deleteSpaceAndSessions: vi.fn(),
  savePoint: null as Record<string, unknown> | null,
}));
vi.mock('@/lib/spaceDeletion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/spaceDeletion')>()),
  deleteSpaceAndSessions: mocks.deleteSpaceAndSessions,
}));
vi.mock('@/hooks/useWorkspaceSavePoint', () => ({
  useWorkspaceSavePoint: () =>
    mocks.savePoint ?? {
      supported: false,
      enableConfirmOpen: false,
      setEnableConfirmOpen: vi.fn(),
    },
}));
vi.mock('@/hooks/useSpaceSwitch', () => ({
  useOpenSpaceHomeTab: () => vi.fn(),
}));
vi.mock('@/components/Workspace/WorkspaceVersionHistoryDialog', () => ({
  WorkspaceVersionHistoryDialog: () => null,
}));

const space: Space = {
  id: 'space-research',
  name: 'Research',
  sourceType: 'folder',
  rootPath: '/work/research',
  status: 'active',
  schemaVersion: 1,
  createdAt: 0,
  updatedAt: 0,
};

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Research' }));
  const menu = await screen.findByRole('menu');
  return {
    user,
    menu,
    items: within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent?.trim()),
  };
}

describe('SpaceHeaderMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.savePoint = null;
    mocks.deleteSpaceAndSessions.mockResolvedValue(undefined);
    useSpaceStore.setState({
      activeSpaceId: space.id,
      spaces: { [space.id]: space },
    });
  });

  it('opens Space settings from the sidebar menu and displays the shortcut', async () => {
    const onOpenSpaceSettings = vi.fn();
    render(
      <SpaceHeaderMenu
        spaceId={space.id}
        appearance="sidebar"
        onOpenSpaceSettings={onOpenSpaceSettings}
      />
    );
    const { user, menu } = await openMenu();
    const settings = within(menu).getByRole('menuitem', {
      name: 'Space settings',
    });
    expect(settings.querySelector('kbd')).toHaveTextContent(/5/);
    await user.click(settings);
    expect(onOpenSpaceSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('keeps Delete last in the sidebar and deletes only after confirming', async () => {
    render(<SpaceHeaderMenu spaceId={space.id} appearance="sidebar" />);
    const { user, menu, items } = await openMenu();

    // New Spaces come from the rail's plus menu, not this one.
    expect(items).toEqual([
      'Rename Space',
      'Pin Space',
      expect.stringContaining('Space settings'),
      'Delete Space',
    ]);

    await user.click(
      within(menu).getByRole('menuitem', { name: 'Delete Space' })
    );
    expect(mocks.deleteSpaceAndSessions).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(
      'Are you sure you want to delete this space and all its sessions?'
    );
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    expect(mocks.deleteSpaceAndSessions).toHaveBeenCalledWith(
      space.id,
      expect.objectContaining({ identity: expect.any(Object) })
    );
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
  });

  it('keeps the dialog open and explains why the server refused the Space', async () => {
    mocks.deleteSpaceAndSessions.mockRejectedValue(
      Object.assign(new Error('Space has 1 project(s)'), {
        status: 409,
        response: { data: { detail: { code: 'space_has_projects' } } },
      })
    );
    render(<SpaceHeaderMenu spaceId={space.id} appearance="sidebar" />);
    const { user, menu } = await openMenu();
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Delete Space' })
    );
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(
      await within(confirm).findByText(
        /your account still lists sessions in it/
      )
    ).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Retry' }));
    expect(mocks.deleteSpaceAndSessions).toHaveBeenCalledTimes(2);
  });

  it('explains that a Workspace Bundle source Space has to stay, without offering Retry', async () => {
    const { SpaceHasBundlesError } = await import('@/lib/spaceDeletion');
    mocks.deleteSpaceAndSessions.mockRejectedValue(new SpaceHasBundlesError());
    render(<SpaceHeaderMenu spaceId={space.id} appearance="sidebar" />);
    const { user, menu } = await openMenu();
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Delete Space' })
    );
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(
      await within(confirm).findByText(/source of a Workspace Bundle/)
    ).toBeInTheDocument();
    expect(within(confirm).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(
      within(confirm).getByRole('button', { name: 'Delete' })
    ).toBeDisabled();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
    expect(mocks.deleteSpaceAndSessions).toHaveBeenCalledTimes(1);
  });

  it('explains why it stopped when it could not check every Workspace Bundle', async () => {
    const { SpaceBundlesUncheckedError } = await import('@/lib/spaceDeletion');
    mocks.deleteSpaceAndSessions.mockRejectedValue(
      new SpaceBundlesUncheckedError()
    );
    render(<SpaceHeaderMenu spaceId={space.id} appearance="sidebar" />);
    const { user, menu } = await openMenu();
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Delete Space' })
    );
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(
      await within(confirm).findByText(/delete its sessions one by one first/)
    ).toBeInTheDocument();
    expect(within(confirm).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(
      within(confirm).getByRole('button', { name: 'Delete' })
    ).toBeDisabled();
  });

  it('keeps Space and Memory settings, without Delete, on the Workspace page', async () => {
    render(<SpaceHeaderMenu spaceId={space.id} />);
    const { items } = await openMenu();

    expect(items).toEqual([
      'Rename Space',
      'Pin Space',
      'Space settings',
      'Memory settings',
    ]);
  });

  it('says version history is unavailable for a folder inside another Git repository', async () => {
    const requestEnable = vi.fn();
    mocks.savePoint = {
      supported: true,
      status: {
        space_id: space.id,
        enabled: false,
        enablement: 'nested_repository_requires_binding',
        consent_required: true,
      },
      unavailable: true,
      loading: false,
      saving: false,
      enableConfirmOpen: false,
      setEnableConfirmOpen: vi.fn(),
      loadStatus: vi.fn(),
      requestEnable,
      save: vi.fn(),
    };
    render(<SpaceHeaderMenu spaceId={space.id} />);
    const { user, menu, items } = await openMenu();

    expect(items).toContain('Version history unavailable');
    expect(items).not.toContain('Turn on version history');
    await user.click(
      within(menu).getByRole('menuitem', {
        name: 'Version history unavailable',
      })
    );
    expect(requestEnable).toHaveBeenCalledOnce();
  });

  describe('Space name', () => {
    const longName = 'Quarterly research for the northern region';
    let truncated = false;
    const spies: { mockRestore: () => void }[] = [];

    beforeEach(() => {
      truncated = false;
      useSpaceStore.setState({
        activeSpaceId: space.id,
        spaces: { [space.id]: { ...space, name: longName } },
      });
      spies.push(
        vi
          .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
          .mockImplementation(() => (truncated ? 400 : 120)),
        vi
          .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
          .mockReturnValue(120)
      );
    });

    afterEach(() => {
      spies.splice(0).forEach((spy) => spy.mockRestore());
    });

    it('lets the header button shrink in its heading instead of capping it', () => {
      render(<SpaceHeaderMenu spaceId={space.id} />);
      const trigger = screen.getByRole('button', { name: longName });

      expect(trigger).toHaveClass('min-w-0', 'shrink');
      expect(trigger).not.toHaveClass('max-w-full', '-ml-ds-8');
    });

    it.each(['header', 'sidebar'] as const)(
      'shows the full name in a tooltip only while the %s label is cut off',
      async (appearance) => {
        const user = userEvent.setup();
        const { unmount } = render(
          <SpaceHeaderMenu spaceId={space.id} appearance={appearance} />
        );
        await user.hover(screen.getByText(longName));
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect(screen.queryByRole('tooltip')).toBeNull();
        unmount();

        truncated = true;
        render(<SpaceHeaderMenu spaceId={space.id} appearance={appearance} />);
        await user.hover(screen.getByText(longName));
        expect(await screen.findByRole('tooltip')).toHaveTextContent(longName);
      }
    );
  });
});
