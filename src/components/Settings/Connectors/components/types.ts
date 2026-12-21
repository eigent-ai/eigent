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

import type { ToolServerView } from '@/shared/deviceSettings';

/** One of the user's own tool servers, as saved on this device. */
export type MCPUserItem = ToolServerView;

export interface MCPConfigForm {
  mcp_name: string;
  mcp_desc: string;
  command: string;
  argsArr: string[];
  env: Record<string, string>;
  server_url: string;
}

export type ConnectorInstallHint =
  | { source: 'open'; key: string }
  | { source: 'builtin'; key: string }
  | { source: 'custom'; key: string };
