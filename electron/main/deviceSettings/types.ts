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

export type * from '../../../src/shared/deviceSettings';
export {
  PLAIN_CONNECTOR_SETTINGS,
  SAVED_VALUE_MARKER,
  TOOL_SERVER_DISABLED,
  TOOL_SERVER_ENABLED,
  TOOL_SERVER_LOCAL,
  TOOL_SERVER_REMOTE,
} from '../../../src/shared/deviceSettings';

/** Every connector value of an account, handed only to the local backend. */
export interface ResolvedConnectorValues {
  values: Record<string, string>;
  /** Names that tools of the local backend read from their environment. */
  runtime_names: string[];
}

/** The saved start-up values of one tool server, for the local backend. */
export interface ResolvedToolServer {
  env: Record<string, string>;
  /** Address as shown in the app window. */
  server_url: string;
  /** Address as saved, including any sign-in part or query. */
  url: string;
}

/** One sub-agent provider with its key, for the local backend. */
export interface ResolvedSubAgentProvider {
  provider_name: string;
  enabled: boolean;
  api_key: string;
  endpoint_url: string;
  agent_name: string;
  config: Record<string, string | number>;
}

/** A tool server as older versions kept it in a plain file. */
export interface LegacyToolServer {
  command?: string;
  args?: string[];
  description?: string;
  env?: Record<string, string>;
  url?: string;
}
