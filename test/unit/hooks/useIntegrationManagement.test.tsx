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

import { useIntegrationManagement } from '@/hooks/useIntegrationManagement';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  email: '',
  get: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  serverGet: vi.fn(),
  serverPost: vi.fn(),
  serverPut: vi.fn(),
  serverDelete: vi.fn(),
  checkAgentTool: vi.fn(),
}));

vi.mock('@/api/http', () => ({
  proxyFetchGet: mocks.serverGet,
  proxyFetchPost: mocks.serverPost,
  proxyFetchPut: mocks.serverPut,
  proxyFetchDelete: mocks.serverDelete,
  fetchPost: vi.fn(),
  fetchDelete: vi.fn(),
}));
vi.mock('@/lib/deviceSettings', () => ({
  listConnectorSettings: mocks.get,
  saveConnectorSetting: mocks.save,
  removeConnectorSettings: mocks.remove,
}));
vi.mock('@/host', () => ({ useHost: () => null }));
vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({
    email: mocks.email,
    modelType: 'custom',
    checkAgentTool: mocks.checkAgentTool,
  }),
}));

const items: Parameters<typeof useIntegrationManagement>[0] = [];
const configs = [{ config_name: 'QUERIT_ENABLED', config_value: 'true' }];
let userNumber = 0;

describe('integration configuration snapshot hydration', () => {
  beforeEach(() => {
    mocks.email = `connector-test-${++userNumber}@example.com`;
    mocks.get.mockReset().mockResolvedValue(configs);
    mocks.save.mockReset().mockResolvedValue(undefined);
    mocks.remove.mockReset().mockResolvedValue(undefined);
    [
      mocks.serverGet,
      mocks.serverPost,
      mocks.serverPut,
      mocks.serverDelete,
    ].forEach((mock) => mock.mockReset());
  });

  it('reads connector settings from this device and not from the server', async () => {
    const { result } = renderHook(() => useIntegrationManagement(items));
    await waitFor(() => expect(result.current.configsLoading).toBe(false));

    expect(result.current.configs).toEqual(configs);
    expect(mocks.serverGet).not.toHaveBeenCalled();
  });

  it('saves a connector value on this device only', async () => {
    const { result } = renderHook(() => useIntegrationManagement(items));
    await waitFor(() => expect(result.current.configsLoading).toBe(false));

    await act(() =>
      result.current.saveEnvAndConfig('Slack', 'SLACK_BOT_TOKEN', 'typed-value')
    );

    expect(mocks.save).toHaveBeenCalledWith(
      'Slack',
      'SLACK_BOT_TOKEN',
      'typed-value',
      { runtime: true }
    );
    expect(mocks.serverPost).not.toHaveBeenCalled();
    expect(mocks.serverPut).not.toHaveBeenCalled();
  });

  it('shows a connector as connected from its saved setting, also one known by name only', async () => {
    const saved = [
      {
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: 'x',
      },
      { config_group: '', config_name: 'LARK_APP_ID', config_value: 'x' },
    ];
    mocks.get.mockResolvedValue(saved);
    const connectors = ['Slack', 'Lark', 'Github'].map((key) => ({
      key,
      name: key,
      desc: '',
      env_vars: key === 'Lark' ? ['LARK_APP_ID', 'LARK_APP_SECRET'] : [],
      onInstall: () => undefined,
    }));

    const { result } = renderHook(() => useIntegrationManagement(connectors));

    await waitFor(() =>
      expect(result.current.installed).toEqual({
        Slack: true,
        Lark: true,
        Github: false,
      })
    );
  });

  it.each([
    ['the note of a completed sign-in', false, true],
    ['text typed into an earlier version', true, false],
  ])(
    'shows Notion from %s: runtime %s, connected %s',
    async (_name, runtime, connected) => {
      mocks.get.mockResolvedValue([
        {
          config_group: 'Notion',
          config_name: 'MCP_REMOTE_CONFIG_DIR',
          config_value: 'x',
          runtime,
        },
      ]);
      const connectors = [
        {
          key: 'Notion',
          name: 'Notion',
          desc: '',
          env_vars: ['MCP_REMOTE_CONFIG_DIR'],
          onInstall: () => undefined,
        },
      ];

      const { result } = renderHook(() => useIntegrationManagement(connectors));

      await waitFor(() => expect(result.current.configs).toHaveLength(1));
      expect(result.current.installed).toEqual({ Notion: connected });
    }
  );

  it('removes every setting of a connector from this device on disconnect', async () => {
    mocks.get.mockResolvedValue([
      { config_group: 'Lark', config_name: 'LARK_APP_ID', config_value: 'x' },
      {
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: 'x',
      },
    ]);
    const lark = {
      key: 'Lark',
      name: 'Lark',
      desc: '',
      env_vars: ['LARK_APP_ID', 'LARK_APP_SECRET'],
      onInstall: () => undefined,
    };
    const connectors = [lark];
    const { result } = renderHook(() => useIntegrationManagement(connectors));
    await waitFor(() => expect(result.current.configs).toHaveLength(2));

    await act(() => result.current.handleUninstall(lark));

    expect(mocks.remove).toHaveBeenCalledWith([
      'LARK_APP_ID',
      'LARK_APP_SECRET',
    ]);
    expect(mocks.serverDelete).not.toHaveBeenCalled();
    expect(result.current.configs).toEqual([
      {
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: 'x',
      },
    ]);
  });

  it('provides cached configuration on the first render when reopening for the same user', async () => {
    const initial = renderHook(() => useIntegrationManagement(items));
    await waitFor(() =>
      expect(initial.result.current.configsLoading).toBe(false)
    );
    expect(initial.result.current.configsHydrated).toBe(true);
    initial.unmount();
    mocks.get.mockClear();

    const frames: Array<{
      configs: unknown[];
      loading: boolean;
      hydrated: boolean;
    }> = [];
    renderHook(() => {
      const state = useIntegrationManagement(items);
      frames.push({
        configs: state.configs,
        loading: state.configsLoading,
        hydrated: state.configsHydrated,
      });
      return state;
    });

    expect(frames[0]).toEqual({ configs, loading: false, hydrated: true });
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it('does not expose another user’s cached configuration on mount', async () => {
    const initial = renderHook(() => useIntegrationManagement(items));
    await waitFor(() =>
      expect(initial.result.current.configsLoading).toBe(false)
    );
    initial.unmount();
    mocks.email = 'different-connector-user@example.com';
    mocks.get.mockImplementation(() => new Promise(() => {}));

    const frames: Array<{
      configs: unknown[];
      loading: boolean;
      hydrated: boolean;
    }> = [];
    renderHook(() => {
      const state = useIntegrationManagement(items);
      frames.push({
        configs: state.configs,
        loading: state.configsLoading,
        hydrated: state.configsHydrated,
      });
      return state;
    });

    expect(frames[0]).toEqual({
      configs: [],
      loading: true,
      hydrated: false,
    });
  });
});
