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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'kwallet6',
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}));

import { registerDeviceSettingsIpcHandlers } from '../../../../electron/main/deviceSettings/ipc';
import {
  readEnvBlock,
  takeOverLegacySettings,
  writeToolServerFile,
  type LegacySettingsPaths,
} from '../../../../electron/main/deviceSettings/legacy';
import {
  DeviceSettingsError,
  DeviceSettingsStore,
  FIRST_DEVICE_SETTING_ID,
} from '../../../../electron/main/deviceSettings/store';
import { WorkspaceSecretBroker } from '../../../../electron/main/workspaceSecrets/broker';
import { WorkspaceSecretVault } from '../../../../electron/main/workspaceSecrets/vault';
import {
  SAVED_VALUE_MARKER,
  TOOL_SERVER_DISABLED,
  TOOL_SERVER_ENABLED,
  TOOL_SERVER_LOCAL,
  TOOL_SERVER_REMOTE,
} from '../../../../src/shared/deviceSettings';

function fakeCrypto(
  options: {
    available?: boolean;
    backend?: string;
    failDecrypt?: boolean;
  } = {}
) {
  return {
    isEncryptionAvailable: () => options.available ?? true,
    getSelectedStorageBackend: () => options.backend ?? 'kwallet6',
    encryptString: (value: string) =>
      Buffer.from(`cipher:${Buffer.from(value).toString('base64')}`, 'utf8'),
    decryptString: (value: Buffer) => {
      if (options.failDecrypt) throw new Error('rotated keychain');
      const encoded = value.toString('utf8').replace(/^cipher:/u, '');
      return Buffer.from(encoded, 'base64').toString('utf8');
    },
  };
}

const account = 'a'.repeat(64);
const otherAccount = 'b'.repeat(64);
const VALUE = 'unit-test-connector-value-0001';
const ENV_VALUE = 'unit-test-tool-value-0002';
const KEY = 'unit-test-agent-value-0003';

let rootDir: string;

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-settings-test-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(rootDir, { recursive: true, force: true });
});

function store(
  options: Parameters<typeof fakeCrypto>[0] = {},
  platform: NodeJS.Platform = 'darwin'
) {
  return new DeviceSettingsStore({
    rootDir: path.join(rootDir, 'secure'),
    crypto: fakeCrypto(options),
    platform,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  });
}

function fileText(settings: DeviceSettingsStore): string {
  return fs.readFileSync(settings.filePath, 'utf8');
}

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof DeviceSettingsError ? error.code : 'other';
  }
  return undefined;
}

describe('connector settings on this device', () => {
  const save = (
    settings: DeviceSettingsStore,
    name: string,
    value: string,
    extra: { group?: string; runtime?: boolean; scope?: string } = {}
  ) =>
    settings.saveConnectorSetting({
      account_scope: extra.scope ?? account,
      config_group: extra.group ?? 'Slack',
      config_name: name,
      config_value: value,
      ...(extra.runtime === undefined ? {} : { runtime: extra.runtime }),
    });

  it('encrypts a value and shows a marker in its place', () => {
    const settings = store();
    save(settings, 'SLACK_BOT_TOKEN', VALUE, { runtime: true });

    const list = settings.listConnectorSettings(account);
    expect(list.storage).toBe('secure');
    expect(list.records).toEqual([
      {
        id: 'SLACK_BOT_TOKEN',
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: SAVED_VALUE_MARKER,
        is_set: true,
        runtime: true,
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(fileText(settings)).not.toContain(VALUE);
    expect(JSON.stringify(list)).not.toContain(VALUE);
  });

  it('tells a note of this window from a value that tools read', () => {
    const settings = store();
    save(settings, 'MCP_REMOTE_CONFIG_DIR', 'note', { runtime: false });
    save(settings, 'SLACK_BOT_TOKEN', VALUE, { runtime: true });

    expect(
      settings
        .listConnectorSettings(account)
        .records.map(({ config_name, runtime }) => [config_name, runtime])
    ).toEqual([
      ['MCP_REMOTE_CONFIG_DIR', false],
      ['SLACK_BOT_TOKEN', true],
    ]);
  });

  it('returns the value of a plain switch', () => {
    const settings = store();
    save(settings, 'QUERIT_ENABLED', 'true', { group: 'Search' });

    expect(settings.listConnectorSettings(account).records[0]).toMatchObject({
      config_name: 'QUERIT_ENABLED',
      config_value: 'true',
    });
  });

  it('keeps the saved value for a marker and removes it for an empty text', () => {
    const settings = store();
    save(settings, 'SLACK_BOT_TOKEN', VALUE, { runtime: true });

    save(settings, 'SLACK_BOT_TOKEN', SAVED_VALUE_MARKER);
    expect(settings.resolveConnectorValues(account)).toEqual({
      values: { SLACK_BOT_TOKEN: VALUE },
      runtime_names: ['SLACK_BOT_TOKEN'],
    });

    save(settings, 'SLACK_BOT_TOKEN', '');
    expect(settings.listConnectorSettings(account).records).toEqual([]);
    expect(settings.resolveConnectorValues(account).values).toEqual({});
  });

  it('refuses a marker when nothing is saved behind it', () => {
    const settings = store();
    expect(
      codeOf(() => save(settings, 'SLACK_BOT_TOKEN', SAVED_VALUE_MARKER))
    ).toBe('key_required');
    expect(settings.listConnectorSettings(account).records).toEqual([]);
  });

  it('names only the values that tools read by name as runtime values', () => {
    const settings = store();
    save(settings, 'SLACK_BOT_TOKEN', VALUE, { runtime: true });
    save(settings, 'GOOGLE_API_KEY', 'search-value', {
      group: 'Search',
      runtime: false,
    });

    expect(settings.resolveConnectorValues(account)).toEqual({
      values: { SLACK_BOT_TOKEN: VALUE, GOOGLE_API_KEY: 'search-value' },
      runtime_names: ['SLACK_BOT_TOKEN'],
    });
  });

  it('keeps the settings of two accounts apart', () => {
    const settings = store();
    save(settings, 'SLACK_BOT_TOKEN', VALUE);

    expect(settings.listConnectorSettings(otherAccount).records).toEqual([]);
    expect(settings.resolveConnectorValues(otherAccount).values).toEqual({});
  });

  it('removes named settings', () => {
    const settings = store();
    save(settings, 'LARK_APP_ID', 'id', { group: 'Lark' });
    save(settings, 'LARK_APP_SECRET', VALUE, { group: 'Lark' });

    settings.removeConnectorSettings(account, ['LARK_APP_ID', 'NOT_SAVED']);

    expect(
      settings.listConnectorSettings(account).records.map((r) => r.config_name)
    ).toEqual(['LARK_APP_SECRET']);
  });

  it('refuses a name that is not a setting name', () => {
    const settings = store();
    for (const name of ['', '1ABC', 'A-B', 'A B', 'A=B', 'x'.repeat(200)]) {
      expect(codeOf(() => save(settings, name, VALUE))).toBe('invalid_request');
    }
    expect(fs.existsSync(settings.filePath)).toBe(false);
  });

  it('keeps a value in memory only when no key store can be used', () => {
    const first = store({ available: false });
    save(first, 'SLACK_BOT_TOKEN', VALUE, { runtime: true });

    expect(first.storage()).toBe('session');
    expect(fileText(first)).not.toContain(VALUE);
    expect(first.resolveConnectorValues(account).values).toEqual({
      SLACK_BOT_TOKEN: VALUE,
    });
    // After a restart the value is gone and the setting counts as not saved.
    const second = store({ available: false });
    expect(second.listConnectorSettings(account).records).toEqual([]);
  });

  it('treats the fixed-password Linux fallback as no key store', () => {
    const settings = store({ backend: 'basic_text' }, 'linux');
    save(settings, 'SLACK_BOT_TOKEN', VALUE);

    expect(settings.storage()).toBe('session');
    expect(fileText(settings)).not.toContain(VALUE);
    expect(fileText(settings)).not.toContain(
      Buffer.from(VALUE).toString('base64')
    );
  });

  it('does not list a value this device can no longer read', () => {
    save(store(), 'SLACK_BOT_TOKEN', VALUE);

    const settings = store({ failDecrypt: true });
    expect(settings.listConnectorSettings(account).records).toEqual([]);
    expect(settings.resolveConnectorValues(account).values).toEqual({});
  });

  it('keeps a file it cannot understand instead of replacing it', () => {
    const settings = store();
    fs.mkdirSync(settings.rootDir, { recursive: true });
    fs.writeFileSync(settings.filePath, '{"version":99}');

    expect(settings.listConnectorSettings(account).records).toEqual([]);
    save(settings, 'SLACK_BOT_TOKEN', VALUE);

    expect(fs.readFileSync(`${settings.filePath}.unreadable`, 'utf8')).toBe(
      '{"version":99}'
    );
    expect(
      settings.listConnectorSettings(account).records.map((r) => r.config_name)
    ).toEqual(['SLACK_BOT_TOKEN']);
  });
});

describe('tool servers on this device', () => {
  const local = (
    settings: DeviceSettingsStore,
    overrides: Record<string, unknown> = {}
  ) =>
    settings.saveToolServer({
      account_scope: account,
      mcp_name: 'toolbox',
      mcp_desc: 'Local tools',
      type: TOOL_SERVER_LOCAL,
      command: 'npx',
      args: ['-y', 'toolbox-server'],
      env: { TOOLBOX_TOKEN: ENV_VALUE, REGION: 'eu' },
      ...overrides,
    });

  it('encrypts environment values and shows markers in their place', () => {
    const settings = store();
    const view = local(settings);

    expect(view).toMatchObject({
      id: FIRST_DEVICE_SETTING_ID,
      mcp_id: null,
      mcp_name: 'toolbox',
      mcp_key: 'toolbox',
      type: TOOL_SERVER_LOCAL,
      status: TOOL_SERVER_ENABLED,
      command: 'npx',
      args: '["-y","toolbox-server"]',
      env: { TOOLBOX_TOKEN: SAVED_VALUE_MARKER, REGION: SAVED_VALUE_MARKER },
      server_url: '',
    });
    expect(fileText(settings)).not.toContain(ENV_VALUE);
    expect(JSON.stringify(settings.listToolServers(account))).not.toContain(
      ENV_VALUE
    );
    expect(settings.resolveToolServers(account, ['toolbox'])).toEqual({
      toolbox: {
        env: { TOOLBOX_TOKEN: ENV_VALUE, REGION: 'eu' },
        server_url: '',
        url: '',
      },
    });
  });

  it('keeps a value for a marker, replaces a typed one and drops a removed one', () => {
    const settings = store();
    const view = local(settings);

    settings.saveToolServer({
      account_scope: account,
      id: view.id,
      mcp_name: 'toolbox',
      type: TOOL_SERVER_LOCAL,
      command: 'npx',
      args: [],
      env: {
        TOOLBOX_TOKEN: SAVED_VALUE_MARKER,
        EXTRA: 'new-value',
        NEVER_SAVED: SAVED_VALUE_MARKER,
      },
    });

    expect(
      settings.resolveToolServers(account, ['toolbox']).toolbox.env
    ).toEqual({ TOOLBOX_TOKEN: ENV_VALUE, EXTRA: 'new-value' });
  });

  it('refuses a second server with the same name', () => {
    const settings = store();
    local(settings);

    expect(codeOf(() => local(settings, { mcp_name: 'Toolbox' }))).toBe(
      'conflict'
    );
    expect(settings.listToolServers(account).records).toHaveLength(1);
  });

  it('refuses a local server without a command and a remote one without an address', () => {
    const settings = store();
    expect(codeOf(() => local(settings, { command: ' ' }))).toBe(
      'invalid_request'
    );
    expect(
      codeOf(() =>
        settings.saveToolServer({
          account_scope: account,
          mcp_name: 'remote',
          type: TOOL_SERVER_REMOTE,
          server_url: 'ftp://files.example.test/mcp',
        })
      )
    ).toBe('invalid_request');
  });

  it('hides the secret part of a remote address and keeps it across an edit', () => {
    const settings = store();
    const view = settings.saveToolServer({
      account_scope: account,
      mcp_name: 'remote',
      type: TOOL_SERVER_REMOTE,
      server_url: `https://mcp.example.test/mcp?token=${ENV_VALUE}`,
    });

    expect(view.server_url).toBe('https://mcp.example.test/mcp');
    expect(fileText(settings)).not.toContain(ENV_VALUE);

    settings.saveToolServer({
      account_scope: account,
      id: view.id,
      mcp_name: 'remote',
      mcp_desc: 'edited',
      type: TOOL_SERVER_REMOTE,
      server_url: 'https://mcp.example.test/mcp',
    });

    expect(settings.resolveToolServers(account, ['remote']).remote).toEqual({
      env: {},
      server_url: 'https://mcp.example.test/mcp',
      url: `https://mcp.example.test/mcp?token=${ENV_VALUE}`,
    });
  });

  it('lists only enabled servers for start-up, with markers for saved values', () => {
    const settings = store();
    const first = local(settings);
    settings.saveToolServer({
      account_scope: account,
      mcp_name: 'remote',
      type: TOOL_SERVER_REMOTE,
      server_url: 'https://mcp.example.test/mcp',
    });
    local(settings, { mcp_name: 'second', status: TOOL_SERVER_DISABLED });

    expect(settings.enabledToolServerList(account)).toEqual({
      toolbox: {
        description: 'Local tools',
        command: 'npx',
        args: ['-y', 'toolbox-server'],
        env: { TOOLBOX_TOKEN: SAVED_VALUE_MARKER, REGION: SAVED_VALUE_MARKER },
      },
      remote: { url: 'https://mcp.example.test/mcp' },
    });

    settings.setToolServerStatus({
      account_scope: account,
      id: first.id,
      status: TOOL_SERVER_DISABLED,
    });
    expect(Object.keys(settings.enabledToolServerList(account))).toEqual([
      'remote',
    ]);
  });

  it('removes a server with its values', () => {
    const settings = store();
    const view = local(settings);

    settings.removeToolServer({ account_scope: account, id: view.id });

    expect(settings.listToolServers(account).records).toEqual([]);
    expect(settings.resolveToolServers(account, ['toolbox'])).toEqual({});
    expect(fileText(settings)).not.toContain('TOOLBOX_TOKEN');
  });

  it('does not show one account the servers of another', () => {
    const settings = store();
    local(settings);

    expect(settings.listToolServers(otherAccount).records).toEqual([]);
    expect(settings.resolveToolServers(otherAccount, ['toolbox'])).toEqual({});
  });
});

describe('sub-agent providers on this device', () => {
  const save = (
    settings: DeviceSettingsStore,
    overrides: Record<string, unknown> = {}
  ) =>
    settings.saveSubAgentProvider({
      account_scope: account,
      provider_name: 'modelark_agents',
      enabled: true,
      api_key: KEY,
      endpoint_url: 'https://agents.example.test/api/v3',
      agent_name: 'agent-1',
      config: { max_wall_time_seconds: 900, environment_id: 'env-1' },
      ...overrides,
    });

  it('encrypts the key and never returns it to the app window', () => {
    const settings = store();
    const view = save(settings);

    expect(view).toMatchObject({
      provider_name: 'modelark_agents',
      enabled: true,
      api_key: SAVED_VALUE_MARKER,
      endpoint_url: 'https://agents.example.test/api/v3',
      agent_name: 'agent-1',
      config: { max_wall_time_seconds: 900, environment_id: 'env-1' },
    });
    expect(fileText(settings)).not.toContain(KEY);
    expect(
      JSON.stringify(settings.listSubAgentProviders(account))
    ).not.toContain(KEY);
    expect(
      settings.resolveSubAgentProvider({
        account_scope: account,
        provider_name: 'modelark_agents',
      })
    ).toMatchObject({ api_key: KEY, agent_name: 'agent-1' });
  });

  it('keeps only one provider enabled', () => {
    const settings = store();
    save(settings);
    save(settings, {
      provider_name: 'gemini_agents',
      endpoint_url: 'https://gemini.example.test/v1beta',
    });

    expect(
      settings
        .listSubAgentProviders(account)
        .records.map((r) => [r.provider_name, r.enabled])
    ).toEqual([
      ['modelark_agents', false],
      ['gemini_agents', true],
    ]);
  });

  it('keeps the saved key for a marker or an empty key on the same host', () => {
    const settings = store();
    save(settings);

    save(settings, { api_key: SAVED_VALUE_MARKER, enabled: false });
    save(settings, {
      api_key: '',
      endpoint_url: 'https://agents.example.test/api/v4',
    });

    expect(
      settings.resolveSubAgentProvider({
        account_scope: account,
        provider_name: 'modelark_agents',
      })
    ).toMatchObject({
      api_key: KEY,
      endpoint_url: 'https://agents.example.test/api/v4',
    });
  });

  it('asks for the key again when the host changes', () => {
    const settings = store();
    save(settings);

    expect(
      codeOf(() =>
        save(settings, {
          api_key: SAVED_VALUE_MARKER,
          endpoint_url: 'https://elsewhere.example.test/api/v3',
        })
      )
    ).toBe('key_required');
    expect(
      settings.resolveSubAgentProvider({
        account_scope: account,
        provider_name: 'modelark_agents',
      }).endpoint_url
    ).toBe('https://agents.example.test/api/v3');
  });

  it('asks for a key when none is saved', () => {
    expect(codeOf(() => save(store(), { api_key: '' }))).toBe('key_required');
  });

  it('removes a provider and answers not found afterwards', () => {
    const settings = store();
    save(settings);

    settings.removeSubAgentProvider({
      account_scope: account,
      provider_name: 'modelark_agents',
    });

    expect(settings.listSubAgentProviders(account).records).toEqual([]);
    expect(
      codeOf(() =>
        settings.resolveSubAgentProvider({
          account_scope: account,
          provider_name: 'modelark_agents',
        })
      )
    ).toBe('not_found');
  });

  it('shows a provider whose key cannot be read as not in use', () => {
    save(store());

    const settings = store({ failDecrypt: true });
    expect(settings.listSubAgentProviders(account).records[0]).toMatchObject({
      enabled: false,
      api_key: '',
    });
    expect(
      codeOf(() =>
        settings.resolveSubAgentProvider({
          account_scope: account,
          provider_name: 'modelark_agents',
        })
      )
    ).toBe('key_required');
  });
});

describe('settings an older version kept in plain files', () => {
  let paths: LegacySettingsPaths;
  let userEnv: string;

  beforeEach(() => {
    userEnv = path.join(rootDir, '.env.user');
    paths = {
      userEnvFile: () => userEnv,
      globalEnvFile: path.join(rootDir, '.env'),
      toolServerFile: path.join(rootDir, 'mcp.json'),
    };
  });

  const envFile = (...lines: string[]) =>
    [
      'UNRELATED=1',
      '# === MCP INTEGRATION ENV START ===',
      ...lines,
      '# === MCP INTEGRATION ENV END ===',
      '',
    ].join('\n');

  const request = (names: Record<string, string>) => ({
    account_scope: account,
    email: 'user@example.test',
    connector_names: names,
  });

  it('reads the block the app wrote, as its readers saw it', () => {
    expect(
      readEnvBlock(
        envFile('A=plain', 'B="quoted value"', "C='single'", 'D=tail # note')
      )
    ).toEqual({ A: 'plain', B: 'quoted value', C: 'single', D: 'tail' });
    expect(readEnvBlock('A=1\n')).toEqual({});
  });

  it('takes named connector values over once and removes them from the plain files', () => {
    fs.writeFileSync(
      userEnv,
      envFile(`SLACK_BOT_TOKEN=${VALUE}`, 'HTTP_PROXY=http://proxy.test:8080')
    );
    fs.writeFileSync(
      paths.globalEnvFile,
      envFile(`SLACK_BOT_TOKEN=${VALUE}`, 'HTTP_PROXY=http://proxy.test:8080')
    );
    const settings = store();

    const result = takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack', LARK_APP_ID: 'Lark' }),
      paths
    );

    expect(result.connectors).toBe(1);
    expect(settings.resolveConnectorValues(account)).toEqual({
      values: { SLACK_BOT_TOKEN: VALUE },
      runtime_names: ['SLACK_BOT_TOKEN'],
    });
    expect(settings.listConnectorSettings(account).records[0]).toMatchObject({
      config_group: 'Slack',
      config_value: SAVED_VALUE_MARKER,
    });
    for (const file of [userEnv, paths.globalEnvFile]) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text).not.toContain(VALUE);
      // Settings that are not connector values stay where they are.
      expect(text).toContain('HTTP_PROXY=http://proxy.test:8080');
      expect(text).toContain('UNRELATED=1');
    }

    fs.writeFileSync(userEnv, envFile('LARK_APP_ID=later'));
    expect(
      takeOverLegacySettings(settings, request({ LARK_APP_ID: 'Lark' }), paths)
        .connectors
    ).toBe(0);
    expect(fs.readFileSync(userEnv, 'utf8')).toContain('LARK_APP_ID=later');
  });

  it('waits for the connector names before it marks the account as done', () => {
    fs.writeFileSync(userEnv, envFile(`SLACK_BOT_TOKEN=${VALUE}`));
    const settings = store();

    takeOverLegacySettings(settings, request({}), paths);
    expect(settings.connectorsTakenOver(account)).toBe(false);

    takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack' }),
      paths
    );
    expect(settings.connectorsTakenOver(account)).toBe(true);
    expect(settings.resolveConnectorValues(account).values).toEqual({
      SLACK_BOT_TOKEN: VALUE,
    });
  });

  it('does not replace a value entered after the update', () => {
    fs.writeFileSync(userEnv, envFile('SLACK_BOT_TOKEN=older-value'));
    const settings = store();
    settings.saveConnectorSetting({
      account_scope: account,
      config_group: 'Slack',
      config_name: 'SLACK_BOT_TOKEN',
      config_value: VALUE,
      runtime: true,
    });

    takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack' }),
      paths
    );

    expect(settings.resolveConnectorValues(account).values).toEqual({
      SLACK_BOT_TOKEN: VALUE,
    });
    expect(fs.readFileSync(userEnv, 'utf8')).not.toContain('older-value');
  });

  it('leaves the plain files alone when values cannot be written encrypted', () => {
    const before = envFile(`SLACK_BOT_TOKEN=${VALUE}`);
    fs.writeFileSync(userEnv, before);
    fs.writeFileSync(
      paths.toolServerFile,
      JSON.stringify({ mcpServers: { toolbox: { command: 'npx' } } })
    );
    const settings = store({ available: false });

    const result = takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack' }),
      paths
    );

    expect(result).toEqual({ connectors: 0, tool_servers: 0 });
    expect(fs.readFileSync(userEnv, 'utf8')).toBe(before);
    expect(settings.connectorsTakenOver(account)).toBe(false);
    expect(settings.toolServersTakenOver()).toBe(false);
  });

  it('takes the tool server file over once and rewrites it without values', () => {
    fs.writeFileSync(
      paths.toolServerFile,
      JSON.stringify({
        mcpServers: {
          toolbox: {
            command: 'npx',
            args: ['-y', 'toolbox-server'],
            env: { TOOLBOX_TOKEN: ENV_VALUE },
          },
          remote: { url: `https://mcp.example.test/mcp?token=${ENV_VALUE}` },
          broken: { args: ['no command'] },
        },
      })
    );
    const settings = store();

    const result = takeOverLegacySettings(settings, request({}), paths);

    expect(result.tool_servers).toBe(2);
    expect(
      settings
        .listToolServers(account)
        .records.map((server) => [server.mcp_key, server.type, server.status])
    ).toEqual([
      ['toolbox', TOOL_SERVER_LOCAL, TOOL_SERVER_ENABLED],
      ['remote', TOOL_SERVER_REMOTE, TOOL_SERVER_ENABLED],
    ]);
    expect(settings.resolveToolServers(account, ['toolbox', 'remote'])).toEqual(
      {
        toolbox: {
          env: { TOOLBOX_TOKEN: ENV_VALUE },
          server_url: '',
          url: '',
        },
        remote: {
          env: {},
          server_url: 'https://mcp.example.test/mcp',
          url: `https://mcp.example.test/mcp?token=${ENV_VALUE}`,
        },
      }
    );
    const rewritten = fs.readFileSync(paths.toolServerFile, 'utf8');
    expect(rewritten).not.toContain(ENV_VALUE);
    expect(JSON.parse(rewritten)).toEqual({
      mcpServers: {
        toolbox: {
          command: 'npx',
          args: ['-y', 'toolbox-server'],
          env: { TOOLBOX_TOKEN: SAVED_VALUE_MARKER },
        },
        remote: { url: 'https://mcp.example.test/mcp' },
      },
    });

    // The file belongs to the device: a second account takes nothing over.
    expect(
      takeOverLegacySettings(
        settings,
        { ...request({}), account_scope: otherAccount },
        paths
      ).tool_servers
    ).toBe(0);
    expect(settings.listToolServers(otherAccount).records).toEqual([]);
  });

  it('never takes the proxy setting over, whatever the list of names says', () => {
    const before = envFile(
      `SLACK_BOT_TOKEN=${VALUE}`,
      'HTTP_PROXY=http://proxy.test:8080'
    );
    fs.writeFileSync(userEnv, before);
    const settings = store();

    takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack', HTTP_PROXY: 'Slack' }),
      paths
    );

    expect(
      Object.keys(settings.resolveConnectorValues(account).values)
    ).toEqual(['SLACK_BOT_TOKEN']);
    expect(fs.readFileSync(userEnv, 'utf8')).toContain(
      'HTTP_PROXY=http://proxy.test:8080'
    );
  });

  it('tries an env file it cannot read again later', () => {
    // A folder in place of the file stands for "there, but not readable".
    fs.mkdirSync(userEnv);
    const settings = store();

    takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack' }),
      paths
    );

    expect(settings.connectorsTakenOver(account)).toBe(false);
  });

  it('marks an account without an env file as done', () => {
    const settings = store();

    takeOverLegacySettings(
      settings,
      request({ SLACK_BOT_TOKEN: 'Slack' }),
      paths
    );

    expect(settings.connectorsTakenOver(account)).toBe(true);
  });

  it('tries a tool server file it cannot read again later', () => {
    fs.writeFileSync(paths.toolServerFile, '{not json');
    const settings = store();

    takeOverLegacySettings(settings, request({}), paths);

    expect(settings.toolServersTakenOver()).toBe(false);
    expect(fs.readFileSync(paths.toolServerFile, 'utf8')).toBe('{not json');
  });

  it('leaves the plain list alone without a key store', () => {
    const settings = store({ available: false });
    settings.saveToolServer({
      account_scope: account,
      mcp_name: 'toolbox',
      type: TOOL_SERVER_LOCAL,
      command: 'npx',
      env: { TOOLBOX_TOKEN: ENV_VALUE },
    });

    writeToolServerFile(settings, account, paths);

    expect(fs.existsSync(paths.toolServerFile)).toBe(false);
  });
});

describe('device settings channels', () => {
  function handlersFor(
    settings: DeviceSettingsStore,
    guard: () => void = () => undefined
  ) {
    const handlers = new Map<string, (...args: any[]) => unknown>();
    registerDeviceSettingsIpcHandlers(
      {
        handle: (name: string, handler: any) => handlers.set(name, handler),
      } as any,
      settings,
      guard,
      {
        userEnvFile: () => path.join(rootDir, '.env.user'),
        globalEnvFile: path.join(rootDir, '.env'),
        toolServerFile: path.join(rootDir, 'mcp.json'),
      }
    );
    return handlers;
  }

  it('gives the app window no channel that returns a saved value', () => {
    const settings = store();
    const handlers = handlersFor(settings);

    expect([...handlers.keys()].sort()).toEqual([
      'device-settings:connector-list',
      'device-settings:connector-remove',
      'device-settings:connector-save',
      'device-settings:sub-agent-list',
      'device-settings:sub-agent-remove',
      'device-settings:sub-agent-save',
      'device-settings:take-over',
      'device-settings:tool-server-list',
      'device-settings:tool-server-remove',
      'device-settings:tool-server-save',
      'device-settings:tool-server-status',
    ]);

    const answers = [
      handlers.get('device-settings:connector-save')!(
        {},
        {
          account_scope: account,
          config_group: 'Slack',
          config_name: 'SLACK_BOT_TOKEN',
          config_value: VALUE,
        }
      ),
      handlers.get('device-settings:tool-server-save')!(
        {},
        {
          account_scope: account,
          mcp_name: 'toolbox',
          type: TOOL_SERVER_LOCAL,
          command: 'npx',
          env: { TOOLBOX_TOKEN: ENV_VALUE },
        }
      ),
      handlers.get('device-settings:sub-agent-save')!(
        {},
        {
          account_scope: account,
          provider_name: 'gemini_agents',
          enabled: true,
          api_key: KEY,
          endpoint_url: 'https://gemini.example.test/v1beta',
          agent_name: 'agent-1',
          config: {},
        }
      ),
      handlers.get('device-settings:connector-list')!(
        {},
        { account_scope: account }
      ),
      handlers.get('device-settings:tool-server-list')!(
        {},
        { account_scope: account }
      ),
      handlers.get('device-settings:sub-agent-list')!(
        {},
        { account_scope: account }
      ),
    ];

    const text = JSON.stringify(answers);
    for (const secret of [VALUE, ENV_VALUE, KEY]) {
      expect(text).not.toContain(secret);
    }
  });

  it('keeps the plain list of enabled servers in step, without values', () => {
    const settings = store();
    const handlers = handlersFor(settings);
    const view = handlers.get('device-settings:tool-server-save')!(
      {},
      {
        account_scope: account,
        mcp_name: 'toolbox',
        type: TOOL_SERVER_LOCAL,
        command: 'npx',
        env: { TOOLBOX_TOKEN: ENV_VALUE },
      }
    ) as { id: number };
    const plainList = () =>
      fs.readFileSync(path.join(rootDir, 'mcp.json'), 'utf8');

    expect(plainList()).not.toContain(ENV_VALUE);
    expect(JSON.parse(plainList()).mcpServers.toolbox.env).toEqual({
      TOOLBOX_TOKEN: SAVED_VALUE_MARKER,
    });

    handlers.get('device-settings:tool-server-status')!(
      {},
      { account_scope: account, id: view.id, status: TOOL_SERVER_DISABLED }
    );
    expect(JSON.parse(plainList())).toEqual({ mcpServers: {} });
  });

  it('removes a connector value from the older plain files too', () => {
    const userEnv = path.join(rootDir, '.env.user');
    fs.writeFileSync(
      userEnv,
      [
        '# === MCP INTEGRATION ENV START ===',
        `SLACK_BOT_TOKEN=${VALUE}`,
        '# === MCP INTEGRATION ENV END ===',
      ].join('\n')
    );
    const handlers = handlersFor(store());

    handlers.get('device-settings:connector-remove')!(
      {},
      {
        account_scope: account,
        config_names: ['SLACK_BOT_TOKEN'],
        email: 'user@example.test',
      }
    );

    expect(fs.readFileSync(userEnv, 'utf8')).not.toContain(VALUE);
  });

  it('refuses a caller the guard rejects before touching the store', () => {
    const settings = store();
    const handlers = handlersFor(settings, () => {
      throw new Error('restricted');
    });

    for (const handler of handlers.values()) {
      expect(() => handler({}, { account_scope: account })).toThrow(
        'restricted'
      );
    }
    expect(fs.existsSync(settings.filePath)).toBe(false);
  });

  it('hands saved values only to a caller that holds the capability', async () => {
    const settings = store();
    settings.saveConnectorSetting({
      account_scope: account,
      config_group: 'Slack',
      config_name: 'SLACK_BOT_TOKEN',
      config_value: VALUE,
      runtime: true,
    });
    settings.saveToolServer({
      account_scope: account,
      mcp_name: 'toolbox',
      type: TOOL_SERVER_LOCAL,
      command: 'npx',
      env: { TOOLBOX_TOKEN: ENV_VALUE },
    });
    settings.saveSubAgentProvider({
      account_scope: account,
      provider_name: 'gemini_agents',
      enabled: true,
      api_key: KEY,
      endpoint_url: 'https://gemini.example.test/v1beta',
      agent_name: 'agent-1',
      config: {},
    });
    const vault = new WorkspaceSecretVault({
      rootDir: path.join(rootDir, 'secure'),
      crypto: fakeCrypto(),
      platform: 'darwin',
    });
    const broker = new WorkspaceSecretBroker(vault, undefined, null, settings);
    const runtime = await broker.start();
    const call = (
      route: string,
      body: unknown,
      capability = runtime.capability
    ) =>
      fetch(`${runtime.endpoint}/v1/device-settings/${route}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${capability}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });

    try {
      const denied = await call(
        'connector-values',
        { account_scope: account },
        'x'.repeat(runtime.capability.length)
      );
      expect(denied.status).toBe(401);
      expect(await denied.text()).not.toContain(VALUE);

      const connectors = await call('connector-values', {
        account_scope: account,
      });
      expect(connectors.status).toBe(200);
      expect(await connectors.json()).toEqual({
        values: { SLACK_BOT_TOKEN: VALUE },
        runtime_names: ['SLACK_BOT_TOKEN'],
      });

      const servers = await call('tool-servers', {
        account_scope: account,
        keys: ['toolbox', 'unknown'],
      });
      expect(await servers.json()).toEqual({
        servers: {
          toolbox: {
            env: { TOOLBOX_TOKEN: ENV_VALUE },
            server_url: '',
            url: '',
          },
        },
      });

      const provider = await call('sub-agent-provider', {
        account_scope: account,
        provider_name: 'gemini_agents',
      });
      expect((await provider.json()).provider).toMatchObject({ api_key: KEY });

      const missing = await call('sub-agent-provider', {
        account_scope: account,
        provider_name: 'modelark_agents',
      });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error_code: 'not_found' });

      const invalid = await call('tool-servers', { account_scope: 'nope' });
      expect(invalid.status).toBe(400);

      const otherAccountValues = await call('connector-values', {
        account_scope: otherAccount,
      });
      expect(await otherAccountValues.json()).toEqual({
        values: {},
        runtime_names: [],
      });
    } finally {
      await broker.close();
    }
  });

  it('does not answer the routes when no store is attached', async () => {
    const vault = new WorkspaceSecretVault({
      rootDir: path.join(rootDir, 'secure'),
      crypto: fakeCrypto(),
      platform: 'darwin',
    });
    const broker = new WorkspaceSecretBroker(vault);
    const runtime = await broker.start();
    try {
      const response = await fetch(
        `${runtime.endpoint}/v1/device-settings/connector-values`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${runtime.capability}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ account_scope: account }),
        }
      );
      expect(response.status).toBe(404);
    } finally {
      await broker.close();
    }
  });
});
