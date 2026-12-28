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

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  autoLogin: vi.fn(),
  visits: [] as string[],
}));

vi.mock('@/api/http', () => ({ proxyFetchPost: mocks.autoLogin }));
vi.mock('@/client/platform', () => ({ isDesktop: () => false }));
vi.mock('@/lib/projectCache', () => ({
  clearAllCachedProjects: () => Promise.resolve(),
}));
vi.mock('@/store/spaceStore', () => {
  const state = {
    resetForUser: () => undefined,
    ensureLegacySpace: () => undefined,
    hydrateFromServer: () => Promise.resolve(),
  };
  return { useSpaceStore: { getState: () => state } };
});
vi.mock('@/components/Layout', async () => {
  const { Outlet } = await import('react-router-dom');
  return { default: () => <Outlet /> };
});
vi.mock('@/routers/WorkspaceSettingsRouteLayout', async () => {
  const { Outlet } = await import('react-router-dom');
  return { default: () => <Outlet /> };
});
vi.mock('@/routers/LegacyRouteCompatibility', () => ({
  LegacyRouteRedirect: () => null,
  LegacySettingRedirect: () => null,
}));
vi.mock('@/pages/Workspace', () => ({ default: () => null }));
vi.mock('@/pages/Home', () => ({ default: () => null }));
vi.mock('@/pages/Settings', () => ({ default: () => <p>settings page</p> }));
vi.mock('@/pages/SignUp', () => ({ default: () => null }));
vi.mock('@/pages/NotFound', () => ({ default: () => null }));
vi.mock('@/pages/RemoteControl', () => ({ default: () => null }));
vi.mock('@/pages/SessionWindow', () => ({ default: () => null }));
vi.mock('@/pages/Login', () => ({ default: () => <p>sign-in page</p> }));
vi.mock('@/components/Workspace/SpaceWorkspacePage', () => ({}));

function LocationLog() {
  const { pathname, search } = useLocation();
  const path = `${pathname}${search}`;
  if (mocks.visits.at(-1) !== path) mocks.visits.push(path);
  return null;
}

/** The router reads the local-mode flag when it loads. */
async function openSettings(localMode: boolean) {
  vi.resetModules();
  vi.stubEnv('VITE_USE_LOCAL_PROXY', localMode ? 'true' : '');
  const { useAuthStore } = await import('@/store/authStore');
  const { default: AppRoutes } = await import('@/routers');
  useAuthStore
    .getState()
    .setAuth({ token: 'token-1', email: 'a@x', username: '', user_id: 7 });
  render(
    <MemoryRouter initialEntries={['/settings?tab=models']}>
      <LocationLog />
      <AppRoutes />
    </MemoryRouter>
  );
  await screen.findByText('settings page');
  return useAuthStore;
}

describe('signed-in pages after a sign-out', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.visits.length = 0;
    mocks.autoLogin
      .mockReset()
      .mockResolvedValue({ token: 'token-2', email: 'a@x', user_id: 7 });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it.each([
    ['cloud', false],
    ['local', true],
  ])(
    'opens the sign-in page once when the server refuses the token (%s mode)',
    async (_mode, localMode) => {
      const useAuthStore = await openSettings(localMode);
      act(() => useAuthStore.getState().signOutRejectedToken('token-1'));

      await screen.findByText('sign-in page');
      // Give a wrong automatic sign-in the chance to answer.
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(mocks.visits).toEqual([
        '/settings?tab=models',
        '/login?redirect=%2Fsettings%3Ftab%3Dmodels',
      ]);
      expect(mocks.autoLogin).not.toHaveBeenCalled();
      expect(useAuthStore.getState().token).toBeNull();
    }
  );

  it('still signs in on its own in local mode after any other sign-out', async () => {
    const useAuthStore = await openSettings(true);
    act(() => useAuthStore.getState().logout());

    await waitFor(() => expect(useAuthStore.getState().token).toBe('token-2'));
    expect(mocks.autoLogin).toHaveBeenCalledTimes(1);
  });
});
