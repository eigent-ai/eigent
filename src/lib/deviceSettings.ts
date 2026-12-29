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

// Connector settings, the user's own tool servers and sub-agent providers.
// They are kept on this device.
//
// In the desktop app they live in the host's encrypted store: this window can
// save, list and remove them, and sees a marker in place of each saved value.
// A run sends the marker and the local backend reads the value.
//
// In a plain browser there is no such store. Connector settings and sub-agent
// providers are then held in this page's memory until it is closed or
// reloaded; tool servers stay in the local backend's own list, as before.

import { mcpInstall, mcpList, mcpRemove, mcpUpdate } from '@/api/brain';
import { fetchPost, proxyFetchGet } from '@/api/http';
import { createHost } from '@/host/createHost';
import { modelAccountScope } from '@/lib/modelConfigurationStore';
import type { ToolServerStartupConfig } from '@/lib/toolServerSelection';
import {
  SAVED_VALUE_MARKER,
  TOOL_SERVER_DISABLED,
  TOOL_SERVER_ENABLED,
  TOOL_SERVER_LOCAL,
  TOOL_SERVER_REMOTE,
  type ConnectorSettingView,
  type SubAgentProviderSaveRequest,
  type SubAgentProviderView,
  type ToolServerSaveRequest,
  type ToolServerView,
} from '@/shared/deviceSettings';
import { getAuthStore } from '@/store/authStore';

export {
  pickToolServers,
  toolServerNames,
  toolServerSelection,
} from '@/lib/toolServerSelection';
export {
  SAVED_VALUE_MARKER,
  TOOL_SERVER_DISABLED,
  TOOL_SERVER_ENABLED,
  TOOL_SERVER_LOCAL,
  TOOL_SERVER_REMOTE,
};
export type {
  ConnectorSettingView,
  SubAgentProviderView,
  ToolServerStartupConfig,
  ToolServerView,
};

export type ToolServerInput = Omit<ToolServerSaveRequest, 'account_scope'>;
export type SubAgentProviderInput = Omit<
  SubAgentProviderSaveRequest,
  'account_scope'
>;

type DesktopApi = NonNullable<Window['electronAPI']>;

interface Session {
  scope: string;
  email: string;
  /** The host's store, or null in a plain browser. */
  api: DesktopApi | null;
}

/** Connector names older versions wrote that the public list does not name. */
const EARLIER_CONNECTOR_NAMES: Record<string, string> = {
  NOTION_TOKEN: 'Notion',
  LINKEDIN_ACCESS_TOKEN: 'LinkedIn',
  LINKEDIN_REFRESH_TOKEN: 'LinkedIn',
};

async function session(): Promise<Session | null> {
  const { user_id, email } = getAuthStore();
  if (user_id == null && !email) return null;
  const api = createHost().electronAPI as DesktopApi | undefined;
  return {
    scope: await modelAccountScope({ user_id, email }),
    email: email ?? '',
    api: typeof api?.connectorSettingList === 'function' ? api : null,
  };
}

/**
 * The account name a run hands to the local backend, so it can read what is
 * saved here. Null in a plain browser, where the page sends the values.
 */
export async function deviceAccount(): Promise<string | null> {
  const current = await session();
  return current?.api ? current.scope : null;
}

/** Ask the local backend to read the account's connector settings again. */
async function refreshBackend(current: Session): Promise<void> {
  if (!current.api) return;
  try {
    await fetchPost('/device-settings/refresh', {
      device_account: current.scope,
    });
  } catch {
    // The backend reads the settings again when the next run starts.
  }
}

// ---- Settings older versions kept in plain files ----

const takeOvers = new Map<string, Promise<void>>();

function connectorNames(info: unknown): Record<string, string> {
  const names: Record<string, string> = {};
  if (!info || typeof info !== 'object' || 'error' in info) return names;
  for (const [group, value] of Object.entries(info as Record<string, any>)) {
    const variables = Array.isArray(value?.env_vars) ? value.env_vars : [];
    for (const name of variables) {
      if (typeof name === 'string' && name) names[name] = group;
    }
  }
  return Object.keys(names).length
    ? { ...EARLIER_CONNECTOR_NAMES, ...names }
    : names;
}

/**
 * Take over what an older version left in plain files on this device. The
 * host does it once; until the connector list could be read it is tried
 * again on the next call.
 */
function takeOverEarlierSettings(current: Session): Promise<void> {
  if (!current.api) return Promise.resolve();
  const api = current.api;
  let pending = takeOvers.get(current.scope);
  if (!pending) {
    pending = (async () => {
      let names: Record<string, string> = {};
      try {
        names = connectorNames(await proxyFetchGet('/api/v1/config/info'));
      } catch {
        names = {};
      }
      try {
        await api.deviceSettingsTakeOver({
          account_scope: current.scope,
          email: current.email,
          connector_names: names,
        });
      } catch {
        names = {};
      }
      if (Object.keys(names).length === 0) takeOvers.delete(current.scope);
      else await refreshBackend(current);
    })();
    takeOvers.set(current.scope, pending);
  }
  return pending;
}

// ---- Browser fallback: this page's memory only ----

type MemoryAccount = {
  nextId: number;
  connectors: Map<string, ConnectorSettingView>;
  subAgents: Map<string, SubAgentProviderView>;
  /** Tool servers switched off in this page, which the backend list drops. */
  disabledToolServers: Map<string, ToolServerView>;
};
const memory = new Map<string, MemoryAccount>();
const MEMORY_FIRST_ID = 2 ** 31;

function memoryAccount(scope: string): MemoryAccount {
  let account = memory.get(scope);
  if (!account) {
    account = {
      nextId: MEMORY_FIRST_ID,
      connectors: new Map(),
      subAgents: new Map(),
      disabledToolServers: new Map(),
    };
    memory.set(scope, account);
  }
  return account;
}

/** A stable number for a tool server the backend list knows only by name. */
function numberFor(key: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return MEMORY_FIRST_ID + (hash >>> 0);
}

function viewFromBackend(key: string, raw: any): ToolServerView {
  const remote = typeof raw?.url === 'string' && raw.url !== '';
  return {
    id: numberFor(key),
    mcp_id: null,
    mcp_name: key,
    mcp_key: key,
    mcp_desc: typeof raw?.description === 'string' ? raw.description : '',
    type: remote ? TOOL_SERVER_REMOTE : TOOL_SERVER_LOCAL,
    status: TOOL_SERVER_ENABLED,
    command: typeof raw?.command === 'string' ? raw.command : '',
    args:
      Array.isArray(raw?.args) && raw.args.length
        ? JSON.stringify(raw.args.map(String))
        : '',
    env: raw?.env && typeof raw.env === 'object' ? { ...raw.env } : {},
    server_url: remote ? raw.url : '',
    updated_at: '',
  };
}

function parseArgs(args: string): string[] {
  if (!args) return [];
  try {
    const parsed: unknown = JSON.parse(args);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function startupEntry(server: ToolServerView): Record<string, unknown> {
  if (server.type === TOOL_SERVER_REMOTE) return { url: server.server_url };
  return {
    ...(server.mcp_desc ? { description: server.mcp_desc } : {}),
    command: server.command,
    args: parseArgs(server.args),
    ...(Object.keys(server.env).length ? { env: { ...server.env } } : {}),
  };
}

// ---- Connector settings ----

export async function listConnectorSettings(): Promise<ConnectorSettingView[]> {
  const current = await session();
  if (!current) return [];
  if (!current.api) {
    return [...memoryAccount(current.scope).connectors.values()].map(
      (setting) => ({ ...setting })
    );
  }
  await takeOverEarlierSettings(current);
  return (
    await current.api.connectorSettingList({ account_scope: current.scope })
  ).records;
}

/**
 * Save one connector setting. `runtime` says that tools of the local backend
 * read the value by its name; leave it out for a value that only this window
 * uses, such as a "connected" note.
 */
export async function saveConnectorSetting(
  group: string,
  name: string,
  value: string,
  options: { runtime?: boolean } = {}
): Promise<void> {
  const current = await session();
  if (!current) throw new Error('Sign in to save connector settings');
  if (!current.api) {
    const connectors = memoryAccount(current.scope).connectors;
    if (value === '') connectors.delete(name);
    else if (value !== SAVED_VALUE_MARKER || !connectors.has(name))
      connectors.set(name, {
        id: name,
        config_group: group,
        config_name: name,
        config_value: value,
        is_set: true,
        runtime: options.runtime ?? connectors.get(name)?.runtime ?? false,
        updated_at: new Date().toISOString(),
      });
    return;
  }
  await current.api.connectorSettingSave({
    account_scope: current.scope,
    config_group: group,
    config_name: name,
    config_value: value,
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
  });
  await refreshBackend(current);
}

/**
 * Note that a connector is set up. Only this window reads the note. A value
 * that is already saved under the same name is left as it is.
 */
export async function noteConnectorConnected(
  group: string,
  name: string,
  note: string
): Promise<void> {
  const saved = await listConnectorSettings();
  if (saved.some((setting) => setting.config_name === name)) return;
  await saveConnectorSetting(group, name, note, { runtime: false });
}

/**
 * Forget values that tools read under these names. A note that a connector is
 * set up stays.
 */
export async function removeConnectorValues(names: string[]): Promise<void> {
  const saved = await listConnectorSettings();
  await removeConnectorSettings(
    saved
      .filter(
        (setting) => setting.runtime && names.includes(setting.config_name)
      )
      .map((setting) => setting.config_name)
  );
}

export async function removeConnectorSettings(names: string[]): Promise<void> {
  const current = await session();
  if (!current || names.length === 0) return;
  if (!current.api) {
    const connectors = memoryAccount(current.scope).connectors;
    names.forEach((name) => connectors.delete(name));
    return;
  }
  await current.api.connectorSettingRemove({
    account_scope: current.scope,
    config_names: names,
    email: current.email,
  });
  await refreshBackend(current);
}

// ---- Tool servers ----

export async function listToolServers(): Promise<ToolServerView[]> {
  const current = await session();
  if (!current) return [];
  if (!current.api) {
    const listed = Object.entries((await mcpList()).mcpServers).map(
      ([key, raw]) => viewFromBackend(key, raw)
    );
    const disabled = memoryAccount(current.scope).disabledToolServers;
    listed.forEach((server) => disabled.delete(server.mcp_key));
    return [...listed, ...disabled.values()];
  }
  await takeOverEarlierSettings(current);
  return (await current.api.toolServerList({ account_scope: current.scope }))
    .records;
}

export async function saveToolServer(
  input: ToolServerInput
): Promise<ToolServerView> {
  const current = await session();
  if (!current) throw new Error('Sign in to save a tool server');
  if (current.api) {
    return current.api.toolServerSave({
      ...input,
      account_scope: current.scope,
    });
  }
  const key = (input.mcp_key ?? input.mcp_name).trim();
  const view: ToolServerView = {
    id: numberFor(key),
    mcp_id: input.mcp_id ?? null,
    mcp_name: input.mcp_name,
    mcp_key: key,
    mcp_desc: input.mcp_desc ?? '',
    type: input.type,
    status: input.status ?? TOOL_SERVER_ENABLED,
    command: input.command ?? '',
    args: input.args?.length ? JSON.stringify(input.args) : '',
    env: { ...(input.env ?? {}) },
    server_url: input.server_url ?? '',
    updated_at: new Date().toISOString(),
  };
  const disabled = memoryAccount(current.scope).disabledToolServers;
  if (view.status === TOOL_SERVER_ENABLED) {
    disabled.delete(key);
    await mcpUpdate(key, startupEntry(view));
  } else {
    disabled.set(key, view);
    await mcpRemove(key);
  }
  return view;
}

export async function setToolServerEnabled(
  server: ToolServerView,
  enabled: boolean
): Promise<void> {
  const current = await session();
  if (!current) return;
  if (current.api) {
    await current.api.toolServerSetStatus({
      account_scope: current.scope,
      id: server.id,
      status: enabled ? TOOL_SERVER_ENABLED : TOOL_SERVER_DISABLED,
    });
    return;
  }
  const disabled = memoryAccount(current.scope).disabledToolServers;
  if (enabled) {
    await mcpInstall(server.mcp_key, startupEntry(server));
    disabled.delete(server.mcp_key);
  } else {
    await mcpRemove(server.mcp_key);
    disabled.set(server.mcp_key, {
      ...server,
      status: TOOL_SERVER_DISABLED,
    });
  }
}

export async function removeToolServer(server: ToolServerView): Promise<void> {
  const current = await session();
  if (!current) return;
  if (current.api) {
    await current.api.toolServerRemove({
      account_scope: current.scope,
      id: server.id,
    });
    return;
  }
  memoryAccount(current.scope).disabledToolServers.delete(server.mcp_key);
  await mcpRemove(server.mcp_key);
}

/**
 * The enabled tool servers as a run sends them. In the desktop app saved
 * environment values are markers, which the local backend fills in.
 */
export async function enabledToolServerConfig(): Promise<ToolServerStartupConfig> {
  const servers = await listToolServers();
  const mcpServers: ToolServerStartupConfig['mcpServers'] = {};
  for (const server of servers) {
    if (server.status === TOOL_SERVER_ENABLED)
      mcpServers[server.mcp_key] = startupEntry(server);
  }
  return { mcpServers };
}

// ---- Sub-agent providers ----

export async function listSubAgentProviders(): Promise<SubAgentProviderView[]> {
  const current = await session();
  if (!current) return [];
  if (!current.api) {
    return [...memoryAccount(current.scope).subAgents.values()].map(
      (provider) => ({ ...provider })
    );
  }
  return (
    await current.api.subAgentProviderList({ account_scope: current.scope })
  ).records;
}

export async function saveSubAgentProvider(
  input: SubAgentProviderInput
): Promise<void> {
  const current = await session();
  if (!current) throw new Error('Sign in to save a sub-agent');
  if (current.api) {
    await current.api.subAgentProviderSave({
      ...input,
      account_scope: current.scope,
    });
    return;
  }
  const account = memoryAccount(current.scope);
  const previous = account.subAgents.get(input.provider_name);
  if (input.enabled)
    account.subAgents.forEach((other) => {
      other.enabled = false;
    });
  account.subAgents.set(input.provider_name, {
    id: previous?.id ?? account.nextId++,
    provider_name: input.provider_name,
    enabled: input.enabled,
    api_key: input.api_key.trim() || previous?.api_key || '',
    endpoint_url: input.endpoint_url,
    agent_name: input.agent_name,
    config: { ...input.config },
    updated_at: new Date().toISOString(),
  });
}

export async function removeSubAgentProvider(
  providerName: string
): Promise<void> {
  const current = await session();
  if (!current) return;
  if (current.api) {
    await current.api.subAgentProviderRemove({
      account_scope: current.scope,
      provider_name: providerName,
    });
    return;
  }
  memoryAccount(current.scope).subAgents.delete(providerName);
}

/** Test seam: forget what the browser fallback holds. */
export function resetDeviceSettingsMemory(): void {
  memory.clear();
  takeOvers.clear();
}
