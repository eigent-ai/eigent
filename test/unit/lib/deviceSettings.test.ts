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

import {
  deviceAccount,
  enabledToolServerConfig,
  listConnectorSettings,
  listSubAgentProviders,
  listToolServers,
  noteConnectorConnected,
  removeConnectorSettings,
  removeConnectorValues,
  removeSubAgentProvider,
  removeToolServer,
  resetDeviceSettingsMemory,
  saveConnectorSetting,
  SAVED_VALUE_MARKER,
  saveSubAgentProvider,
  saveToolServer,
  setToolServerEnabled,
  TOOL_SERVER_DISABLED,
  TOOL_SERVER_ENABLED,
  TOOL_SERVER_LOCAL,
  TOOL_SERVER_REMOTE,
} from '@/lib/deviceSettings';
import { modelAccountScope } from '@/lib/modelConfigurationStore';
import {
  pickToolServers,
  toolServerNames,
  toolServerSelection,
  withoutToolServerSettings,
} from '@/lib/toolServerSelection';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  electronAPI: null as any,
  auth: { user_id: 7 as number | null, email: 'person@example.test' },
  serverGet: vi.fn(),
  brainPost: vi.fn(),
  mcpList: vi.fn(),
  mcpInstall: vi.fn(),
  mcpRemove: vi.fn(),
  mcpUpdate: vi.fn(),
}));

vi.mock('@/host/createHost', () => ({
  createHost: () => ({ electronAPI: mocks.electronAPI, ipcRenderer: null }),
}));
vi.mock('@/store/authStore', () => ({
  getAuthStore: () => mocks.auth,
}));
vi.mock('@/api/http', () => ({
  proxyFetchGet: mocks.serverGet,
  fetchPost: mocks.brainPost,
}));
vi.mock('@/api/brain', () => ({
  mcpList: mocks.mcpList,
  mcpInstall: mocks.mcpInstall,
  mcpRemove: mocks.mcpRemove,
  mcpUpdate: mocks.mcpUpdate,
}));

const VALUE = 'unit-test-connector-value-0001';

function desktopApi() {
  return {
    deviceSettingsTakeOver: vi
      .fn()
      .mockResolvedValue({ connectors: 0, tool_servers: 0 }),
    connectorSettingList: vi
      .fn()
      .mockResolvedValue({ storage: 'secure', records: [] }),
    connectorSettingSave: vi.fn().mockResolvedValue(undefined),
    connectorSettingRemove: vi.fn().mockResolvedValue(undefined),
    toolServerList: vi
      .fn()
      .mockResolvedValue({ storage: 'secure', records: [] }),
    toolServerSave: vi.fn(async (request: any) => ({ id: 1, ...request })),
    toolServerSetStatus: vi.fn().mockResolvedValue(undefined),
    toolServerRemove: vi.fn().mockResolvedValue(undefined),
    subAgentProviderList: vi
      .fn()
      .mockResolvedValue({ storage: 'secure', records: [] }),
    subAgentProviderSave: vi.fn().mockResolvedValue(undefined),
    subAgentProviderRemove: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.electronAPI = null;
  mocks.auth = { user_id: 7, email: 'person@example.test' };
  mocks.serverGet.mockResolvedValue({});
  mocks.brainPost.mockResolvedValue({ refreshed: true });
  mocks.mcpList.mockResolvedValue({ mcpServers: {} });
  resetDeviceSettingsMemory();
});

describe('desktop app', () => {
  it('reads and writes connector settings through the host, never the server', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    const scope = await modelAccountScope(mocks.auth);
    const record = {
      id: 'SLACK_BOT_TOKEN',
      config_group: 'Slack',
      config_name: 'SLACK_BOT_TOKEN',
      config_value: SAVED_VALUE_MARKER,
      is_set: true,
      updated_at: '',
    };
    api.connectorSettingList.mockResolvedValue({
      storage: 'secure',
      records: [record],
    });

    expect(await listConnectorSettings()).toEqual([record]);
    await saveConnectorSetting('Slack', 'SLACK_BOT_TOKEN', VALUE, {
      runtime: true,
    });
    await removeConnectorSettings(['SLACK_BOT_TOKEN']);

    expect(api.connectorSettingSave).toHaveBeenCalledWith({
      account_scope: scope,
      config_group: 'Slack',
      config_name: 'SLACK_BOT_TOKEN',
      config_value: VALUE,
      runtime: true,
    });
    expect(api.connectorSettingRemove).toHaveBeenCalledWith({
      account_scope: scope,
      config_names: ['SLACK_BOT_TOKEN'],
      email: 'person@example.test',
    });
    // The only server call is the public list of connector names.
    expect(mocks.serverGet.mock.calls.map((call) => call[0])).toEqual([
      '/api/v1/config/info',
    ]);
  });

  it('notes a connector as set up without replacing a value saved under that name', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;

    await noteConnectorConnected('Notion', 'MCP_REMOTE_CONFIG_DIR', 'note');
    expect(api.connectorSettingSave).toHaveBeenCalledWith(
      expect.objectContaining({
        config_name: 'MCP_REMOTE_CONFIG_DIR',
        config_value: 'note',
        runtime: false,
      })
    );

    api.connectorSettingSave.mockClear();
    api.connectorSettingList.mockResolvedValue({
      storage: 'secure',
      records: [
        {
          id: 'GOOGLE_REFRESH_TOKEN',
          config_group: 'Google Calendar',
          config_name: 'GOOGLE_REFRESH_TOKEN',
          config_value: SAVED_VALUE_MARKER,
          is_set: true,
          updated_at: '',
        },
      ],
    });
    await noteConnectorConnected(
      'Google Calendar',
      'GOOGLE_REFRESH_TOKEN',
      'exists'
    );
    expect(api.connectorSettingSave).not.toHaveBeenCalled();
  });

  it('forgets a value that tools read but keeps a connected note', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    const scope = await modelAccountScope(mocks.auth);
    const saved = (runtime: boolean) => ({
      storage: 'secure',
      records: [
        {
          id: 'MCP_REMOTE_CONFIG_DIR',
          config_group: 'Notion',
          config_name: 'MCP_REMOTE_CONFIG_DIR',
          config_value: SAVED_VALUE_MARKER,
          is_set: true,
          runtime,
          updated_at: '',
        },
      ],
    });

    api.connectorSettingList.mockResolvedValue(saved(false));
    await removeConnectorValues(['MCP_REMOTE_CONFIG_DIR']);
    expect(api.connectorSettingRemove).not.toHaveBeenCalled();

    api.connectorSettingList.mockResolvedValue(saved(true));
    await removeConnectorValues(['MCP_REMOTE_CONFIG_DIR']);
    expect(api.connectorSettingRemove).toHaveBeenCalledWith({
      account_scope: scope,
      config_names: ['MCP_REMOTE_CONFIG_DIR'],
      email: 'person@example.test',
    });
  });

  it('tells the local backend to read connector settings again after a change', async () => {
    mocks.electronAPI = desktopApi();
    const scope = await modelAccountScope(mocks.auth);

    await saveConnectorSetting('Slack', 'SLACK_BOT_TOKEN', VALUE);

    expect(mocks.brainPost).toHaveBeenCalledWith('/device-settings/refresh', {
      device_account: scope,
    });
    expect(JSON.stringify(mocks.brainPost.mock.calls)).not.toContain(VALUE);
  });

  it('saves a setting even when the local backend cannot be reached', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    mocks.brainPost.mockRejectedValue(new Error('not ready'));

    await expect(
      saveConnectorSetting('Slack', 'SLACK_BOT_TOKEN', VALUE)
    ).resolves.toBeUndefined();
    expect(api.connectorSettingSave).toHaveBeenCalledOnce();
  });

  it('takes earlier settings over once, with the connector each name belongs to', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    const scope = await modelAccountScope(mocks.auth);
    mocks.serverGet.mockResolvedValue({
      Slack: { env_vars: ['SLACK_BOT_TOKEN'] },
      Notion: { env_vars: [] },
    });

    await listConnectorSettings();
    await listToolServers();
    await listConnectorSettings();

    expect(api.deviceSettingsTakeOver).toHaveBeenCalledTimes(1);
    expect(api.deviceSettingsTakeOver).toHaveBeenCalledWith({
      account_scope: scope,
      email: 'person@example.test',
      connector_names: {
        NOTION_TOKEN: 'Notion',
        LINKEDIN_ACCESS_TOKEN: 'LinkedIn',
        LINKEDIN_REFRESH_TOKEN: 'LinkedIn',
        SLACK_BOT_TOKEN: 'Slack',
      },
    });
  });

  it('tries the take-over again while the connector names are not known', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    mocks.serverGet.mockRejectedValueOnce(new Error('offline'));

    await listConnectorSettings();
    expect(api.deviceSettingsTakeOver).toHaveBeenLastCalledWith(
      expect.objectContaining({ connector_names: {} })
    );

    mocks.serverGet.mockResolvedValue({
      Slack: { env_vars: ['SLACK_BOT_TOKEN'] },
    });
    await listConnectorSettings();
    await listConnectorSettings();

    expect(api.deviceSettingsTakeOver).toHaveBeenCalledTimes(2);
  });

  it('builds the start-up list of enabled tool servers with markers', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    api.toolServerList.mockResolvedValue({
      storage: 'secure',
      records: [
        {
          id: 1,
          mcp_id: null,
          mcp_name: 'toolbox',
          mcp_key: 'toolbox',
          mcp_desc: 'Local tools',
          type: TOOL_SERVER_LOCAL,
          status: TOOL_SERVER_ENABLED,
          command: 'npx',
          args: '["-y","toolbox-server"]',
          env: { TOOLBOX_TOKEN: SAVED_VALUE_MARKER },
          server_url: '',
          updated_at: '',
        },
        {
          id: 2,
          mcp_id: null,
          mcp_name: 'remote',
          mcp_key: 'remote',
          mcp_desc: '',
          type: TOOL_SERVER_REMOTE,
          status: TOOL_SERVER_ENABLED,
          command: '',
          args: '',
          env: {},
          server_url: 'https://mcp.example.test/mcp',
          updated_at: '',
        },
        {
          id: 3,
          mcp_id: null,
          mcp_name: 'off',
          mcp_key: 'off',
          mcp_desc: '',
          type: TOOL_SERVER_LOCAL,
          status: TOOL_SERVER_DISABLED,
          command: 'npx',
          args: '',
          env: {},
          server_url: '',
          updated_at: '',
        },
      ],
    });

    expect(await enabledToolServerConfig()).toEqual({
      mcpServers: {
        toolbox: {
          description: 'Local tools',
          command: 'npx',
          args: ['-y', 'toolbox-server'],
          env: { TOOLBOX_TOKEN: SAVED_VALUE_MARKER },
        },
        remote: { url: 'https://mcp.example.test/mcp' },
      },
    });
    expect(mocks.mcpList).not.toHaveBeenCalled();
  });

  it('saves, switches and removes tool servers through the host', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    const scope = await modelAccountScope(mocks.auth);
    const input = {
      mcp_name: 'toolbox',
      type: TOOL_SERVER_LOCAL,
      command: 'npx',
      env: { TOOLBOX_TOKEN: VALUE },
    };

    const view = await saveToolServer(input);
    await setToolServerEnabled(view, false);
    await removeToolServer(view);

    expect(api.toolServerSave).toHaveBeenCalledWith({
      ...input,
      account_scope: scope,
    });
    expect(api.toolServerSetStatus).toHaveBeenCalledWith({
      account_scope: scope,
      id: 1,
      status: TOOL_SERVER_DISABLED,
    });
    expect(api.toolServerRemove).toHaveBeenCalledWith({
      account_scope: scope,
      id: 1,
    });
    for (const call of [mocks.mcpInstall, mocks.mcpRemove, mocks.mcpUpdate]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it('saves and removes sub-agent providers through the host', async () => {
    const api = desktopApi();
    mocks.electronAPI = api;
    const scope = await modelAccountScope(mocks.auth);
    const input = {
      provider_name: 'gemini_agents',
      enabled: true,
      api_key: VALUE,
      endpoint_url: 'https://gemini.example.test/v1beta',
      agent_name: 'agent-1',
      config: { max_wall_time_seconds: 900 },
    };

    await saveSubAgentProvider(input);
    await removeSubAgentProvider('gemini_agents');
    await listSubAgentProviders();

    expect(api.subAgentProviderSave).toHaveBeenCalledWith({
      ...input,
      account_scope: scope,
    });
    expect(api.subAgentProviderRemove).toHaveBeenCalledWith({
      account_scope: scope,
      provider_name: 'gemini_agents',
    });
    expect(mocks.serverGet).not.toHaveBeenCalled();
  });

  it('names the account for a run', async () => {
    mocks.electronAPI = desktopApi();
    expect(await deviceAccount()).toBe(await modelAccountScope(mocks.auth));
  });
});

describe('plain browser', () => {
  it('holds connector settings in the page and sends nothing to a server', async () => {
    await saveConnectorSetting('Search', 'GOOGLE_API_KEY', VALUE);
    await saveConnectorSetting('Search', 'QUERIT_ENABLED', 'true');

    expect(
      (await listConnectorSettings()).map((setting) => [
        setting.config_name,
        setting.config_value,
      ])
    ).toEqual([
      ['GOOGLE_API_KEY', VALUE],
      ['QUERIT_ENABLED', 'true'],
    ]);

    await saveConnectorSetting('Search', 'GOOGLE_API_KEY', '');
    await removeConnectorSettings(['QUERIT_ENABLED']);

    expect(await listConnectorSettings()).toEqual([]);
    expect(mocks.serverGet).not.toHaveBeenCalled();
    expect(mocks.brainPost).not.toHaveBeenCalled();
    expect(await deviceAccount()).toBeNull();
  });

  it('keeps tool servers in the local backend list', async () => {
    mocks.mcpList.mockResolvedValue({
      mcpServers: {
        toolbox: { command: 'npx', args: ['-y', 'toolbox-server'] },
      },
    });

    const [server] = await listToolServers();
    expect(server).toMatchObject({
      mcp_key: 'toolbox',
      type: TOOL_SERVER_LOCAL,
      status: TOOL_SERVER_ENABLED,
      args: '["-y","toolbox-server"]',
    });

    await setToolServerEnabled(server, false);
    expect(mocks.mcpRemove).toHaveBeenCalledWith('toolbox');
    mocks.mcpList.mockResolvedValue({ mcpServers: {} });
    expect((await listToolServers()).map((item) => item.status)).toEqual([
      TOOL_SERVER_DISABLED,
    ]);

    await saveToolServer({
      mcp_name: 'remote',
      type: TOOL_SERVER_REMOTE,
      server_url: 'https://mcp.example.test/mcp',
    });
    expect(mocks.mcpUpdate).toHaveBeenCalledWith('remote', {
      url: 'https://mcp.example.test/mcp',
    });
  });

  it('holds sub-agent providers in the page, one in use at a time', async () => {
    const base = {
      enabled: true,
      api_key: VALUE,
      endpoint_url: 'https://agents.example.test/v1',
      agent_name: 'agent-1',
      config: {},
    };
    await saveSubAgentProvider({ ...base, provider_name: 'gemini_agents' });
    await saveSubAgentProvider({ ...base, provider_name: 'modelark_agents' });

    expect(
      (await listSubAgentProviders()).map((provider) => [
        provider.provider_name,
        provider.enabled,
      ])
    ).toEqual([
      ['gemini_agents', false],
      ['modelark_agents', true],
    ]);

    await removeSubAgentProvider('modelark_agents');
    expect(await listSubAgentProviders()).toHaveLength(1);
  });

  it('has nothing for a visitor who is not signed in', async () => {
    mocks.auth = { user_id: null, email: '' };

    expect(await listConnectorSettings()).toEqual([]);
    expect(await listToolServers()).toEqual([]);
    expect(await listSubAgentProviders()).toEqual([]);
    await expect(saveConnectorSetting('Slack', 'A', 'b')).rejects.toThrow();
  });
});

describe('tool selection of a worker', () => {
  const config = {
    mcpServers: {
      toolbox: { command: 'npx', env: { TOKEN: SAVED_VALUE_MARKER } },
      remote: { url: 'https://mcp.example.test/mcp' },
    },
  };

  it('names servers without keeping their settings', () => {
    expect(toolServerSelection(['toolbox', 'remote'])).toEqual({
      mcpServers: { toolbox: {}, remote: {} },
    });
    expect(toolServerNames(config)).toEqual(['toolbox', 'remote']);
    expect(toolServerNames(null)).toEqual([]);
    expect(toolServerNames({ mcpServers: [] })).toEqual([]);
  });

  it('picks the current settings of the named servers that still exist', () => {
    expect(
      pickToolServers(config, toolServerSelection(['toolbox', 'removed']))
    ).toEqual({ mcpServers: { toolbox: config.mcpServers.toolbox } });
  });

  it('reduces saved workers to server names', () => {
    const workers = {
      'person@example.test': [
        {
          name: 'Researcher',
          workerInfo: {
            name: 'Researcher',
            tools: ['search_toolkit'],
            mcp_tools: {
              mcpServers: {
                toolbox: { command: 'npx', env: { TOKEN: VALUE } },
              },
            },
            selectedTools: [{ id: 1, key: 'toolbox' }],
          },
        },
        { name: 'No tools' },
      ],
    };

    const reduced = withoutToolServerSettings(workers);

    expect(JSON.stringify(reduced)).not.toContain(VALUE);
    expect(reduced['person@example.test'][0].workerInfo).toEqual({
      name: 'Researcher',
      tools: ['search_toolkit'],
      mcp_tools: { mcpServers: { toolbox: {} } },
      selectedTools: [{ id: 1, key: 'toolbox' }],
    });
    expect(reduced['person@example.test'][1]).toEqual({ name: 'No tools' });
    expect(withoutToolServerSettings(undefined)).toBeUndefined();
  });
});
