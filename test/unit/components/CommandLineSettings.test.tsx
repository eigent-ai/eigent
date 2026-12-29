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

// The Command line access switch in General settings writes or removes
// EIGENT_CLI_ACCESS and asks for a restart only while one is owed.

import { CommandLineSettings } from '@/components/Settings/General/CommandLineSettings';
import { HostProvider } from '@/host';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));

function renderRows(
  options: {
    access?: string | null;
    overrides?: Record<string, unknown>;
  } = {}
) {
  const electronAPI = {
    envRemove: vi.fn().mockResolvedValue({ success: true }),
    envWrite: vi.fn().mockResolvedValue({ success: true }),
    readGlobalEnv: vi.fn().mockResolvedValue({ value: options.access ?? null }),
    restartApp: vi.fn(),
    ...options.overrides,
  };
  render(
    <HostProvider host={{ electronAPI, ipcRenderer: null }}>
      <CommandLineSettings email="test@example.com" />
    </HostProvider>
  );
  return electronAPI;
}

describe('Command line settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing outside the desktop app', () => {
    const { container } = render(
      <HostProvider host={{ electronAPI: null, ipcRenderer: null }}>
        <CommandLineSettings email="test@example.com" />
      </HostProvider>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows CLI access as saved', async () => {
    const api = renderRows({ access: 'true' });
    const toggle = await screen.findByRole('switch', {
      name: 'Command line access',
    });
    expect(toggle).toBeChecked();
    expect(api.readGlobalEnv).toHaveBeenCalledWith('EIGENT_CLI_ACCESS');
  });

  it('turns CLI access on, asks for a restart, and drops it when undone', async () => {
    const user = userEvent.setup();
    const api = renderRows();
    const toggle = await screen.findByRole('switch', {
      name: 'Command line access',
    });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    expect(api.envWrite).toHaveBeenCalledWith('test@example.com', {
      key: 'EIGENT_CLI_ACCESS',
      value: '1',
    });
    expect(toggle).toBeChecked();
    expect(
      screen.getByText('Restart required to apply command line access.')
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Restart to Apply' }));
    expect(api.restartApp).toHaveBeenCalledTimes(1);

    await user.click(toggle);
    expect(api.envRemove).toHaveBeenCalledWith(
      'test@example.com',
      'EIGENT_CLI_ACCESS'
    );
    expect(toggle).not.toBeChecked();
    expect(
      screen.queryByText('Restart required to apply command line access.')
    ).not.toBeInTheDocument();
  });

  it('keeps the switch as it was when saving fails', async () => {
    const user = userEvent.setup();
    renderRows({
      overrides: {
        envWrite: vi.fn().mockResolvedValue({ success: false }),
      },
    });
    const toggle = await screen.findByRole('switch', {
      name: 'Command line access',
    });
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(toastMocks.error).toHaveBeenCalledWith(
      'Could not change command line access.'
    );
  });
});
