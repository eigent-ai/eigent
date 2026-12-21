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

import Layout from '@/components/Layout';
import AppShellLayout from '@/components/Layout/AppShellLayout';
import { useAuthStore } from '@/store/authStore';
import { useInstallationStore } from '@/store/installationStore';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

vi.mock('@/hooks/useInstallationSetup', () => ({
  useInstallationSetup: vi.fn(),
}));
vi.mock('@/hooks/useDesktopUpdater', () => ({ useDesktopUpdater: vi.fn() }));
vi.mock('@/components/InstallStep/InstallDependencies', () => ({
  InstallDependencies: () => <div>Installing</div>,
}));
vi.mock('@/components/Layout/AppCommandProvider', () => ({
  useAppCommand: () => vi.fn(),
}));

it('enters when ready and leaves later page mounts visible without replaying', () => {
  useAuthStore.setState({ initState: 'done', isFirstLaunch: false });
  useInstallationStore.setState({ isBackendReady: false });
  const { container } = render(
    <MemoryRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route
            index
            element={
              <AppShellLayout sidebar="Sidebar">
                <Link to="/settings">Open preferences</Link>
              </AppShellLayout>
            }
          />
          <Route
            path="/settings"
            element={
              <AppShellLayout sidebar="Preferences">
                Settings page
              </AppShellLayout>
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>
  );
  expect(screen.getByText('Installing')).toBeVisible();
  expect(container.querySelector('[data-ds-enter]')).toBeNull();

  act(() => useInstallationStore.setState({ isBackendReady: true }));
  const shell = container.querySelector('[data-ds-enter]')!;
  expect(shell.querySelector('#titlebar')).toHaveAttribute(
    'data-ds-enter-step',
    '1'
  );
  expect(shell.querySelector('[data-app-rail]')).toHaveAttribute(
    'data-ds-enter-step',
    '2'
  );
  expect(screen.getByText('Sidebar')).toHaveAttribute(
    'data-ds-enter-step',
    '2'
  );
  const link = screen.getByText('Open preferences');
  const content = link.closest('[data-ds-enter-step="3"]')!;
  expect(content).toBeInTheDocument();
  fireEvent(
    content,
    Object.assign(new Event('animationend', { bubbles: true }), {
      animationName: 'ds-enter-fade',
    })
  );
  expect(shell).not.toHaveAttribute('data-ds-enter');
  fireEvent.click(link);
  expect(screen.getByText('Settings page')).toBeVisible();
  expect(container.querySelector('[data-ds-enter]')).toBeNull();
});
