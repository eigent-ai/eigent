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

import UpdateNoticeDialog from '@/components/Dialog/UpdateNoticeDialog';
import { HostProvider } from '@/host';
import {
  resetDesktopUpdateStore,
  useDesktopUpdateStore,
} from '@/store/updateStore';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

describe('UpdateNoticeDialog', () => {
  const renderNotice = (platform: string) =>
    render(
      <HostProvider
        host={{
          electronAPI: { getPlatform: () => platform },
          ipcRenderer: null,
        }}
      >
        <UpdateNoticeDialog />
      </HostProvider>
    );
  const setPhase = (setter: 'setDownloaded' | 'setInstalling') =>
    act(() => useDesktopUpdateStore.getState()[setter]());

  beforeEach(() => {
    resetDesktopUpdateStore();
  });

  it('says on macOS that Eigent will close and reopen by itself', () => {
    renderNotice('darwin');
    setPhase('setDownloaded');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    setPhase('setInstalling');
    const notice = screen.getByRole('alertdialog', { name: 'Updating Eigent' });
    expect(notice).toHaveAccessibleDescription(
      /close and reopen by itself in about a minute/
    );
  });

  it('stays open on Escape and goes away when the update fails', () => {
    renderNotice('darwin');
    setPhase('setInstalling');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    act(() => useDesktopUpdateStore.getState().setError('offline'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('says on Windows that the installer opens and what it does', () => {
    renderNotice('win32');
    setPhase('setInstalling');
    const notice = screen.getByRole('alertdialog', { name: 'Updating Eigent' });
    expect(notice).toHaveAccessibleDescription(
      /installer will open\. The installer removes this version, then unpacks the new one/
    );
  });

  it('is not shown on linux', () => {
    renderNotice('linux');
    setPhase('setInstalling');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
