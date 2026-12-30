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

import HomeVersionStatus from '@/components/Home/HomeVersionStatus';
import { useDesktopUpdater } from '@/hooks/useDesktopUpdater';
import { HostProvider } from '@/host';
import {
  resetDesktopUpdateStore,
  useDesktopUpdateStore,
} from '@/store/updateStore';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/service/updateCheckActivity', () => ({
  isLocalTaskRunning: vi.fn(async () => false),
}));

function Home() {
  useDesktopUpdater();
  return <HomeVersionStatus />;
}

describe('Home version status', () => {
  const listeners = new Map<string, (...args: any[]) => void>();
  let checkForUpdate: () => Promise<unknown>;
  const ipcRenderer = {
    invoke: vi.fn((channel: string) => {
      if (channel === 'get-app-version') return Promise.resolve('1.0.14');
      if (channel === 'check-update') return checkForUpdate();
      return Promise.resolve(undefined);
    }),
    on: vi.fn((channel: string, listener: (...args: any[]) => void) => {
      listeners.set(channel, listener);
    }),
    off: vi.fn(),
  };

  const renderHome = (withIpc = true) =>
    render(
      <HostProvider
        host={{
          electronAPI: null,
          ipcRenderer: withIpc ? ipcRenderer : null,
        }}
      >
        <Home />
      </HostProvider>
    );

  /** The main process names the version in an event, then answers the check. */
  const answerCheck = (version: string, updateAvailable: boolean) => {
    checkForUpdate = async () => {
      listeners.get('update-can-available')?.(
        {},
        { update: updateAvailable, version: '1.0.14', newVersion: version }
      );
      return { updateAvailable, version };
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    sessionStorage.clear();
    resetDesktopUpdateStore();
  });

  it('says when the installed version is the latest one', async () => {
    answerCheck('1.0.14', false);
    renderHome();

    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    expect(screen.getByText('Installed version 1.0.14')).toBeInTheDocument();
    expect(screen.getByText('Latest version 1.0.14')).toBeInTheDocument();
  });

  it('keeps both versions on screen while an update downloads and installs', async () => {
    answerCheck('1.0.15', true);
    renderHome();

    expect(
      await screen.findByText('New version available')
    ).toBeInTheDocument();

    const steps = [
      () => useDesktopUpdateStore.getState().setProgress(40),
      () => useDesktopUpdateStore.getState().setError('offline'),
      () => useDesktopUpdateStore.getState().setDownloaded(),
      () => useDesktopUpdateStore.getState().setInstalling(),
    ];
    for (const step of steps) {
      act(step);
      expect(screen.getByText('Installed version 1.0.14')).toBeInTheDocument();
      expect(screen.getByText('Latest version 1.0.15')).toBeInTheDocument();
      expect(screen.getByText('New version available')).toBeInTheDocument();
    }
  });

  it('shows the installed version while the first check runs', async () => {
    checkForUpdate = () => new Promise(() => {});
    renderHome();

    expect(
      await screen.findByText('Installed version 1.0.14')
    ).toBeInTheDocument();
    expect(screen.getByText('Checking for updates…')).toBeInTheDocument();
    expect(screen.queryByText(/^Latest version/)).not.toBeInTheDocument();
  });

  it.each([
    ['answers nothing', async () => null],
    ['is rejected', () => Promise.reject(new Error('offline'))],
  ])('does not claim to be up to date when the check %s', async (_, check) => {
    checkForUpdate = check;
    renderHome();

    expect(await screen.findByText('Update check failed')).toBeInTheDocument();
    expect(screen.getByText('Installed version 1.0.14')).toBeInTheDocument();
    expect(screen.queryByText(/^Latest version/)).not.toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
  });

  it('keeps the last known version, without a verdict, when a later check fails', async () => {
    answerCheck('1.0.14', false);
    renderHome();
    await screen.findByText('Up to date');

    act(() => useDesktopUpdateStore.getState().recordCheck(null));

    expect(screen.getByText('Latest version 1.0.14')).toBeInTheDocument();
    expect(screen.getByText('Update check failed')).toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
  });

  it.each([
    ['older than this test build', '1.0.13'],
    ['newer, but not for this computer', '1.0.15'],
  ])('gives no verdict when the latest release is %s', async (_, latest) => {
    answerCheck(latest, false);
    renderHome();

    expect(
      await screen.findByText(`Latest version ${latest}`)
    ).toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
    expect(screen.queryByText('New version available')).not.toBeInTheDocument();
  });

  it('shows nothing in a browser, where no version is installed', async () => {
    const { container } = renderHome(false);

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
