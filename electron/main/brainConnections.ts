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

/**
 * The Brains this app can reach, as the main process knows them.
 *
 * The Brain the app starts itself listens on this computer; `localBrainUrl`
 * is the one place that says where. Other Brains are named by the user in
 * `~/.eigent/connections.json`:
 *
 *   {
 *     "version": 1,
 *     "connections": [
 *       {
 *         "id": "office",
 *         "name": "Office server",
 *         "url": "https://eigent.example",
 *         "tokenEnv": "EIGENT_OFFICE_TOKEN"
 *       }
 *     ]
 *   }
 *
 * It says how to reach them, not which Spaces run there: that is part of the
 * Space, kept on the server, and chosen in the app.
 *
 * A connection says where its access token is kept (`tokenEnv`: the name of
 * an environment variable, or `tokenFile`: a file that holds it), never the
 * token itself. Only the main process reads the token, and it hands it to the
 * app's own window when a request needs it.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The address of the Brain that this app started, on this computer. */
export function localBrainUrl(port: number, pathname = ''): string {
  return `http://127.0.0.1:${port}${pathname}`;
}

export const BRAIN_CONNECTIONS_LIST_CHANNEL = 'brain-connections:list';
export const BRAIN_CONNECTIONS_TOKEN_CHANNEL = 'brain-connections:token';

/** A connection as the user wrote it, checked. */
export interface BrainConnectionSetting {
  id: string;
  name?: string;
  url: string;
  tokenEnv?: string;
  tokenFile?: string;
  sendAccount: boolean;
}

/** What the app's window may know about a connection: no token. */
export interface BrainConnectionInfo {
  id: string;
  name?: string;
  url: string;
  sendAccount: boolean;
  /** Plain http to another machine: the token can be read on the way. */
  unencrypted: boolean;
}

export interface BrainConnectionSettings {
  connections: BrainConnectionSetting[];
  /** What is wrong with an entry or the file, for the log. */
  problems: string[];
}

const CONNECTION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_CONNECTIONS = 32;

export function brainConnectionsFile(home: string = os.homedir()): string {
  return path.join(home, '.eigent', 'connections.json');
}

function usableUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** True when what is sent to `url` can be read on the network. */
export function isUnencrypted(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return (
    protocol === 'http:' &&
    hostname !== 'localhost' &&
    hostname !== '[::1]' &&
    !/^127\.\d+\.\d+\.\d+$/.test(hostname)
  );
}

/** Check what the settings file holds. Entries that are wrong are left out. */
export function parseBrainConnectionSettings(
  text: string
): BrainConnectionSettings {
  const problems: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { connections: [], problems: ['The file is not valid JSON.'] };
  }
  const entries = (data as { connections?: unknown } | null)?.connections;
  if (
    !data ||
    typeof data !== 'object' ||
    (data as { version?: unknown }).version !== 1 ||
    !Array.isArray(entries)
  ) {
    return {
      connections: [],
      problems: ['Expected { "version": 1, "connections": [...] }.'],
    };
  }
  const connections: BrainConnectionSetting[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of entries.slice(0, MAX_CONNECTIONS).entries()) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const label = `Connection ${index + 1}`;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!CONNECTION_ID.test(id) || id === 'local' || seen.has(id)) {
      problems.push(`${label}: "id" is missing, not usable or used twice.`);
      continue;
    }
    const url = usableUrl(item.url);
    if (!url) {
      problems.push(`${label} (${id}): "url" is not an http or https address.`);
      continue;
    }
    const tokenEnv =
      typeof item.tokenEnv === 'string' ? item.tokenEnv.trim() : '';
    const tokenFile =
      typeof item.tokenFile === 'string' ? item.tokenFile.trim() : '';
    if (Boolean(tokenEnv) === Boolean(tokenFile)) {
      problems.push(
        `${label} (${id}): give exactly one of "tokenEnv" and "tokenFile".`
      );
      continue;
    }
    if (tokenEnv && !ENV_NAME.test(tokenEnv)) {
      problems.push(`${label} (${id}): "tokenEnv" is not a variable name.`);
      continue;
    }
    seen.add(id);
    connections.push({
      id,
      ...(typeof item.name === 'string' && item.name.trim()
        ? { name: item.name.trim().slice(0, 80) }
        : {}),
      url,
      ...(tokenEnv ? { tokenEnv } : { tokenFile }),
      sendAccount: item.sendAccount === true,
    });
    if (isUnencrypted(url)) {
      problems.push(
        `${label} (${id}): ${url} is not encrypted. The access token and your Tasks can be read on the network. Use an https address when you can.`
      );
    }
  }
  if (entries.length > MAX_CONNECTIONS) {
    problems.push(`Only the first ${MAX_CONNECTIONS} connections are used.`);
  }
  return { connections, problems };
}

export interface BrainConnectionSources {
  /** Text of the settings file, or null when there is none. */
  readSettings: () => string | null;
  env: Record<string, string | undefined>;
  /** Text of a token file. Throws when it cannot be read. */
  readTokenFile: (file: string) => string;
  home: string;
}

export function defaultBrainConnectionSources(): BrainConnectionSources {
  const file = brainConnectionsFile();
  return {
    readSettings: () => {
      try {
        return fs.readFileSync(file, 'utf-8');
      } catch {
        return null;
      }
    },
    env: process.env,
    readTokenFile: (tokenFile) => fs.readFileSync(tokenFile, 'utf-8'),
    home: os.homedir(),
  };
}

export function loadBrainConnectionSettings(
  sources: BrainConnectionSources
): BrainConnectionSettings {
  const text = sources.readSettings();
  // No file: the app has the Brain it starts itself and no other.
  if (text === null) return { connections: [], problems: [] };
  return parseBrainConnectionSettings(text);
}

export function listBrainConnectionInfo(
  sources: BrainConnectionSources
): BrainConnectionInfo[] {
  return loadBrainConnectionSettings(sources).connections.map(
    ({ id, name, url, sendAccount }) => ({
      id,
      ...(name ? { name } : {}),
      url,
      sendAccount,
      unencrypted: isUnencrypted(url),
    })
  );
}

/**
 * The access token of a connection, read from where its setting says it is.
 * An empty string when the connection is unknown or the token is not there:
 * the Brain then refuses the request and says why.
 */
export function readBrainConnectionToken(
  id: unknown,
  sources: BrainConnectionSources
): string {
  if (typeof id !== 'string') return '';
  const setting = loadBrainConnectionSettings(sources).connections.find(
    (connection) => connection.id === id
  );
  if (!setting) return '';
  if (setting.tokenEnv) return (sources.env[setting.tokenEnv] ?? '').trim();
  if (!setting.tokenFile) return '';
  const file = setting.tokenFile.startsWith('~')
    ? path.join(sources.home, setting.tokenFile.slice(1))
    : setting.tokenFile;
  try {
    return sources.readTokenFile(file).trim();
  } catch {
    return '';
  }
}
