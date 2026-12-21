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
import { afterEach, describe, expect, it, vi } from 'vitest';

const { host, getUser } = vi.hoisted(() => ({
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

vi.mock('@/host', () => ({ useHost: () => host }));
vi.mock('@stackframe/react', () => ({ useStackApp: () => null }));
vi.mock('@/api/http', () => ({ proxyFetchGet: getUser }));
vi.mock('@/lib/events/appEvents', () => ({ recordSignInFailed: vi.fn() }));
vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({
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
  const button = await screen.findByRole('button', { name: 'Log in' });
  fireEvent.click(button);
  return { button, open };
}

describe('Desktop login', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('keeps progress inside the same button and allows retry on return', async () => {
    const { button, open } = await openLogin();
    expect(
      screen.getByRole('heading', { name: 'Welcome to Eigent' })
    ).toBeVisible();
    expect(screen.getByText('Log in to your account')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Logging in…', busy: true })
    ).toBe(button);
    expect(button).toContainElement(screen.getByText('Logging in…'));
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);

    fireEvent.focus(window);
    expect(button).toHaveAccessibleName('Log in');
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('allows retry if the external browser never opens', async () => {
    const { button, open } = await openLogin();
    fireEvent.focus(window);
    vi.useFakeTimers();
    fireEvent.click(button);
    expect(button).toHaveAccessibleName('Logging in…');
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(button).toHaveAccessibleName('Log in');
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(3);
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
    expect(button).toHaveAccessibleName('Log in');
    fireEvent.click(button);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
