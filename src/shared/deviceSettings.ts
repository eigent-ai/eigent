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

// Contract between the app window and the desktop host for connector
// settings, the user's own tool servers and sub-agent providers. They are
// kept on this device only.

import { SAVED_VALUE_MARKER } from './modelConfiguration';

export { SAVED_VALUE_MARKER };

/** Where values are kept: the OS key store, or memory until quit. */
export type DeviceSettingsStorage = 'secure' | 'session';

export interface DeviceSettingsScope {
  /** SHA-256 hex that names the signed-in account on this device. */
  account_scope: string;
}

/**
 * Connector settings whose value is a plain switch. The app window gets these
 * values back; every other saved value is shown as the marker.
 */
export const PLAIN_CONNECTOR_SETTINGS: readonly string[] = ['QUERIT_ENABLED'];

// ---- Connector settings ----

/** One saved connector setting, shaped like the list the app already uses. */
export interface ConnectorSettingView {
  /** Same as `config_name`: a name is unique for an account. */
  id: string;
  config_group: string;
  config_name: string;
  /** The marker for a saved value; the value itself for a plain switch. */
  config_value: string;
  is_set: boolean;
  /**
   * Whether tools of the local backend read this value by its name. False for
   * a note that only this window uses.
   */
  runtime: boolean;
  updated_at: string;
}

export interface ConnectorSettingList {
  storage: DeviceSettingsStorage;
  records: ConnectorSettingView[];
}

export interface ConnectorSettingSaveRequest extends DeviceSettingsScope {
  config_group: string;
  config_name: string;
  /** The marker keeps the saved value. */
  config_value: string;
  /** Whether tools of the local backend read this value by its name. */
  runtime?: boolean;
}

export interface ConnectorSettingRemoveRequest extends DeviceSettingsScope {
  config_names: string[];
  /** Sign-in address; names the settings file older versions wrote. */
  email?: string;
}

// ---- Tool servers ----

export const TOOL_SERVER_LOCAL = 1;
export const TOOL_SERVER_REMOTE = 2;
export const TOOL_SERVER_ENABLED = 1;
export const TOOL_SERVER_DISABLED = 2;

/** One of the user's tool servers. Environment values are markers. */
export interface ToolServerView {
  /** Issued on this device. */
  id: number;
  /** Catalogue tool this server was installed from, when there is one. */
  mcp_id: number | null;
  mcp_name: string;
  /** Name the server runs under; unique for an account. */
  mcp_key: string;
  mcp_desc: string;
  /** 1 local command, 2 remote address. */
  type: number;
  /** 1 enabled, 2 disabled. */
  status: number;
  command: string;
  /** JSON array text, as the settings form edits it. */
  args: string;
  env: Record<string, string>;
  /** Address without sign-in part and query. */
  server_url: string;
  updated_at: string;
}

export interface ToolServerList {
  storage: DeviceSettingsStorage;
  records: ToolServerView[];
}

export interface ToolServerSaveRequest extends DeviceSettingsScope {
  /** Present when an existing server is edited. */
  id?: number;
  mcp_id?: number | null;
  mcp_name: string;
  mcp_key?: string;
  mcp_desc?: string;
  type: number;
  status?: number;
  command?: string;
  args?: string[];
  /** A marker keeps the saved value of that name. */
  env?: Record<string, string>;
  server_url?: string;
}

export interface ToolServerLookup extends DeviceSettingsScope {
  id: number;
}

export interface ToolServerStatusRequest extends ToolServerLookup {
  status: number;
}

// ---- Sub-agent providers ----

/** One sub-agent provider. The key is the marker when one is saved. */
export interface SubAgentProviderView {
  /** Issued on this device. */
  id: number;
  provider_name: string;
  enabled: boolean;
  api_key: string;
  endpoint_url: string;
  agent_name: string;
  config: Record<string, string | number>;
  updated_at: string;
}

export interface SubAgentProviderList {
  storage: DeviceSettingsStorage;
  records: SubAgentProviderView[];
}

export interface SubAgentProviderSaveRequest extends DeviceSettingsScope {
  provider_name: string;
  enabled: boolean;
  /** The marker, or an empty text, keeps the saved key. */
  api_key: string;
  endpoint_url: string;
  agent_name: string;
  config: Record<string, string | number>;
}

export interface SubAgentProviderLookup extends DeviceSettingsScope {
  provider_name: string;
}

// ---- Settings older versions kept in plain files ----

export interface DeviceSettingsTakeOverRequest extends DeviceSettingsScope {
  /** Sign-in address; names the settings file older versions wrote. */
  email: string;
  /** Connector setting names to take over, each with its connector. */
  connector_names: Record<string, string>;
}

export interface DeviceSettingsTakeOverResult {
  connectors: number;
  tool_servers: number;
}
