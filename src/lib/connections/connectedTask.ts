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
 * What a Task's start request may carry to a Brain on another computer.
 *
 * The app fills the request for the Brain inside it: which model settings and
 * connector settings saved here to use, which local browser, which files. A
 * Brain somewhere else cannot read those, and some of them carry the signed-in
 * account. They are left out, and that Brain uses what is set up there.
 */

import { resolveSpaceHome } from '@/lib/spaceHome';
import type { Space } from '@/store/spaceStore';
import type { TFunction } from 'i18next';
import { getBrainConnection } from './registry';

const NO_TOOL_SERVERS = { mcpServers: {} };

/** Fields that only mean something to the Brain inside this app. */
const THIS_COMPUTER_ONLY = [
  // A file of this computer, and its browser.
  'env_path',
  'browser_port',
  'cdp_browsers',
  'browser_unavailable_on_resume',
  // Names of settings saved on this computer; the values stay here.
  'device_account',
  'search_config',
  'remote_sub_agent_config',
] as const;

type StartRequest = Record<string, unknown>;

/** True when the model's key is saved here, where only this app can read it. */
function usesModelSavedHere(model: StartRequest): boolean {
  return Boolean(model.model_credential || model.auth_source);
}

/**
 * One worker, for a Brain on another computer: without the tool servers and the
 * model that are set up here.
 */
export function workerForAnotherComputer<T extends StartRequest>(
  worker: T,
  toolServers: unknown = NO_TOOL_SERVERS
): T {
  const model = worker.custom_model_config as StartRequest | undefined;
  const next: StartRequest = {
    ...worker,
    mcp_tools: toolServers,
    custom_model_config:
      model && !usesModelSavedHere(model) ? model : undefined,
  };
  delete next.device_account;
  return next as T;
}

/**
 * The request for the Brain at `connectionId`. `accountToolServers` are the
 * connectors of the signed-in account; they carry its token, so they go only
 * to a connection that is set to receive the account.
 */
export function startRequestForConnection<T extends StartRequest>(
  request: T,
  connectionId: string,
  accountToolServers: unknown
): T {
  const next: StartRequest = { ...request };
  for (const field of THIS_COMPUTER_ONLY) delete next[field];

  const toolServers =
    (getBrainConnection(connectionId)?.sendAccount && accountToolServers) ||
    NO_TOOL_SERVERS;
  next.installed_mcp = toolServers;
  if (Array.isArray(request.new_agents)) {
    next.new_agents = request.new_agents.map((worker: StartRequest) =>
      workerForAnotherComputer(worker, toolServers)
    );
  }

  if (usesModelSavedHere(request) || !request.model_platform) {
    Object.assign(next, {
      use_brain_model: true,
      model_platform: '',
      model_type: '',
      api_key: '',
      api_url: undefined,
      model_config_dict: undefined,
      extra_params: undefined,
      model_credential: undefined,
      auth_source: undefined,
      thinking_effort: undefined,
      workspace_model_selection: undefined,
      session_model_selection: undefined,
    });
  }
  return next as T;
}

/**
 * Why files can't be attached in this Space, or null when they can. An
 * attached file is named by its path here, which means nothing, or another
 * file, on the computer that runs the Task.
 */
export function attachmentsRefusedMessage(
  space: Space | null | undefined,
  attachments: readonly unknown[] | null | undefined,
  t: TFunction
): string | null {
  if (!attachments?.length) return null;
  const home = resolveSpaceHome(space);
  return home.place === 'connected'
    ? t('chat.attachments-stay-here', { device: home.name })
    : null;
}
