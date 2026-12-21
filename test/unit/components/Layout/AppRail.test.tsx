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

import { useHomeVisitStore } from '@/components/Home/homeVisit';
import {
  AppRail,
  getAppRailPlace,
  shouldShowAppRail,
  usePinnedSpacesChooser,
} from '@/components/Layout/AppRail';
import { spaceInitial } from '@/components/SpaceSidebar/SpaceGlyph';
import { APP_COMMAND } from '@/shared/appCommands';
import { usePageTabStore } from '@/store/pageTabStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useSpaceStore, type Space } from '@/store/spaceStore';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeAppCommand: vi.fn(),
  openSpaceView: vi.fn(),
  openSpaceHomeTab: vi.fn(),
  attention: {} as Record<string, { running: number; waiting: number }>,
}));

vi.mock('@/hooks/useSpaceSwitch', () => ({
  useSpaceSwitch: () => ({ openSpaceView: mocks.openSpaceView }),
  useOpenSpaceHomeTab: () => mocks.openSpaceHomeTab,
}));

vi.mock('@/hooks/useSpaceAttention', () => ({
  useSpaceAttention: () => mocks.attention,
}));

vi.mock('@/components/Layout/AppCommandProvider', () => ({
  useAppCommand: () => mocks.executeAppCommand,
}));

// The account menu has its own tests; the rail only places it.
vi.mock('@/components/TopBar/UserMenu', () => ({
  UserMenu: () => (
    <button type="button" aria-label="Profile">
      D
    </button>
  ),
}));

vi.mock(
  '@/lib/workspaceConfigurationNavigationGuard',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/workspaceConfigurationNavigationGuard')
    >()),
    runAfterWorkspaceConfigurationSave: async (action: () => void) => {
      action();
      return true;
    },
  })
);

function space(id: string, name: string): Space {
  return {
    id,
    name,
    sourceType: 'blank',
    status: 'active',
    schemaVersion: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderRail(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <AppRail />
      <LocationProbe />
    </MemoryRouter>
  );
}

function rail() {
  return screen.getByRole('navigation', { name: 'App navigation' });
}

describe('AppRail', () => {
  beforeEach(() => {
    mocks.executeAppCommand.mockClear();
    mocks.openSpaceView.mockClear();
    mocks.openSpaceHomeTab.mockClear();
    mocks.attention = {};
    usePinnedSpacesChooser.setState({ open: false });
    useSettingsStore.setState({
      isOpen: false,
      activeSection: 'models',
      modelProvider: null,
    });
    useSpaceStore.setState({
      activeSpaceId: 'space-research',
      spaces: { 'space-research': space('space-research', 'Research') },
      pinnedSpaceIdsByUser: {},
    });
    usePageTabStore.setState({ shellPlace: 'space' });
  });

  it('selects Home on the workspace route while Home is the place', () => {
    usePageTabStore.setState({ shellPlace: 'home' });
    renderRail('/');

    expect(
      within(rail()).getByRole('button', { name: 'Home' })
    ).toHaveAttribute('aria-current', 'page');
    // The Session's Space still has its (dashed) tile, unselected.
    const tile = within(rail()).getByRole('button', { name: 'Research' });
    expect(tile).not.toHaveAttribute('aria-current');
    expect(tile).toHaveAttribute('data-space-rail-tile', 'unpinned');
  });

  it('starts a new Home visit each time Home becomes the place', () => {
    const visit = useHomeVisitStore.getState().visit;
    const { unmount } = renderRail('/home?section=spaces');
    expect(useHomeVisitStore.getState().visit).toBe(visit + 1);

    act(() => usePageTabStore.setState({ shellPlace: 'home' }));
    expect(useHomeVisitStore.getState().visit).toBe(visit + 1);
    unmount();

    usePageTabStore.setState({ shellPlace: 'space' });
    renderRail('/');
    expect(useHomeVisitStore.getState().visit).toBe(visit + 1);
    act(() => usePageTabStore.setState({ shellPlace: 'home' }));
    expect(useHomeVisitStore.getState().visit).toBe(visit + 2);
  });

  it('lists Home, the active Space, Settings and the account menu in order', () => {
    renderRail('/');
    const buttons = within(rail()).getAllByRole('button');

    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Home',
      'Research',
      'Add or pin Spaces',
      'Models',
      'Connectors',
      'Settings',
      'Profile',
    ]);
    expect(rail()).toHaveStyle({ width: '48px' });
  });

  it.each([
    ['/', 'Research'],
    ['/home?section=spaces', 'Home'],
    ['/home?section=spaces&spaceId=space-research', 'Home'],
    ['/settings?tab=models', 'Models'],
    ['/settings?tab=skills', 'Settings'],
    ['/settings?tab=connectors&connectorId=test', 'Connectors'],
  ])('marks the selected place on %s', (entry, selectedName) => {
    renderRail(entry);

    for (const name of [
      'Home',
      'Research',
      'Models',
      'Connectors',
      'Settings',
    ]) {
      const button = within(rail()).getByRole('button', { name });
      const row = button.closest('div');
      if (name === selectedName) {
        expect(button).toHaveAttribute('aria-current', 'page');
        expect(row?.querySelector('[data-app-rail-selection]')).not.toBeNull();
      } else {
        expect(button).not.toHaveAttribute('aria-current');
        expect(row?.querySelector('[data-app-rail-selection]')).toBeNull();
      }
    }
  });

  it('shows the active Space as a dashed, unpinned tile with its initial', () => {
    renderRail('/');
    const tile = within(rail()).getByRole('button', { name: 'Research' });

    expect(tile).toHaveAttribute('data-space-rail-tile', 'unpinned');
    expect(tile).toHaveTextContent('R');
    expect(tile.querySelector('.border-dashed')).not.toBeNull();
  });

  it('names an unnamed Space for assistive technology', () => {
    useSpaceStore.setState({
      spaces: { 'space-research': space('space-research', '  ') },
    });
    renderRail('/');

    expect(
      within(rail()).getByRole('button', { name: 'Untitled Space' })
    ).toBeInTheDocument();
  });

  it('omits the Space tile when no Space is active', () => {
    useSpaceStore.setState({ activeSpaceId: null });
    renderRail('/home');

    expect(
      within(rail())
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      'Home',
      'Add or pin Spaces',
      'Models',
      'Connectors',
      'Settings',
      'Profile',
    ]);
  });

  it.each([
    ['Models', 'models'],
    ['Connectors', 'connectors'],
  ] as const)(
    'opens %s directly and keeps the gear separate',
    async (name, section) => {
      const user = userEvent.setup();
      renderRail('/');
      const button = within(rail()).getByRole('button', { name });
      expect(button).not.toHaveAttribute('aria-haspopup');
      await user.click(button);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(useSettingsStore.getState()).toMatchObject({
        isOpen: true,
        activeSection: section,
        modelProvider: null,
      });
      await user.click(
        within(rail()).getByRole('button', { name: 'Settings' })
      );
      expect(useSettingsStore.getState().activeSection).toBe('settings');
    }
  );

  it('opens each place', async () => {
    const user = userEvent.setup();
    renderRail('/settings?tab=models');

    await user.click(within(rail()).getByRole('button', { name: 'Home' }));
    expect(mocks.executeAppCommand).toHaveBeenCalledWith(
      APP_COMMAND.navigateHome
    );

    await user.click(within(rail()).getByRole('button', { name: 'Research' }));
    expect(mocks.openSpaceView).toHaveBeenCalledWith('space-research');

    await user.click(within(rail()).getByRole('button', { name: 'Settings' }));
    expect(useSettingsStore.getState()).toMatchObject({
      isOpen: true,
      activeSection: 'settings',
    });
  });
});

describe('AppRail pinned Spaces', () => {
  const spaces = {
    'space-research': space('space-research', 'Research'),
    'space-marketing': space('space-marketing', 'Marketing'),
    'space-ops': space('space-ops', 'Ops'),
  };

  beforeEach(() => {
    mocks.openSpaceView.mockClear();
    mocks.attention = {};
    usePinnedSpacesChooser.setState({ open: false });
    useSpaceStore.setState({
      activeSpaceId: 'space-ops',
      spaces,
      projectsBySpaceId: {},
      pinnedSpaceIdsByUser: { local: ['space-marketing', 'space-research'] },
    });
  });

  it('shows pins in their order, then the unpinned active Space', () => {
    renderRail('/');
    const tiles = rail().querySelectorAll('[data-space-rail-tile]');

    expect(
      [...tiles].map((tile) => [
        tile.getAttribute('aria-label'),
        tile.getAttribute('data-space-rail-tile'),
      ])
    ).toEqual([
      ['Marketing', 'pinned'],
      ['Research', 'pinned'],
      ['Ops', 'unpinned'],
    ]);
    expect(within(rail()).getByRole('button', { name: 'Ops' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('gives the active Space no second tile once it is pinned', () => {
    useSpaceStore.setState({ activeSpaceId: 'space-research' });
    renderRail('/');

    expect(
      within(rail()).getAllByRole('button', { name: /^Research/ })
    ).toHaveLength(1);
  });

  it('opens a pinned Space from its tile', async () => {
    const user = userEvent.setup();
    renderRail('/home');

    await user.click(within(rail()).getByRole('button', { name: 'Marketing' }));
    expect(mocks.openSpaceView).toHaveBeenCalledWith('space-marketing');
  });

  it('marks running and waiting Spaces and names the status', () => {
    mocks.attention = {
      'space-marketing': { running: 2, waiting: 1 },
      'space-research': { running: 1, waiting: 0 },
    };
    renderRail('/');

    const marketing = within(rail()).getByRole('button', {
      name: 'Marketing, 1 waiting for your reply, 2 running',
    });
    const research = within(rail()).getByRole('button', {
      name: 'Research, 1 running',
    });
    // Waiting outranks running.
    expect(marketing.querySelector('[data-space-rail-status]')).toHaveAttribute(
      'data-space-rail-status',
      'waiting'
    );
    expect(research.querySelector('[data-space-rail-status]')).toHaveAttribute(
      'data-space-rail-status',
      'running'
    );
    expect(
      within(rail())
        .getByRole('button', { name: 'Ops' })
        .querySelector('[data-space-rail-status]')
    ).toBeNull();
  });

  it('reorders and unpins from the tile menu', async () => {
    const user = userEvent.setup();
    renderRail('/');

    await user.pointer({
      keys: '[MouseRight]',
      target: within(rail()).getByRole('button', { name: 'Marketing' }),
    });
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent?.trim())
    ).toEqual([
      'Open',
      'Unpin Space',
      'Rename Space',
      'Space settings',
      'Move up',
      'Move down',
    ]);
    expect(
      within(menu).getByRole('menuitem', { name: 'Move up' })
    ).toHaveAttribute('aria-disabled', 'true');

    await user.click(within(menu).getByRole('menuitem', { name: 'Move down' }));
    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-research',
      'space-marketing',
    ]);

    await user.pointer({
      keys: '[MouseRight]',
      target: within(rail()).getByRole('button', { name: 'Research' }),
    });
    await user.click(
      within(await screen.findByRole('menu')).getByRole('menuitem', {
        name: 'Unpin Space',
      })
    );
    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-marketing',
    ]);
  });

  it('pins the active Space from its menu', async () => {
    const user = userEvent.setup();
    renderRail('/');

    const tile = within(rail()).getByRole('button', { name: 'Ops' });
    expect(tile).toHaveAttribute('aria-expanded', 'false');
    tile.focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    const menu = await screen.findByRole('menu');
    expect(tile).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(menu).queryByRole('menuitem', { name: 'Move up' })
    ).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'Pin Space' }));

    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-marketing',
      'space-research',
      'space-ops',
    ]);
  });

  it('opens the chooser instead of pinning an eleventh Space', async () => {
    const user = userEvent.setup();
    const letters = 'abcdefghijk'.split('');
    const many = Object.fromEntries(
      letters.map((id) => [
        `space-${id}`,
        space(`space-${id}`, `Space ${id.toUpperCase()}`),
      ])
    );
    useSpaceStore.setState({
      activeSpaceId: 'space-k',
      spaces: many,
      pinnedSpaceIdsByUser: {
        local: letters.slice(0, 10).map((id) => `space-${id}`),
      },
    });
    renderRail('/');

    await user.pointer({
      keys: '[MouseRight]',
      target: within(rail()).getByRole('button', { name: 'Space K' }),
    });
    await user.click(
      within(await screen.findByRole('menu')).getByRole('menuitem', {
        name: 'Pin Space',
      })
    );

    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toHaveLength(
      10
    );
    const chooser = await screen.findByRole('dialog', {
      name: 'Add or pin Spaces',
    });
    expect(within(chooser).getByText('10 of 10')).toBeInTheDocument();
    expect(
      within(chooser).getByRole('checkbox', { name: /Space K/ })
    ).toBeDisabled();
    expect(
      within(chooser).getByRole('checkbox', { name: /Space A/ })
    ).toBeChecked();
  });

  it('shares one sliding tooltip across Home, Space tiles and the plus', async () => {
    renderRail('/');
    const tooltip = () =>
      document.querySelectorAll<HTMLElement>('[data-sidebar-tooltip]');

    fireEvent.pointerEnter(
      within(rail()).getByRole('button', { name: 'Home' }),
      { pointerType: 'mouse' }
    );
    await waitFor(() => expect(tooltip()).toHaveLength(1));
    const shell = tooltip()[0];
    expect(shell).toHaveTextContent('Home');
    // Centred on the square rail buttons.
    expect(shell).toHaveAttribute('data-sidebar-tooltip-align', 'center');

    const research = within(rail()).getAllByRole('button', {
      name: /Research/,
    })[0];
    fireEvent.pointerEnter(research, { pointerType: 'mouse' });
    await waitFor(() => expect(tooltip()[0]).toHaveTextContent('Research'));
    // The same element moved; nothing closed and reopened.
    expect(tooltip()).toHaveLength(1);
    expect(tooltip()[0]).toBe(shell);

    fireEvent.pointerEnter(
      within(rail()).getByRole('button', { name: 'Add or pin Spaces' }),
      { pointerType: 'mouse' }
    );
    await waitFor(() =>
      expect(tooltip()[0]).toHaveTextContent('Add or pin Spaces')
    );
    expect(tooltip()[0]).toBe(shell);
  });

  it('rounds every rail control to the shell-control square', () => {
    renderRail('/');

    for (const name of ['Home', 'Settings', 'Add or pin Spaces']) {
      expect(within(rail()).getByRole('button', { name })).toHaveClass(
        '!rounded-ds-shell-control'
      );
    }
    for (const tile of rail().querySelectorAll('[data-space-rail-tile]')) {
      expect(tile).toHaveClass('!rounded-ds-shell-control');
    }
  });

  it('adds a Space from the first row of the plus menu', async () => {
    const user = userEvent.setup();
    renderRail('/');

    const trigger = within(rail()).getByRole('button', {
      name: 'Add or pin Spaces',
    });
    expect(trigger.querySelector('svg')).toHaveClass('lucide-plus');
    await user.click(trigger);
    const chooser = await screen.findByRole('dialog', {
      name: 'Add or pin Spaces',
    });

    // New Space comes first, before the Pinned Spaces list.
    const newSpace = within(chooser).getByRole('button', { name: 'New Space' });
    const firstCheckbox = within(chooser).getAllByRole('checkbox')[0];
    expect(
      newSpace.compareDocumentPosition(firstCheckbox) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await user.click(newSpace);
    expect(
      await screen.findByRole('dialog', { name: 'Create a new Space' })
    ).toBeInTheDocument();
    expect(usePinnedSpacesChooser.getState().open).toBe(false);
  });

  it('shows a pin’s drag handle on hover, focus, drag, or without hover', async () => {
    usePinnedSpacesChooser.setState({ open: true });
    renderRail('/');

    const chooser = await screen.findByRole('dialog', {
      name: 'Add or pin Spaces',
    });
    const handle = chooser.querySelector(
      '[data-pinned-space-handle]'
    ) as HTMLElement;
    expect(handle.closest('[data-pinned-space-row]')).toHaveClass(
      'group/pinned-row'
    );
    expect(handle).toHaveClass(
      'opacity-0',
      'group-hover/pinned-row:opacity-100',
      'focus-visible:opacity-100',
      'pointer-coarse:opacity-100'
    );
  });

  it('searches every Space below New Space, at a fixed height', async () => {
    const user = userEvent.setup();
    renderRail('/');

    await user.click(
      within(rail()).getByRole('button', { name: 'Add or pin Spaces' })
    );
    const chooser = await screen.findByRole('dialog', {
      name: 'Add or pin Spaces',
    });
    // New Space is a plain action: its plus sits in the checkbox column, with
    // no empty slot or dashed tile.
    const newSpace = within(chooser).getByRole('button', { name: 'New Space' });
    expect(newSpace.querySelector('.border-dashed')).toBeNull();

    const search = within(chooser).getByRole('textbox', {
      name: 'Search spaces...',
    });
    expect(search).toHaveFocus();
    expect(
      newSpace.compareDocumentPosition(search) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const list = chooser.querySelector('[data-pinned-spaces-list]');
    expect(list).toHaveClass('h-80', 'overflow-y-auto');
    expect(chooser.querySelectorAll('[data-pinned-space-handle]')).toHaveLength(
      2
    );

    // Pinned and other Spaces both filter; reordering pauses meanwhile.
    await user.type(search, 'rese');
    expect(
      within(chooser).getByRole('checkbox', { name: /Research/ })
    ).toBeChecked();
    expect(
      within(chooser).queryByRole('checkbox', { name: /Marketing/ })
    ).toBeNull();
    expect(within(chooser).queryByRole('checkbox', { name: /Ops/ })).toBeNull();
    expect(chooser.querySelector('[data-pinned-space-handle]')).toBeNull();
    expect(chooser).toHaveTextContent('Clear the search to reorder.');
    expect(list).toHaveClass('h-80');

    // Unpinning from a filtered list keeps the other pins.
    await user.click(
      within(chooser).getByRole('checkbox', { name: /Research/ })
    );
    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-marketing',
    ]);

    await user.clear(search);
    await user.type(search, 'zzz');
    expect(
      chooser.querySelector('[data-pinned-spaces-empty]')
    ).toHaveTextContent('No results match your search.');

    // Escape clears the search before it closes anything.
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(usePinnedSpacesChooser.getState().open).toBe(true);
    expect(
      within(chooser).getByRole('checkbox', { name: /Ops/ })
    ).toBeInTheDocument();
  });

  it('pins and unpins from the chooser', async () => {
    const user = userEvent.setup();
    renderRail('/');

    await user.click(
      within(rail()).getByRole('button', { name: 'Add or pin Spaces' })
    );
    const chooser = await screen.findByRole('dialog', {
      name: 'Add or pin Spaces',
    });
    expect(within(chooser).getByText('2 of 10')).toBeInTheDocument();

    await user.click(within(chooser).getByRole('checkbox', { name: /Ops/ }));
    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-marketing',
      'space-research',
      'space-ops',
    ]);

    await user.click(
      within(chooser).getByRole('checkbox', { name: /Marketing/ })
    );
    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-research',
      'space-ops',
    ]);
  });

  it('moves a pin with the arrow keys on its handle', async () => {
    const user = userEvent.setup();
    usePinnedSpacesChooser.setState({ open: true });
    renderRail('/');

    const chooser = await screen.findByRole('dialog', {
      name: 'Add or pin Spaces',
    });
    within(chooser)
      .getByRole('button', { name: 'Move Research, position 2 of 2' })
      .focus();
    await user.keyboard('{ArrowUp}');

    expect(useSpaceStore.getState().pinnedSpaceIdsByUser.local).toEqual([
      'space-research',
      'space-marketing',
    ]);
  });
});

describe('rail helpers', () => {
  it.each([
    ['/', false, true],
    ['/home', false, true],
    ['/settings', false, true],
    ['/', true, false],
    ['/login', false, false],
    ['/signup', false, false],
    ['/session-window/space-1/project-1', false, false],
  ])('shows the rail on %s with install=%s: %s', (path, install, expected) => {
    expect(shouldShowAppRail(path, install)).toBe(expected);
  });

  it.each([
    ['/', 'space', 'space'],
    ['/', 'home', 'home'],
    ['/home', 'space', 'home'],
    ['/settings', 'home', 'settings'],
    ['/history', 'space', null],
  ] as const)('maps %s with %s to the %s place', (path, shellPlace, place) => {
    expect(getAppRailPlace(path, shellPlace)).toBe(place);
  });

  it.each([
    ['Research', 'R'],
    ['  marketing', 'M'],
    ['研究', '研'],
    ['🚀 Launch', '🚀'],
    ['', '?'],
  ])('uses %j -> %j as the tile initial', (name, initial) => {
    expect(spaceInitial(name)).toBe(initial);
  });
});
