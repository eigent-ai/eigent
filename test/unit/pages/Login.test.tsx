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

import Login from '@/pages/Login';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, host, getUser } = vi.hoisted(() => ({
  auth: { signInRejected: false },
  host: {
    electronAPI: { getPlatform: () => 'darwin' },
    ipcRenderer: {
      invoke: vi.fn().mockResolvedValue('eigent://auth/callback'),
      on: vi.fn(),
      off: vi.fn(),
    },
  },
  getUser: vi.fn(),
}));

const useHost = vi.hoisted(() => vi.fn());
vi.mock('@/host', () => ({ useHost }));
vi.mock('@stackframe/react', () => ({ useStackApp: () => null }));
vi.mock('@/api/http', () => ({ proxyFetchGet: getUser }));
vi.mock('@/lib/events/appEvents', () => ({ recordSignInFailed: vi.fn() }));
vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({
    ...auth,
    setAuth: vi.fn(),
    setLocalProxyValue: vi.fn(),
    setModelType: vi.fn(),
  }),
}));

async function openLogin() {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  render(
    <MemoryRouter initialEntries={['/login']}>
      <Login />
    </MemoryRouter>
  );
  const button = await screen.findByRole('button', {
    name: 'Log in to your account',
  });
  fireEvent.click(button);
  return { button, open };
}

describe('Login', () => {
  beforeEach(() => {
    useHost.mockReturnValue(host);
    auth.signInRejected = false;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('keeps progress inside the same button and allows retry on return', async () => {
    const { button, open } = await openLogin();
    expect(
      screen.getByRole('heading', { name: 'Welcome to Eigent' })
    ).toBeVisible();
    expect(screen.queryByText('Log in to your account')).toBeNull();
    expect(
      screen.getByRole('button', {
        name: 'Continue in your browser',
        busy: true,
      })
    ).toBe(button);
    expect(button).toContainElement(
      screen.getByText('Continue in your browser')
    );
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);

    fireEvent.focus(window);
    expect(button).toHaveAccessibleName('Continue in your browser');
    expect(button).toHaveAttribute('aria-busy', 'false');
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(2);
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('says why the app signed out until a new sign-in starts', async () => {
    auth.signInRejected = true;
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Login />
      </MemoryRouter>
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your login is no longer valid. Log in again to continue.'
    );
    vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(
      screen.getByRole('button', { name: 'Log in to your account' })
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('allows retry if the external browser never opens', async () => {
    const { button, open } = await openLogin();
    fireEvent.focus(window);
    vi.useFakeTimers();
    fireEvent.click(button);
    expect(button).toHaveAccessibleName('Continue in your browser');
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(button).toHaveAttribute('aria-busy', 'false');
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('shows the redirect on the web without opening another tab', async () => {
    useHost.mockReturnValue(null);
    const assign = vi.fn();
    vi.stubGlobal('location', { origin: window.location.origin, assign });
    const { button, open } = await openLogin();
    expect(button).toHaveAccessibleName('Redirecting…');
    expect(assign).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps the button busy during the callback and displays a retryable error', async () => {
    const { button, open } = await openLogin();
    const callback = host.ipcRenderer.on.mock.calls.find(
      ([name]) => name === 'auth-token-received'
    )![1];
    let rejectUser!: (error: Error) => void;
    getUser.mockReturnValueOnce(
      new Promise<never>((_, reject) => {
        rejectUser = reject;
      })
    );
    let result: Promise<void>;
    act(() => {
      result = callback(null, 'test-token');
    });
    fireEvent.focus(window);
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
    expect(button).toHaveAccessibleName('Logging in…');

    vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      rejectUser(new Error('offline'));
      await result;
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Login failed, please try again'
    );
    expect(button).toHaveAccessibleName('Log in to your account');
    fireEvent.click(button);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
