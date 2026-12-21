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

// A worker remembers which tool servers it uses by name only. The settings of
// a server are read from this device when a run starts.

/** Tool servers by the name each runs under, as a run sends them. */
export type ToolServerStartupConfig = {
  mcpServers: Record<string, Record<string, unknown>>;
};

/** The server names in a saved tool selection. */
export function toolServerNames(selection: unknown): string[] {
  const servers = (selection as { mcpServers?: unknown } | null | undefined)
    ?.mcpServers;
  return servers && typeof servers === 'object' && !Array.isArray(servers)
    ? Object.keys(servers)
    : [];
}

/** A tool selection that names its servers and keeps none of their settings. */
export function toolServerSelection(names: string[]): ToolServerStartupConfig {
  return { mcpServers: Object.fromEntries(names.map((name) => [name, {}])) };
}

/** The entries of `config` that `selection` names. */
export function pickToolServers(
  config: ToolServerStartupConfig,
  selection: unknown
): ToolServerStartupConfig {
  return {
    mcpServers: Object.fromEntries(
      toolServerNames(selection)
        .filter((name) => config.mcpServers[name] !== undefined)
        .map((name) => [name, config.mcpServers[name]])
    ),
  };
}

/**
 * Workers as the app keeps them between starts: each tool selection is
 * reduced to the names of its servers.
 */
export function withoutToolServerSettings<T>(workersByAccount: T): T {
  if (!workersByAccount || typeof workersByAccount !== 'object') {
    return workersByAccount;
  }
  const result: Record<string, unknown> = {};
  for (const [account, workers] of Object.entries(workersByAccount)) {
    result[account] = Array.isArray(workers)
      ? workers.map((worker) => {
          const info = worker?.workerInfo;
          if (!info || typeof info !== 'object') return worker;
          return {
            ...worker,
            workerInfo: {
              ...info,
              mcp_tools: toolServerSelection(toolServerNames(info.mcp_tools)),
            },
          };
        })
      : workers;
  }
  return result as T;
}
