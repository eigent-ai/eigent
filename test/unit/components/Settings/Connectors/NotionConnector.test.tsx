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

import ConnectorGateway from '@/components/Settings/Connectors/ConnectorGateway';
import { ConnectorsNavigationProvider } from '@/components/Settings/Connectors/ConnectorsNavigationContext';
import { SettingsHeaderProvider } from '@/components/Settings/SettingsHeaderContext';
import {
  listConnectorSettings,
  resetDeviceSettingsMemory,
  saveConnectorSetting,
} from '@/lib/deviceSettings';
import { useAuthStore } from '@/store/authStore';
import { useServerCapabilityStore } from '@/store/serverCapabilityStore';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  // Built-in connectors are only offered in local mode, which is read once.
  vi.stubEnv('VITE_USE_LOCAL_PROXY', 'true');
  return { brainPost: vi.fn(), serverGet: vi.fn() };
});

vi.mock('@/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/http')>()),
  fetchPost: mocks.brainPost,
  proxyFetchGet: mocks.serverGet,
}));

vi.mock('@/api/brain', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/brain')>()),
  mcpList: vi.fn().mockResolvedValue({ mcpServers: {} }),
}));

const signInAnswer = (success: boolean) => ({
  success,
  tools: success ? ['notion-search'] : [],
  message: 'detail for the log',
  count: success ? 1 : 0,
  toolkit_name: 'NotionMCPToolkit',
});

let userNumber = 0;

function renderNotion() {
  return render(
    <MemoryRouter
      initialEntries={[
        '/settings?tab=connectors&connectorView=add&connectorTarget=builtin:Notion',
      ]}
    >
      <SettingsHeaderProvider activeSection="connectors">
        <ConnectorsNavigationProvider>
          <ConnectorGateway />
        </ConnectorsNavigationProvider>
      </SettingsHeaderProvider>
    </MemoryRouter>
  );
}

const notionSettings = async () =>
  (await listConnectorSettings()).map(
    ({ config_name, config_value, runtime }) => ({
      config_name,
      config_value,
      runtime,
    })
  );

describe('Notion connector in local mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDeviceSettingsMemory();
    useAuthStore.setState({
      email: `notion-${++userNumber}@example.com`,
      user_id: userNumber,
      modelType: 'custom',
    });
    useServerCapabilityStore.setState({
      status: 'ready',
      lastFetchedAt: Date.now(),
      capabilities: { features: { connector_gateway: { enabled: false } } },
      error: null,
    });
    // As the server lists it: the folder of the sign-in is named there.
    mocks.serverGet.mockResolvedValue({
      Notion: {
        env_vars: ['MCP_REMOTE_CONFIG_DIR'],
        toolkit: 'notion_mcp_toolkit',
      },
    });
  });

  it('asks for no value and is connected once the sign-in completes', async () => {
    mocks.brainPost.mockResolvedValue(signInAnswer(true));
    const user = userEvent.setup();
    renderNotion();

    await screen.findByRole('heading', { name: 'Notion', level: 1 });
    expect(screen.queryByText(/MCP_REMOTE_CONFIG_DIR/)).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(mocks.brainPost).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Install' }));

    await waitFor(() =>
      expect(mocks.brainPost).toHaveBeenCalledWith('/install/tool/notion')
    );
    await waitFor(async () =>
      expect(await notionSettings()).toEqual([
        {
          config_name: 'MCP_REMOTE_CONFIG_DIR',
          config_value: 'NotionMCPToolkit',
          runtime: false,
        },
      ])
    );
  });

  it('shows an error and stays not connected when the sign-in does not finish', async () => {
    mocks.brainPost.mockResolvedValue(signInAnswer(false));
    const user = userEvent.setup();
    renderNotion();

    await screen.findByRole('heading', { name: 'Notion', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Install' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not connect to Notion'
    );
    expect(await notionSettings()).toEqual([]);
    const masthead = document.querySelector(
      '[data-connector-profile-masthead]'
    ) as HTMLElement;
    expect(within(masthead).queryByText('Installed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Install' })).toBeEnabled();
  });

  it('drops text saved by an earlier version before the sign-in starts', async () => {
    await saveConnectorSetting('Notion', 'MCP_REMOTE_CONFIG_DIR', 'typed', {
      runtime: true,
    });
    const savedAtSignIn: unknown[] = [];
    mocks.brainPost.mockImplementation(async () => {
      savedAtSignIn.push(await notionSettings());
      return signInAnswer(true);
    });
    const user = userEvent.setup();
    renderNotion();

    await screen.findByRole('heading', { name: 'Notion', level: 1 });
    expect(screen.queryByText('Installed')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(savedAtSignIn).toEqual([[]]));
    await waitFor(async () =>
      expect(await notionSettings()).toMatchObject([{ runtime: false }])
    );
  });
});
