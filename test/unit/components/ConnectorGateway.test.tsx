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
import { SettingsHeaderProvider } from '@/components/Settings/SettingsHeaderContext';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  modelType: 'custom',
  configs: [] as Array<Record<string, unknown>>,
  configsLoading: false,
  configsHydrated: true,
  language: 'en',
  webSearchLabel: 'Web search',
  installed: {} as Record<string, boolean>,
  checkAgentTool: vi.fn(),
  fetchCapabilities: vi.fn(),
  fetchInstalled: vi.fn(),
  get: vi.fn(),
  handleUninstall: vi.fn(),
  saveEnvAndConfig: vi.fn(),
  translate: (key: string) =>
    (
      ({
        'layout.connectors': 'Connectors',
        'connectors.connected': 'Connected',
        'connectors.not-connected': 'Not connected',
        'connectors.loading': 'Loading...',
        'connectors.source-built-in': 'Built-in',
        'connectors.web-search': mocks.webSearchLabel,
        'connectors.web-search-desc':
          'Choose Querit or Google for browser and research tasks.',
        'connectors.querit-configuration-title': 'Querit authentication',
      }) as Record<string, string>
    )[key] || key,
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: mocks.translate,
    i18n: { language: mocks.language, changeLanguage: vi.fn() },
  }),
}));

// Connector settings and tool servers are read from this device.
vi.mock('@/lib/deviceSettings', () => ({
  SAVED_VALUE_MARKER: '[saved on this device]',
  TOOL_SERVER_LOCAL: 1,
  TOOL_SERVER_REMOTE: 2,
  listToolServers: vi.fn().mockResolvedValue([]),
  listConnectorSettings: vi.fn().mockResolvedValue([]),
  noteConnectorConnected: vi.fn(),
  removeToolServer: vi.fn(),
  saveToolServer: vi.fn(),
  setToolServerEnabled: vi.fn(),
}));

vi.mock('@/api/connectors', () => ({
  disconnectProvider: vi.fn(),
  fetchConnectedProviders: vi.fn().mockResolvedValue([]),
  fetchConnectorProvider: vi.fn(),
  fetchConnectorProviders: vi.fn().mockResolvedValue({ providers: [] }),
  invalidateConnectorProvidersCache: vi.fn(),
  prefetchConnectorProviders: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/api/http', () => ({
  fetchPost: vi.fn(),
  proxyFetchDelete: vi.fn(),
  proxyFetchGet: mocks.get,
  proxyFetchPost: vi.fn(),
  proxyFetchPut: vi.fn(),
}));

vi.mock('@/hooks/useIntegrationManagement', () => ({
  useIntegrationManagement: () => ({
    installed: mocks.installed,
    configs: mocks.configs,
    configsLoading: mocks.configsLoading,
    configsHydrated: mocks.configsHydrated,
    fetchInstalled: mocks.fetchInstalled,
    saveEnvAndConfig: mocks.saveEnvAndConfig,
    handleUninstall: mocks.handleUninstall,
  }),
}));

vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({
    checkAgentTool: mocks.checkAgentTool,
    modelType: mocks.modelType,
  }),
}));

vi.mock('@/store/serverCapabilityStore', () => ({
  useServerCapabilityStore: (
    selector: (state: Record<string, unknown>) => unknown
  ) =>
    selector({
      status: 'ready',
      fetchCapabilities: mocks.fetchCapabilities,
      isConnectorGatewayEnabled: () => false,
    }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function renderGateway() {
  return render(
    <MemoryRouter>
      <SettingsHeaderProvider activeSection="connectors">
        <ConnectorGateway />
      </SettingsHeaderProvider>
    </MemoryRouter>
  );
}

describe('ConnectorGateway Web search visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.modelType = 'custom';
    mocks.configs = [];
    mocks.configsLoading = false;
    mocks.configsHydrated = true;
    mocks.language = 'en';
    mocks.webSearchLabel = 'Web search';
    mocks.installed = {};
    mocks.fetchCapabilities.mockResolvedValue(undefined);
    mocks.fetchInstalled.mockResolvedValue(undefined);
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/v1/config/info') return Promise.resolve({});
      return Promise.resolve([]);
    });
  });

  it('keeps unconfigured Web search visible and opens its settings', async () => {
    const user = userEvent.setup();
    renderGateway();

    const webSearch = await screen.findByRole('button', {
      name: 'Web search',
    });
    const row = webSearch.closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('Not connected')).toBeInTheDocument();

    await user.click(webSearch);

    expect(
      await screen.findByRole('heading', { name: 'Querit authentication' })
    ).toBeInTheDocument();
  });

  it('keeps managed-model Web search connected by default', async () => {
    mocks.modelType = 'cloud';
    renderGateway();

    const webSearch = await screen.findByRole('button', {
      name: 'Web search',
    });
    const row = webSearch.closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('Connected')).toBeInTheDocument();
  });

  it.each([{}, { Search: { env_vars: [], toolkit: 'search' } }])(
    'keeps the same Web search row through a delayed catalog response: %j',
    async (catalog) => {
      let resolveCatalog!: (value: unknown) => void;
      const pendingCatalog = new Promise((resolve) => {
        resolveCatalog = resolve;
      });
      mocks.get.mockImplementation((url: string) =>
        url === '/api/v1/config/info' ? pendingCatalog : Promise.resolve([])
      );
      const { unmount } = renderGateway();

      expect(
        screen.queryByRole('button', { name: 'Web search' })
      ).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Loading...');
      await act(async () => resolveCatalog(catalog));
      expect(
        screen.getAllByRole('button', { name: 'Web search' })
      ).toHaveLength(1);

      unmount();
      mocks.get.mockImplementation(() => new Promise(() => {}));
      renderGateway();
      expect(
        screen.queryByRole('button', { name: 'Web search' })
      ).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Loading...');
    }
  );

  it('keeps Web search visible when the catalog fails', async () => {
    let rejectCatalog!: (error: Error) => void;
    const pendingCatalog = new Promise((_resolve, reject) => {
      rejectCatalog = reject;
    });
    mocks.get.mockImplementation((url: string) =>
      url === '/api/v1/config/info' ? pendingCatalog : Promise.resolve([])
    );
    renderGateway();
    expect(
      screen.queryByRole('button', { name: 'Web search' })
    ).not.toBeInTheDocument();

    await act(async () => rejectCatalog(new Error('Catalog unavailable')));

    expect(screen.getByText('Catalog unavailable')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Web search' }).closest('tr')
    ).toBeVisible();
  });

  it('refreshes the seeded Web search label after a locale change', async () => {
    const view = renderGateway();
    await act(async () => {});
    mocks.language = 'de';
    mocks.webSearchLabel = 'Websuche';
    view.rerender(
      <MemoryRouter>
        <SettingsHeaderProvider activeSection="connectors">
          <ConnectorGateway />
        </SettingsHeaderProvider>
      </MemoryRouter>
    );
    expect(
      await screen.findByRole('button', { name: 'Websuche' })
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull();
  });

  it('keeps the initial list in its loading state until connector status is known', async () => {
    mocks.configsLoading = true;
    mocks.configsHydrated = false;
    const view = renderGateway();
    expect(
      screen.queryByRole('button', { name: 'Web search' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading...');

    mocks.configsLoading = false;
    mocks.configsHydrated = true;
    mocks.configs = [{ config_name: 'QUERIT_ENABLED', config_value: 'true' }];
    view.rerender(
      <MemoryRouter>
        <SettingsHeaderProvider activeSection="connectors">
          <ConnectorGateway />
        </SettingsHeaderProvider>
      </MemoryRouter>
    );
    const row = (
      await screen.findByRole('button', { name: 'Web search' })
    ).closest('tr')!;
    expect(within(row).getByText('Connected')).toBeVisible();
  });

  it('keeps a known Web search status stable during a background refresh', async () => {
    mocks.configs = [{ config_name: 'QUERIT_ENABLED', config_value: 'true' }];
    const view = renderGateway();
    const row = (
      await screen.findByRole('button', { name: 'Web search' })
    ).closest('tr')!;
    expect(within(row).getByText('Connected')).toBeVisible();

    mocks.configsLoading = true;
    view.rerender(
      <MemoryRouter>
        <SettingsHeaderProvider activeSection="connectors">
          <ConnectorGateway />
        </SettingsHeaderProvider>
      </MemoryRouter>
    );

    expect(within(row).getByText('Connected')).toBeVisible();
    expect(within(row).queryByText('Loading...')).not.toBeInTheDocument();
  });
});
