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

import type { AppHost } from '@/host';
import { act, render, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TOKEN_URL = 'https://api.stack-auth.com/api/v1/auth/oauth/token';

const mocks = vi.hoisted(() => ({
  proxyFetchPost: vi.fn(),
  proxyFetchGet: vi.fn(),
}));

vi.mock('@/api/http', () => ({
  proxyFetchPost: mocks.proxyFetchPost,
  proxyFetchGet: mocks.proxyFetchGet,
}));
vi.mock('@stackframe/react', () => ({
  useStackApp: () => ({ signInWithOAuth: vi.fn() }),
}));
vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({
    setAuth: vi.fn(),
    setModelType: vi.fn(),
    setLocalProxyValue: vi.fn(),
    setInitState: vi.fn(),
    setIsFirstLaunch: vi.fn(),
    initState: 'done',
  }),
}));
vi.mock('@/lib/events/appEvents', () => ({
  recordSignInFailed: vi.fn(),
  recordSignUpFailed: vi.fn(),
}));
vi.mock('@/lib', () => ({
  SITE_URL: 'https://www.example.com',
  hasStackKeys: () =>
    Boolean(
      import.meta.env.VITE_STACK_PROJECT_ID &&
      import.meta.env.VITE_STACK_PUBLISHABLE_CLIENT_KEY &&
      import.meta.env.VITE_STACK_SECRET_SERVER_KEY
    ),
}));
vi.mock('@/components/WindowControls', () => ({ default: () => null }));

type CodeListener = (event: unknown, code: string) => Promise<void> | void;

function createHost() {
  const listeners = new Map<string, CodeListener>();
  const host = {
    ipcRenderer: {
      on: (channel: string, listener: CodeListener) => {
        listeners.set(channel, listener);
      },
      off: (channel: string) => {
        listeners.delete(channel);
      },
      invoke: vi.fn().mockResolvedValue(undefined),
    },
  } as unknown as AppHost;
  return { host, listeners };
}

async function deliverSignInCode(
  loadPage: () => Promise<{ default: ComponentType }>,
  route: string,
  code: string
) {
  // Modules are reset per test, so take the provider from the same module
  // graph as the page.
  const { HostProvider } = await import('@/host');
  const Page = (await loadPage()).default;
  const { host, listeners } = createHost();
  render(
    <HostProvider host={host}>
      <MemoryRouter initialEntries={[route]}>
        <Page />
      </MemoryRouter>
    </HostProvider>
  );
  const listener = listeners.get('auth-code-received');
  expect(listener).toBeDefined();
  await act(async () => {
    await listener!({}, code);
  });
}

const PAGES = [
  ['Login', '/login', () => import('@/pages/Login')],
  ['SignUp', '/signup', () => import('@/pages/SignUp')],
] as const;

describe('sign-in code exchange follows the build settings', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    mocks.proxyFetchPost.mockReset().mockResolvedValue({
      code: 0,
      email: 'user@example.com',
      token: 'app-token',
    });
    fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ access_token: 'stack-access-token' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_USE_LOCAL_PROXY', '');
    vi.stubEnv('VITE_PROXY_URL', 'https://app.example.com');
    vi.stubEnv('VITE_STACK_SECRET_SERVER_KEY', 'placeholder');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it.each(PAGES)(
    '%s redeems the code against the configured project',
    async (_name, route, loadPage) => {
      vi.stubEnv('VITE_STACK_PROJECT_ID', 'project-under-test');
      vi.stubEnv('VITE_STACK_PUBLISHABLE_CLIENT_KEY', 'publishable-under-test');
      localStorage.setItem('stack-oauth-outer-', 'verifier-123');

      await deliverSignInCode(loadPage, route, 'code-123');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(TOKEN_URL);
      const body = init.body as URLSearchParams;
      expect(body.get('client_id')).toBe('project-under-test');
      expect(body.get('client_secret')).toBe('publishable-under-test');
      expect(body.get('code')).toBe('code-123');
      expect(body.get('code_verifier')).toBe('verifier-123');

      await waitFor(() =>
        expect(mocks.proxyFetchPost).toHaveBeenCalledWith(
          '/api/v1/login-by_stack?token=stack-access-token',
          expect.objectContaining({ token: 'stack-access-token' })
        )
      );
    }
  );

  it('Login sends no token request when the build has no sign-in project', async () => {
    vi.stubEnv('VITE_STACK_PROJECT_ID', '');
    vi.stubEnv('VITE_STACK_PUBLISHABLE_CLIENT_KEY', '');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await deliverSignInCode(PAGES[0][2], PAGES[0][1], 'code-123');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      error.mock.calls.some((call) =>
        String(call[0]).includes('Sign-in project is not configured')
      )
    ).toBe(true);
  });
});
