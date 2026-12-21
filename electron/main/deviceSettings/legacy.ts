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

// Older versions kept connector settings in the account's env file and the
// enabled tool servers, with their environment values, in `mcp.json`. Both
// are taken over into the device store once; the values then leave the plain
// files.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ENV_END,
  ENV_START,
  removeEnvKey,
  userEnvFilePath,
  writeEnvFile,
} from '../utils/envUtil';
import type { DeviceSettingsStore } from './store';
import type {
  DeviceSettingsTakeOverRequest,
  DeviceSettingsTakeOverResult,
  LegacyToolServer,
} from './types';

const MAX_PLAIN_FILE_BYTES = 4 * 1024 * 1024;
const KEPT_ENV_NAMES = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
]);

export interface LegacySettingsPaths {
  /** Env file of the account, as `userEnvFilePath` names it. */
  userEnvFile: (email: string) => string;
  globalEnvFile: string;
  toolServerFile: string;
}

export function defaultLegacySettingsPaths(): LegacySettingsPaths {
  const root = path.join(os.homedir(), '.eigent');
  return {
    userEnvFile: userEnvFilePath,
    globalEnvFile: path.join(root, '.env'),
    toolServerFile: path.join(root, 'mcp.json'),
  };
}

function readPlainFile(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_PLAIN_FILE_BYTES) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/** Values of the block the app wrote into an env file, as its readers saw them. */
export function readEnvBlock(content: string): Record<string, string> {
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((item) => item.trim() === ENV_START);
  const end = lines.findIndex((item) => item.trim() === ENV_END);
  const values: Record<string, string> = {};
  if (start === -1 || end === -1 || end < start) return values;
  for (const item of lines.slice(start + 1, end)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(item);
    if (!match) continue;
    let value = match[2].trim();
    const quote = value[0];
    if (
      value.length >= 2 &&
      (quote === '"' || quote === "'") &&
      value.endsWith(quote)
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/u, '');
    }
    values[match[1]] = value;
  }
  return values;
}

function removeFromEnvFile(filePath: string, names: readonly string[]): void {
  const content = readPlainFile(filePath);
  if (content === null) return;
  let lines = content.split(/\r?\n/);
  const before = lines.length;
  for (const name of names) lines = removeEnvKey(lines, name);
  if (lines.length !== before) writeEnvFile(filePath, lines.join('\n'));
}

/** Remove connector values from the plain files an older version wrote. */
export function removeLegacyConnectorValues(
  email: string | undefined,
  names: readonly string[],
  paths: LegacySettingsPaths = defaultLegacySettingsPaths()
): void {
  if (!names.length) return;
  const files = [paths.globalEnvFile];
  if (email) files.unshift(paths.userEnvFile(email));
  for (const file of files) {
    try {
      removeFromEnvFile(file, names);
    } catch {
      // The value is already in the device store; the old copy stays.
    }
  }
}

function readToolServerFile(
  filePath: string
): Record<string, LegacyToolServer> | null {
  const content = readPlainFile(filePath);
  if (content === null) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    const servers =
      parsed && typeof parsed === 'object'
        ? (parsed as { mcpServers?: unknown }).mcpServers
        : null;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
      return null;
    }
    return servers as Record<string, LegacyToolServer>;
  } catch {
    return null;
  }
}

/**
 * Write the plain list of enabled tool servers that the local backend reads.
 * Saved values appear as markers, so the file holds nothing secret. Without
 * a usable key store the file is left as it is.
 */
export function writeToolServerFile(
  store: DeviceSettingsStore,
  accountScope: string,
  paths: LegacySettingsPaths = defaultLegacySettingsPaths()
): void {
  if (store.storage() !== 'secure') return;
  const serialized = JSON.stringify(
    { mcpServers: store.enabledToolServerList(accountScope) },
    null,
    2
  );
  fs.mkdirSync(path.dirname(paths.toolServerFile), { recursive: true });
  const temporaryPath = `${paths.toolServerFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, serialized, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(temporaryPath, paths.toolServerFile);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function takeOverLegacySettings(
  store: DeviceSettingsStore,
  request: DeviceSettingsTakeOverRequest,
  paths: LegacySettingsPaths = defaultLegacySettingsPaths()
): DeviceSettingsTakeOverResult {
  const result: DeviceSettingsTakeOverResult = {
    connectors: 0,
    tool_servers: 0,
  };
  if (
    !request ||
    typeof request !== 'object' ||
    typeof request.email !== 'string' ||
    !request.connector_names ||
    typeof request.connector_names !== 'object'
  ) {
    return result;
  }
  const scope = request.account_scope;
  // The same block of the env file holds the proxy setting. It is not a
  // connector value and stays where it is, whatever the list of names says.
  const names = Object.entries(request.connector_names).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === 'string' &&
      !KEPT_ENV_NAMES.has(entry[0].toUpperCase())
  );

  if (request.email && names.length > 0 && !store.connectorsTakenOver(scope)) {
    const envFile = paths.userEnvFile(request.email);
    const content = fs.existsSync(envFile) ? readPlainFile(envFile) : '';
    // A file that is there but cannot be read now is tried again next time.
    if (content !== null) {
      const block = readEnvBlock(content);
      const entries = names
        .filter(
          ([name]) => typeof block[name] === 'string' && block[name] !== ''
        )
        .map(([name, group]) => ({ name, group, value: block[name] }));
      const taken = store.takeOverConnectorSettings(scope, entries);
      if (taken !== null) {
        result.connectors = taken.length;
        removeLegacyConnectorValues(request.email, taken, paths);
      }
    }
  }

  if (!store.toolServersTakenOver()) {
    const present = fs.existsSync(paths.toolServerFile);
    const servers = present ? readToolServerFile(paths.toolServerFile) : {};
    // A file that is there but cannot be read now is tried again next time.
    if (servers !== null) {
      const count = store.takeOverToolServers(scope, servers);
      if (count !== null) {
        result.tool_servers = count;
        if (present) writeToolServerFile(store, scope, paths);
      }
    }
  }
  return result;
}
