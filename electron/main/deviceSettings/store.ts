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

// Device-local store for connector settings, the user's own tool servers and
// sub-agent providers.
//
//   - Everything here lives on this device only. Nothing is sent to a server.
//   - Values are encrypted with Electron `safeStorage`, which uses the
//     operating system's key store. Names and other plain details stay
//     readable so lists can be shown without decrypting anything.
//   - The app window can save, list and remove. In place of a saved value it
//     gets a marker; only the local backend can resolve a value.
//   - Without a usable OS key store, values are kept in memory until the app
//     quits instead of being written to disk in plain text.

import { safeStorage } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { splitEndpoint } from '../modelConfigurations/secretValues';
import {
  PLAIN_CONNECTOR_SETTINGS,
  SAVED_VALUE_MARKER,
  TOOL_SERVER_DISABLED,
  TOOL_SERVER_ENABLED,
  TOOL_SERVER_LOCAL,
  TOOL_SERVER_REMOTE,
  type ConnectorSettingList,
  type ConnectorSettingSaveRequest,
  type ConnectorSettingView,
  type DeviceSettingsStorage,
  type LegacyToolServer,
  type ResolvedConnectorValues,
  type ResolvedSubAgentProvider,
  type ResolvedToolServer,
  type SubAgentProviderList,
  type SubAgentProviderLookup,
  type SubAgentProviderSaveRequest,
  type SubAgentProviderView,
  type ToolServerList,
  type ToolServerLookup,
  type ToolServerSaveRequest,
  type ToolServerStatusRequest,
  type ToolServerView,
} from './types';

const FORMAT_VERSION = 1;
const FILE_NAME = 'device-settings.v1.json';
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_CONNECTOR_SETTINGS = 512;
const MAX_TOOL_SERVERS = 256;
const MAX_ENV_ENTRIES = 128;
const MAX_ARGS = 256;
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_CONFIG_ENTRIES = 32;
const PLAIN_NAMES = new Set(PLAIN_CONNECTOR_SETTINGS);

/**
 * Identifiers issued on this device start above the largest 32-bit integer,
 * so one can never equal an identifier that a server issued earlier.
 */
export const FIRST_DEVICE_SETTING_ID = 2 ** 31;

interface DeviceSettingsCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
  getSelectedStorageBackend?(): string;
}

interface StoredConnectorSetting {
  group: string;
  name: string;
  runtime: boolean;
  /** Set for a plain switch; such a value is not encrypted. */
  plain: string | null;
  /** base64 of the encrypted value; null when none is on disk. */
  secret: string | null;
  updated_at: string;
}

interface ToolServerSecret {
  env: Record<string, string>;
  /** Present only when the address itself carries credentials. */
  url?: string;
}

interface StoredToolServer {
  id: number;
  catalog_id: number | null;
  name: string;
  key: string;
  description: string;
  type: number;
  enabled: boolean;
  command: string;
  args: string[];
  env_names: string[];
  url: string;
  url_has_secret: boolean;
  /** base64 of the encrypted `ToolServerSecret`; null when none is on disk. */
  secret: string | null;
  updated_at: string;
}

interface StoredSubAgentProvider {
  id: number;
  provider_name: string;
  enabled: boolean;
  endpoint_url: string;
  agent_name: string;
  config: Record<string, string | number>;
  has_api_key: boolean;
  /** base64 of the encrypted key; null when none is on disk. */
  secret: string | null;
  updated_at: string;
}

interface AccountDocument {
  next_id: number;
  /** Whether the settings an older version kept in a file were taken over. */
  connectors_taken_over: boolean;
  connectors: Record<string, StoredConnectorSetting>;
  tool_servers: Record<string, StoredToolServer>;
  sub_agents: Record<string, StoredSubAgentProvider>;
}

interface StoreDocument {
  version: 1;
  /** The tool server file older versions wrote belongs to the whole device. */
  tool_servers_taken_over: boolean;
  accounts: Record<string, AccountDocument>;
}

export interface DeviceSettingsStoreOptions {
  rootDir?: string;
  crypto?: DeviceSettingsCrypto;
  platform?: NodeJS.Platform;
  now?: () => Date;
  randomBytes?: (size: number) => Buffer;
}

export class DeviceSettingsError extends Error {
  constructor(
    readonly code:
      | 'invalid_request'
      | 'not_found'
      | 'conflict'
      | 'key_required'
      | 'limit_reached'
      | 'storage_failed',
    message: string
  ) {
    super(message);
    this.name = 'DeviceSettingsError';
  }
}

function defaultCrypto(): DeviceSettingsCrypto {
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (value) => safeStorage.encryptString(value),
    decryptString: (value) => safeStorage.decryptString(value),
    getSelectedStorageBackend:
      typeof safeStorage.getSelectedStorageBackend === 'function'
        ? () => safeStorage.getSelectedStorageBackend()
        : undefined,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(what: string): DeviceSettingsError {
  return new DeviceSettingsError('invalid_request', `${what} is invalid`);
}

function assertScope(scope: unknown): asserts scope is string {
  if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/u.test(scope)) {
    throw invalid('Account scope');
  }
}

function assertRequest(
  value: unknown
): asserts value is { account_scope: string } {
  if (!isPlainObject(value)) throw invalid('Request');
  assertScope(value.account_scope);
}

function assertId(id: unknown): asserts id is number {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new DeviceSettingsError('not_found', 'Not saved on this device');
  }
}

/** One line of text without control characters. */
function line(value: unknown, what: string, max: number, min = 0): string {
  if (
    typeof value !== 'string' ||
    value.length < min ||
    value.length > max ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw invalid(what);
  }
  return value;
}

/** A value to keep: any text up to the size limit, without a NUL. */
function secretText(value: unknown, what: string): string {
  if (
    typeof value !== 'string' ||
    value.includes('\u0000') ||
    Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES
  ) {
    throw invalid(what);
  }
  return value;
}

function settingName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(value)
  ) {
    throw invalid('Setting name');
  }
  return value;
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isStoredConnector(value: unknown): value is StoredConnectorSetting {
  return (
    isPlainObject(value) &&
    isText(value.group) &&
    isText(value.name) &&
    typeof value.runtime === 'boolean' &&
    (value.plain === null || isText(value.plain)) &&
    (value.secret === null || isText(value.secret)) &&
    isText(value.updated_at)
  );
}

function isStoredToolServer(value: unknown): value is StoredToolServer {
  return (
    isPlainObject(value) &&
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id) &&
    value.id >= FIRST_DEVICE_SETTING_ID &&
    (value.catalog_id === null ||
      (typeof value.catalog_id === 'number' &&
        Number.isSafeInteger(value.catalog_id))) &&
    isText(value.name) &&
    isText(value.key) &&
    isText(value.description) &&
    (value.type === TOOL_SERVER_LOCAL || value.type === TOOL_SERVER_REMOTE) &&
    typeof value.enabled === 'boolean' &&
    isText(value.command) &&
    Array.isArray(value.args) &&
    value.args.every(isText) &&
    Array.isArray(value.env_names) &&
    value.env_names.every(isText) &&
    isText(value.url) &&
    typeof value.url_has_secret === 'boolean' &&
    (value.secret === null || isText(value.secret)) &&
    isText(value.updated_at)
  );
}

function isStoredSubAgent(value: unknown): value is StoredSubAgentProvider {
  return (
    isPlainObject(value) &&
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id) &&
    value.id >= FIRST_DEVICE_SETTING_ID &&
    isText(value.provider_name) &&
    typeof value.enabled === 'boolean' &&
    isText(value.endpoint_url) &&
    isText(value.agent_name) &&
    isPlainObject(value.config) &&
    Object.values(value.config).every(
      (item) => isText(item) || typeof item === 'number'
    ) &&
    typeof value.has_api_key === 'boolean' &&
    (value.secret === null || isText(value.secret)) &&
    isText(value.updated_at)
  );
}

function emptyAccount(): AccountDocument {
  return {
    next_id: FIRST_DEVICE_SETTING_ID,
    connectors_taken_over: false,
    connectors: {},
    tool_servers: {},
    sub_agents: {},
  };
}

export class DeviceSettingsStore {
  readonly rootDir: string;
  readonly filePath: string;
  private readonly encryption: DeviceSettingsCrypto;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly randomBytes: (size: number) => Buffer;
  /** Values of this run, used when the OS key store is unusable. */
  private readonly sessionValues = new Map<string, string>();
  /** Set when the file on disk could not be read as a store document. */
  private unreadableFile = false;

  constructor(options: DeviceSettingsStoreOptions = {}) {
    this.rootDir =
      options.rootDir ?? path.join(os.homedir(), '.eigent', 'secure');
    this.filePath = path.join(this.rootDir, FILE_NAME);
    this.encryption = options.crypto ?? defaultCrypto();
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => new Date());
    this.randomBytes = options.randomBytes ?? crypto.randomBytes;
  }

  storage(): DeviceSettingsStorage {
    return this.canEncrypt() ? 'secure' : 'session';
  }

  // ---- Connector settings ----

  listConnectorSettings(accountScope: string): ConnectorSettingList {
    assertScope(accountScope);
    const account = this.readDocument().accounts[accountScope];
    const records: ConnectorSettingView[] = [];
    for (const setting of Object.values(account?.connectors ?? {})) {
      const value = this.connectorValue(accountScope, setting);
      // A value this device can no longer read counts as not saved.
      if (value === null) continue;
      records.push({
        id: setting.name,
        config_group: setting.group,
        config_name: setting.name,
        config_value: PLAIN_NAMES.has(setting.name)
          ? value
          : SAVED_VALUE_MARKER,
        is_set: true,
        runtime: setting.runtime,
        updated_at: setting.updated_at,
      });
    }
    records.sort((left, right) =>
      left.config_name.localeCompare(right.config_name)
    );
    return { storage: this.storage(), records };
  }

  saveConnectorSetting(request: ConnectorSettingSaveRequest): void {
    assertRequest(request);
    const name = settingName(request.config_name);
    const group = line(request.config_group, 'Connector name', 128);
    const value = secretText(request.config_value, 'Setting value');
    const document = this.readDocument();
    const account = (document.accounts[request.account_scope] ??=
      emptyAccount());
    const previous = account.connectors[name];
    if (value === '') {
      this.forgetConnector(request.account_scope, account, name);
      this.atomicWrite(document);
      return;
    }
    const keep = value === SAVED_VALUE_MARKER;
    const kept = previous
      ? this.connectorValue(request.account_scope, previous)
      : null;
    if (keep && kept === null) {
      throw new DeviceSettingsError(
        'key_required',
        'This value must be entered again on this device'
      );
    }
    if (
      !previous &&
      Object.keys(account.connectors).length >= MAX_CONNECTOR_SETTINGS
    ) {
      throw new DeviceSettingsError(
        'limit_reached',
        'Too many connector settings are saved on this device'
      );
    }
    const setting: StoredConnectorSetting = {
      group,
      name,
      runtime: request.runtime ?? previous?.runtime ?? false,
      plain: null,
      secret: null,
      updated_at: this.now().toISOString(),
    };
    this.protectConnector(
      request.account_scope,
      setting,
      keep ? (kept as string) : value
    );
    account.connectors[name] = setting;
    this.atomicWrite(document);
  }

  removeConnectorSettings(accountScope: string, names: unknown): void {
    assertScope(accountScope);
    if (!Array.isArray(names)) throw invalid('Request');
    const document = this.readDocument();
    const account = document.accounts[accountScope];
    let changed = false;
    for (const name of names) {
      if (typeof name !== 'string') continue;
      this.sessionValues.delete(this.sessionKey(accountScope, 'c', name));
      if (account?.connectors[name]) {
        delete account.connectors[name];
        changed = true;
      }
    }
    if (changed) this.atomicWrite(document);
  }

  /** Whether the settings an older version kept in a file were taken over. */
  connectorsTakenOver(accountScope: string): boolean {
    assertScope(accountScope);
    return Boolean(
      this.readDocument().accounts[accountScope]?.connectors_taken_over
    );
  }

  /**
   * Take over the connector settings an older version kept in a plain file.
   * Runs once per account and only when values can be written encrypted.
   * Returns the names that are now saved here, or null when nothing was done.
   */
  takeOverConnectorSettings(
    accountScope: string,
    entries: Array<{ name: string; group: string; value: string }>
  ): string[] | null {
    assertScope(accountScope);
    if (!this.canEncrypt()) return null;
    const document = this.readDocument();
    const account = (document.accounts[accountScope] ??= emptyAccount());
    if (account.connectors_taken_over) return null;
    const taken: string[] = [];
    const timestamp = this.now().toISOString();
    for (const entry of entries) {
      if (
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(entry.name) ||
        entry.value === '' ||
        entry.value.includes('\u0000') ||
        Buffer.byteLength(entry.value, 'utf8') > MAX_VALUE_BYTES ||
        Object.keys(account.connectors).length >= MAX_CONNECTOR_SETTINGS
      ) {
        continue;
      }
      // A value entered since the update wins over the older file.
      if (!account.connectors[entry.name]) {
        const setting: StoredConnectorSetting = {
          group: entry.group.slice(0, 128),
          name: entry.name,
          runtime: true,
          plain: null,
          secret: null,
          updated_at: timestamp,
        };
        this.protectConnector(accountScope, setting, entry.value);
        account.connectors[entry.name] = setting;
      }
      taken.push(entry.name);
    }
    account.connectors_taken_over = true;
    this.atomicWrite(document);
    return taken;
  }

  /** Every connector value of an account. Never sent to the window. */
  resolveConnectorValues(accountScope: string): ResolvedConnectorValues {
    assertScope(accountScope);
    const account = this.readDocument().accounts[accountScope];
    const values: Record<string, string> = {};
    const runtimeNames: string[] = [];
    for (const setting of Object.values(account?.connectors ?? {})) {
      const value = this.connectorValue(accountScope, setting);
      if (value === null) continue;
      values[setting.name] = value;
      if (setting.runtime) runtimeNames.push(setting.name);
    }
    return { values, runtime_names: runtimeNames.sort() };
  }

  // ---- Tool servers ----

  listToolServers(accountScope: string): ToolServerList {
    assertScope(accountScope);
    const account = this.readDocument().accounts[accountScope];
    const records = Object.values(account?.tool_servers ?? {})
      .sort((left, right) => left.id - right.id)
      .map((server) => this.toolServerView(server));
    return { storage: this.storage(), records };
  }

  saveToolServer(request: ToolServerSaveRequest): ToolServerView {
    assertRequest(request);
    const document = this.readDocument();
    const account = (document.accounts[request.account_scope] ??=
      emptyAccount());
    let previous: StoredToolServer | undefined;
    if (request.id !== undefined) {
      assertId(request.id);
      previous = account.tool_servers[String(request.id)];
      if (!previous) {
        throw new DeviceSettingsError('not_found', 'Not saved on this device');
      }
    } else if (Object.keys(account.tool_servers).length >= MAX_TOOL_SERVERS) {
      throw new DeviceSettingsError(
        'limit_reached',
        'Too many tool servers are saved on this device'
      );
    }
    const name = line(request.mcp_name, 'Name', 128, 1).trim();
    // The name a server runs under does not change once it is saved.
    const key =
      previous?.key ?? line(request.mcp_key ?? name, 'Name', 128, 1).trim();
    if (!name || !key) throw invalid('Name');
    const taken = Object.values(account.tool_servers).some(
      (other) =>
        other.id !== previous?.id &&
        (other.key.toLowerCase() === key.toLowerCase() ||
          other.name.toLowerCase() === name.toLowerCase())
    );
    if (taken) {
      throw new DeviceSettingsError(
        'conflict',
        'A tool server with this name is already saved on this device'
      );
    }
    if (
      request.type !== TOOL_SERVER_LOCAL &&
      request.type !== TOOL_SERVER_REMOTE
    ) {
      throw invalid('Type');
    }
    if (previous && previous.type !== request.type) throw invalid('Type');
    if (
      request.status !== undefined &&
      request.status !== TOOL_SERVER_ENABLED &&
      request.status !== TOOL_SERVER_DISABLED
    ) {
      throw invalid('Status');
    }
    const saved = previous
      ? this.toolServerSecret(request.account_scope, previous)
      : null;

    const remote = request.type === TOOL_SERVER_REMOTE;
    const command = remote
      ? ''
      : line(request.command ?? '', 'Command', 4096, 1).trim();
    if (!remote && !command) throw invalid('Command');
    const args = remote ? [] : this.cleanArgs(request.args);
    const env = remote
      ? {}
      : this.mergeEnv(request.env, saved?.env ?? {}, previous !== undefined);

    let url = '';
    let urlHasSecret = false;
    let fullUrl: string | undefined;
    if (remote) {
      const input = line(request.server_url ?? '', 'Address', 2048, 1).trim();
      let parsed: URL;
      try {
        parsed = new URL(input);
      } catch {
        throw invalid('Address');
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw invalid('Address');
      }
      const endpoint = splitEndpoint(input);
      url = endpoint.visible;
      urlHasSecret = endpoint.hasSecret;
      fullUrl = endpoint.hasSecret ? input : undefined;
      // An unchanged visible address keeps the saved full address behind it.
      if (
        !endpoint.hasSecret &&
        previous?.url_has_secret &&
        previous.url === endpoint.visible &&
        saved?.url
      ) {
        urlHasSecret = true;
        fullUrl = saved.url;
      }
    }

    const id = previous?.id ?? account.next_id;
    const server: StoredToolServer = {
      id,
      catalog_id:
        request.mcp_id === undefined
          ? (previous?.catalog_id ?? null)
          : typeof request.mcp_id === 'number' &&
              Number.isSafeInteger(request.mcp_id)
            ? request.mcp_id
            : null,
      name,
      key,
      description: line(
        request.mcp_desc ?? previous?.description ?? '',
        'Description',
        2048
      ),
      type: request.type,
      enabled:
        request.status === undefined
          ? (previous?.enabled ?? true)
          : request.status === TOOL_SERVER_ENABLED,
      command,
      args,
      env_names: Object.keys(env),
      url,
      url_has_secret: urlHasSecret,
      secret: null,
      updated_at: this.now().toISOString(),
    };
    this.protect(
      this.sessionKey(request.account_scope, 't', String(id)),
      server,
      JSON.stringify({
        env,
        ...(fullUrl ? { url: fullUrl } : {}),
      } satisfies ToolServerSecret)
    );
    if (!previous) account.next_id = id + 1;
    account.tool_servers[String(id)] = server;
    this.atomicWrite(document);
    return this.toolServerView(server);
  }

  setToolServerStatus(request: ToolServerStatusRequest): void {
    assertRequest(request);
    assertId(request.id);
    if (
      request.status !== TOOL_SERVER_ENABLED &&
      request.status !== TOOL_SERVER_DISABLED
    ) {
      throw invalid('Status');
    }
    const document = this.readDocument();
    const server =
      document.accounts[request.account_scope]?.tool_servers[
        String(request.id)
      ];
    if (!server) {
      throw new DeviceSettingsError('not_found', 'Not saved on this device');
    }
    server.enabled = request.status === TOOL_SERVER_ENABLED;
    server.updated_at = this.now().toISOString();
    this.atomicWrite(document);
  }

  removeToolServer(lookup: ToolServerLookup): void {
    assertRequest(lookup);
    assertId(lookup.id);
    const document = this.readDocument();
    const account = document.accounts[lookup.account_scope];
    this.sessionValues.delete(
      this.sessionKey(lookup.account_scope, 't', String(lookup.id))
    );
    if (!account?.tool_servers[String(lookup.id)]) return;
    delete account.tool_servers[String(lookup.id)];
    this.atomicWrite(document);
  }

  /** Whether the tool server file of older versions was taken over. */
  toolServersTakenOver(): boolean {
    return this.readDocument().tool_servers_taken_over;
  }

  /**
   * Take over the tool servers an older version kept in a plain file. Runs
   * once per device and only when values can be written encrypted. Returns
   * how many servers were taken over, or null when nothing was done.
   */
  takeOverToolServers(
    accountScope: string,
    servers: Record<string, LegacyToolServer>
  ): number | null {
    assertScope(accountScope);
    if (!this.canEncrypt()) return null;
    const document = this.readDocument();
    if (document.tool_servers_taken_over) return null;
    const account = (document.accounts[accountScope] ??= emptyAccount());
    const timestamp = this.now().toISOString();
    let count = 0;
    for (const [rawKey, raw] of Object.entries(servers)) {
      const key = rawKey.trim();
      if (
        !key ||
        key.length > 128 ||
        /[\u0000-\u001f\u007f]/u.test(key) ||
        !isPlainObject(raw) ||
        Object.keys(account.tool_servers).length >= MAX_TOOL_SERVERS ||
        Object.values(account.tool_servers).some(
          (other) => other.key.toLowerCase() === key.toLowerCase()
        )
      ) {
        continue;
      }
      const remote = typeof raw.url === 'string' && raw.url.trim() !== '';
      const command = typeof raw.command === 'string' ? raw.command.trim() : '';
      if (!remote && !command) continue;
      const env: Record<string, string> = {};
      if (!remote && isPlainObject(raw.env)) {
        for (const [envName, envValue] of Object.entries(raw.env).slice(
          0,
          MAX_ENV_ENTRIES
        )) {
          if (
            envName &&
            typeof envValue === 'string' &&
            envValue !== SAVED_VALUE_MARKER &&
            !envValue.includes('\u0000') &&
            Buffer.byteLength(envValue, 'utf8') <= MAX_VALUE_BYTES
          ) {
            env[envName] = envValue;
          }
        }
      }
      const endpoint = remote
        ? splitEndpoint(String(raw.url))
        : { visible: '', hasSecret: false };
      const id = account.next_id;
      const server: StoredToolServer = {
        id,
        catalog_id: null,
        name: key,
        key,
        description:
          typeof raw.description === 'string'
            ? raw.description
                .replace(/[\u0000-\u001f\u007f]/gu, ' ')
                .slice(0, 2048)
            : '',
        type: remote ? TOOL_SERVER_REMOTE : TOOL_SERVER_LOCAL,
        enabled: true,
        command: remote ? '' : command.slice(0, 4096),
        args:
          !remote && Array.isArray(raw.args)
            ? raw.args.slice(0, MAX_ARGS).map(String)
            : [],
        env_names: Object.keys(env),
        url: endpoint.visible,
        url_has_secret: endpoint.hasSecret,
        secret: null,
        updated_at: timestamp,
      };
      this.protect(
        this.sessionKey(accountScope, 't', String(id)),
        server,
        JSON.stringify({
          env,
          ...(endpoint.hasSecret ? { url: String(raw.url).trim() } : {}),
        } satisfies ToolServerSecret)
      );
      account.next_id = id + 1;
      account.tool_servers[String(id)] = server;
      count += 1;
    }
    document.tool_servers_taken_over = true;
    this.atomicWrite(document);
    return count;
  }

  /**
   * The enabled tool servers of an account as a plain start-up list. Saved
   * values are shown as markers, so the list holds nothing secret.
   */
  enabledToolServerList(
    accountScope: string
  ): Record<string, LegacyToolServer> {
    assertScope(accountScope);
    const account = this.readDocument().accounts[accountScope];
    const servers: Record<string, LegacyToolServer> = {};
    for (const server of Object.values(account?.tool_servers ?? {}).sort(
      (left, right) => left.id - right.id
    )) {
      if (!server.enabled) continue;
      servers[server.key] =
        server.type === TOOL_SERVER_REMOTE
          ? { url: server.url }
          : {
              ...(server.description
                ? { description: server.description }
                : {}),
              command: server.command,
              args: [...server.args],
              ...(server.env_names.length
                ? {
                    env: Object.fromEntries(
                      server.env_names.map((name) => [name, SAVED_VALUE_MARKER])
                    ),
                  }
                : {}),
            };
    }
    return servers;
  }

  /** Saved start-up values of the named servers. Never sent to the window. */
  resolveToolServers(
    accountScope: string,
    keys: readonly string[]
  ): Record<string, ResolvedToolServer> {
    assertScope(accountScope);
    const account = this.readDocument().accounts[accountScope];
    const wanted = new Set(keys);
    const resolved: Record<string, ResolvedToolServer> = {};
    for (const server of Object.values(account?.tool_servers ?? {})) {
      if (!wanted.has(server.key)) continue;
      const secret = this.toolServerSecret(accountScope, server);
      resolved[server.key] = {
        env: { ...(secret?.env ?? {}) },
        server_url: server.url,
        url: secret?.url ?? server.url,
      };
    }
    return resolved;
  }

  // ---- Sub-agent providers ----

  listSubAgentProviders(accountScope: string): SubAgentProviderList {
    assertScope(accountScope);
    const account = this.readDocument().accounts[accountScope];
    const records = Object.values(account?.sub_agents ?? {})
      .sort((left, right) => left.id - right.id)
      .map((provider) => this.subAgentView(accountScope, provider));
    return { storage: this.storage(), records };
  }

  saveSubAgentProvider(
    request: SubAgentProviderSaveRequest
  ): SubAgentProviderView {
    assertRequest(request);
    const providerName = settingName(request.provider_name);
    if (typeof request.enabled !== 'boolean') throw invalid('State');
    const endpoint = line(request.endpoint_url, 'Address', 2048, 1).trim();
    const agentName = line(request.agent_name, 'Agent', 256).trim();
    const keyInput = secretText(request.api_key, 'Key');
    if (
      !isPlainObject(request.config) ||
      Object.keys(request.config).length > MAX_CONFIG_ENTRIES
    ) {
      throw invalid('Settings');
    }
    const config: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(request.config)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        config[name] = value;
      } else if (typeof value === 'string') {
        config[name] = line(value, 'Settings', 1024);
      } else {
        throw invalid('Settings');
      }
    }
    const document = this.readDocument();
    const account = (document.accounts[request.account_scope] ??=
      emptyAccount());
    const previous = account.sub_agents[providerName];
    const kept = previous
      ? this.subAgentKey(request.account_scope, previous)
      : null;
    const keep = keyInput.trim() === '' || keyInput === SAVED_VALUE_MARKER;
    // A saved key is only kept for the address it was saved with.
    if (
      keep &&
      (kept === null || !previous || !sameHost(previous.endpoint_url, endpoint))
    ) {
      throw new DeviceSettingsError(
        'key_required',
        'The key must be entered again on this device'
      );
    }
    const id = previous?.id ?? account.next_id;
    const provider: StoredSubAgentProvider = {
      id,
      provider_name: providerName,
      enabled: request.enabled,
      endpoint_url: endpoint,
      agent_name: agentName,
      config,
      has_api_key: true,
      secret: null,
      updated_at: this.now().toISOString(),
    };
    this.protect(
      this.sessionKey(request.account_scope, 's', providerName),
      provider,
      keep ? (kept as string) : keyInput.trim()
    );
    if (!previous) account.next_id = id + 1;
    // Only one provider is in use at a time.
    if (provider.enabled) {
      for (const other of Object.values(account.sub_agents)) {
        other.enabled = false;
      }
    }
    account.sub_agents[providerName] = provider;
    this.atomicWrite(document);
    return this.subAgentView(request.account_scope, provider);
  }

  removeSubAgentProvider(lookup: SubAgentProviderLookup): void {
    assertRequest(lookup);
    const providerName = settingName(lookup.provider_name);
    const document = this.readDocument();
    const account = document.accounts[lookup.account_scope];
    this.sessionValues.delete(
      this.sessionKey(lookup.account_scope, 's', providerName)
    );
    if (!account?.sub_agents[providerName]) return;
    delete account.sub_agents[providerName];
    this.atomicWrite(document);
  }

  /** One provider with its key. Never sent to the window. */
  resolveSubAgentProvider(
    lookup: SubAgentProviderLookup
  ): ResolvedSubAgentProvider {
    assertRequest(lookup);
    const providerName = settingName(lookup.provider_name);
    const provider =
      this.readDocument().accounts[lookup.account_scope]?.sub_agents[
        providerName
      ];
    if (!provider) {
      throw new DeviceSettingsError('not_found', 'Not saved on this device');
    }
    const key = this.subAgentKey(lookup.account_scope, provider);
    if (key === null) {
      throw new DeviceSettingsError(
        'key_required',
        'The key must be entered again on this device'
      );
    }
    return {
      provider_name: provider.provider_name,
      enabled: provider.enabled,
      api_key: key,
      endpoint_url: provider.endpoint_url,
      agent_name: provider.agent_name,
      config: { ...provider.config },
    };
  }

  // ---- Shared ----

  private sessionKey(accountScope: string, kind: string, name: string): string {
    return `${accountScope}:${kind}:${name}`;
  }

  private canEncrypt(): boolean {
    try {
      if (!this.encryption.isEncryptionAvailable()) return false;
      // Linux falls back to a fixed password when no keyring is running.
      return !(
        this.platform === 'linux' &&
        this.encryption.getSelectedStorageBackend?.() === 'basic_text'
      );
    } catch {
      return false;
    }
  }

  /** Put `value` behind `record.secret`, or in memory without a key store. */
  private protect(
    sessionKey: string,
    record: { secret: string | null },
    value: string
  ): void {
    if (this.canEncrypt()) {
      record.secret = this.encryption.encryptString(value).toString('base64');
      this.sessionValues.delete(sessionKey);
    } else {
      record.secret = null;
      this.sessionValues.set(sessionKey, value);
    }
  }

  private reveal(
    sessionKey: string,
    record: { secret: string | null }
  ): string | null {
    const held = this.sessionValues.get(sessionKey);
    if (held !== undefined) return held;
    if (!record.secret || !this.canEncrypt()) return null;
    try {
      return this.encryption.decryptString(
        Buffer.from(record.secret, 'base64')
      );
    } catch {
      // The OS key changed, or the file came from another device.
      return null;
    }
  }

  private protectConnector(
    accountScope: string,
    setting: StoredConnectorSetting,
    value: string
  ): void {
    if (PLAIN_NAMES.has(setting.name)) {
      setting.plain = value;
      setting.secret = null;
      return;
    }
    setting.plain = null;
    this.protect(
      this.sessionKey(accountScope, 'c', setting.name),
      setting,
      value
    );
  }

  private connectorValue(
    accountScope: string,
    setting: StoredConnectorSetting
  ): string | null {
    if (setting.plain !== null) return setting.plain;
    return this.reveal(
      this.sessionKey(accountScope, 'c', setting.name),
      setting
    );
  }

  private forgetConnector(
    accountScope: string,
    account: AccountDocument,
    name: string
  ): void {
    this.sessionValues.delete(this.sessionKey(accountScope, 'c', name));
    delete account.connectors[name];
  }

  private toolServerSecret(
    accountScope: string,
    server: StoredToolServer
  ): ToolServerSecret | null {
    const text = this.reveal(
      this.sessionKey(accountScope, 't', String(server.id)),
      server
    );
    if (text === null) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (
        !isPlainObject(parsed) ||
        !isPlainObject(parsed.env) ||
        Object.values(parsed.env).some((item) => typeof item !== 'string')
      ) {
        return null;
      }
      return {
        env: parsed.env as Record<string, string>,
        ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
      };
    } catch {
      return null;
    }
  }

  private subAgentKey(
    accountScope: string,
    provider: StoredSubAgentProvider
  ): string | null {
    const key = this.reveal(
      this.sessionKey(accountScope, 's', provider.provider_name),
      provider
    );
    return key && key.trim() ? key : null;
  }

  private cleanArgs(args: unknown): string[] {
    if (args === undefined) return [];
    if (!Array.isArray(args) || args.length > MAX_ARGS)
      throw invalid('Arguments');
    return args.map((item) => {
      if (
        typeof item !== 'string' ||
        item.includes('\u0000') ||
        item.length > 8192
      ) {
        throw invalid('Arguments');
      }
      return item;
    });
  }

  /** New values replace saved ones; a marker keeps the value saved there. */
  private mergeEnv(
    input: unknown,
    saved: Record<string, string>,
    editing: boolean
  ): Record<string, string> {
    if (input === undefined) return editing ? { ...saved } : {};
    if (!isPlainObject(input) || Object.keys(input).length > MAX_ENV_ENTRIES) {
      throw invalid('Environment');
    }
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(input)) {
      if (!name || name.length > 256 || /[\u0000-\u001f\u007f=]/u.test(name)) {
        throw invalid('Environment');
      }
      const text = secretText(value, 'Environment');
      if (text === SAVED_VALUE_MARKER) {
        // A marker with nothing saved behind it is dropped.
        if (saved[name] !== undefined) env[name] = saved[name];
      } else {
        env[name] = text;
      }
    }
    return env;
  }

  private toolServerView(server: StoredToolServer): ToolServerView {
    return {
      id: server.id,
      mcp_id: server.catalog_id,
      mcp_name: server.name,
      mcp_key: server.key,
      mcp_desc: server.description,
      type: server.type,
      status: server.enabled ? TOOL_SERVER_ENABLED : TOOL_SERVER_DISABLED,
      command: server.command,
      args: server.args.length ? JSON.stringify(server.args) : '',
      env: Object.fromEntries(
        server.env_names.map((name) => [name, SAVED_VALUE_MARKER])
      ),
      server_url: server.url,
      updated_at: server.updated_at,
    };
  }

  private subAgentView(
    accountScope: string,
    provider: StoredSubAgentProvider
  ): SubAgentProviderView {
    const readable = this.subAgentKey(accountScope, provider) !== null;
    return {
      id: provider.id,
      provider_name: provider.provider_name,
      // A provider whose key cannot be read is not in use.
      enabled: provider.enabled && readable,
      api_key: readable ? SAVED_VALUE_MARKER : '',
      endpoint_url: provider.endpoint_url,
      agent_name: provider.agent_name,
      config: { ...provider.config },
      updated_at: provider.updated_at,
    };
  }

  private readDocument(): StoreDocument {
    const empty = (): StoreDocument => ({
      version: FORMAT_VERSION,
      tool_servers_taken_over: false,
      accounts: {},
    });
    this.unreadableFile = false;
    let content: string;
    try {
      if (!fs.existsSync(this.filePath)) return empty();
      const stat = fs.lstatSync(this.filePath);
      if (
        stat.isSymbolicLink() ||
        !stat.isFile() ||
        stat.size > MAX_FILE_BYTES
      ) {
        throw new Error('unsafe file');
      }
      content = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      // Something is there but cannot be read right now. Answering "nothing
      // saved" would let the next save replace it, so this is an error.
      throw new DeviceSettingsError(
        'storage_failed',
        'Settings on this device could not be read'
      );
    }
    try {
      const parsed: unknown = JSON.parse(content);
      if (
        !isPlainObject(parsed) ||
        parsed.version !== FORMAT_VERSION ||
        typeof parsed.tool_servers_taken_over !== 'boolean' ||
        !isPlainObject(parsed.accounts)
      ) {
        throw new Error('unknown format');
      }
      for (const [scope, account] of Object.entries(parsed.accounts)) {
        assertScope(scope);
        if (
          !isPlainObject(account) ||
          typeof account.next_id !== 'number' ||
          !Number.isSafeInteger(account.next_id) ||
          account.next_id < FIRST_DEVICE_SETTING_ID ||
          typeof account.connectors_taken_over !== 'boolean' ||
          !isPlainObject(account.connectors) ||
          !isPlainObject(account.tool_servers) ||
          !isPlainObject(account.sub_agents)
        ) {
          throw new Error('unknown format');
        }
        for (const [name, setting] of Object.entries(account.connectors)) {
          if (!isStoredConnector(setting) || setting.name !== name) {
            throw new Error('unknown format');
          }
        }
        for (const [id, server] of Object.entries(account.tool_servers)) {
          if (
            !isStoredToolServer(server) ||
            String(server.id) !== id ||
            server.id >= account.next_id
          ) {
            throw new Error('unknown format');
          }
        }
        for (const [name, provider] of Object.entries(account.sub_agents)) {
          if (
            !isStoredSubAgent(provider) ||
            provider.provider_name !== name ||
            provider.id >= account.next_id
          ) {
            throw new Error('unknown format');
          }
        }
      }
      return parsed as unknown as StoreDocument;
    } catch {
      // A file whose content is not a store document must not lock the user
      // out. It is kept aside on the next save and the lists start empty.
      this.unreadableFile = true;
      return empty();
    }
  }

  private ensureSecureDirectory(): void {
    if (fs.existsSync(this.rootDir)) {
      const stat = fs.lstatSync(this.rootDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new DeviceSettingsError(
          'storage_failed',
          'Settings directory is unsafe'
        );
      }
    } else {
      fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
    }
    try {
      fs.chmodSync(this.rootDir, 0o700);
    } catch {
      // Windows and some filesystems do not implement POSIX permissions.
    }
  }

  private keepUnreadableFileAside(): void {
    if (!this.unreadableFile) return;
    this.unreadableFile = false;
    try {
      fs.renameSync(this.filePath, `${this.filePath}.unreadable`);
    } catch {
      // Never delete what could not be kept.
      throw new DeviceSettingsError(
        'storage_failed',
        'Settings on this device could not be saved'
      );
    }
  }

  private atomicWrite(document: StoreDocument): void {
    this.ensureSecureDirectory();
    const serialized = JSON.stringify(document);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_FILE_BYTES) {
      throw new DeviceSettingsError(
        'limit_reached',
        'Too many settings are saved on this device'
      );
    }
    this.keepUnreadableFileAside();
    const temporaryPath = path.join(
      this.rootDir,
      `.${FILE_NAME}.${process.pid}.${this.randomBytes(8).toString('hex')}.tmp`
    );
    let descriptor: number | null = null;
    try {
      descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
      fs.writeFileSync(descriptor, serialized, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = null;
      fs.renameSync(temporaryPath, this.filePath);
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // Best effort on filesystems without POSIX permissions.
      }
    } finally {
      if (descriptor !== null) fs.closeSync(descriptor);
      try {
        fs.unlinkSync(temporaryPath);
      } catch {
        // The successful rename already removed the temporary path.
      }
    }
  }
}

/** Whether two addresses name the same scheme, host and port. */
function sameHost(left: string, right: string): boolean {
  try {
    const first = new URL(left.trim());
    const second = new URL(right.trim());
    return (
      Boolean(first.hostname) &&
      first.protocol === second.protocol &&
      first.hostname === second.hostname &&
      first.port === second.port
    );
  } catch {
    return false;
  }
}
