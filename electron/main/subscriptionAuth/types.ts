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

// Shared types for the Codex subscription auth feature (desktop-local).
// See docs/models/codex-subscription-auth-review.md — token is stored
// locally and never leaves the user's machine.

export type CodexAccountStatus =
  | 'connected'
  | 'connected_non_refreshable'
  | 'expired'
  | 'revoked'
  | 'plan_unavailable'
  | 'quota_exceeded'
  | 'error';

// Full credential, including secret token material. Lives only inside the
// Electron main process; the secret fields are encrypted at rest.
export interface CodexCredential {
  // Local id of the saved login this credential belongs to. Set on load; a
  // save works it out from the ChatGPT ids when it is missing.
  account_id?: string | null;
  access_token: string;
  refresh_token?: string | null;
  token_type?: string | null;
  // ISO-8601 access-token expiry, if known.
  expires_at?: string | null;
  account_label?: string | null;
  // ChatGPT workspace id from the access token (`chatgpt_account_id`). Several
  // people can share one workspace, so it does not name a login on its own.
  external_account_id?: string | null;
  // ChatGPT user id from the access token, when it carries one.
  external_user_id?: string | null;
  // ChatGPT plan from the access token (`chatgpt_plan_type`), e.g. plus or pro.
  plan_type?: string | null;
  scopes?: string[] | null;
  status: CodexAccountStatus;
  last_error_code?: string | null;
  last_error_message?: string | null;
  updated_at?: string | null;
}

// One saved Codex login, as the renderer sees it. Never contains token
// material. `id` is local to this device and names the login in IPC calls.
export interface CodexAccountView {
  id: string;
  active: boolean;
  connected: boolean;
  status: CodexAccountStatus;
  account_label: string | null;
  plan_type: string | null;
  expires_at: string | null;
  last_error_code: string | null;
}

// Non-sensitive subset safe to hand to the renderer / show in the UI.
// Never contains token material. The top-level fields describe the account
// that runs use (the active one); `accounts` lists every saved login.
export interface CodexAccountStatusView {
  connected: boolean;
  status: CodexAccountStatus | 'not_connected';
  account_label?: string | null;
  expires_at?: string | null;
  last_error_code?: string | null;
  active_account_id?: string | null;
  accounts?: CodexAccountView[];
}

// A model the signed-in ChatGPT account can use with Codex.
export interface CodexModelInfo {
  slug: string;
  display_name: string;
  description: string | null;
  default_reasoning_level: string | null;
  supported_reasoning_levels: string[];
}

// One rate-limit window of a ChatGPT plan, e.g. the 5-hour or weekly limit.
export interface CodexUsageWindow {
  used_percent: number;
  window_minutes: number | null;
  // ISO-8601 time the window resets, when the server says.
  resets_at: string | null;
}

export interface CodexUsage {
  plan_type: string | null;
  limit_reached: boolean;
  primary: CodexUsageWindow | null;
  secondary: CodexUsageWindow | null;
  fetched_at: string;
}

export type CodexModelsIpcResult =
  | { success: true; account_id: string; models: CodexModelInfo[] }
  | { success: false; error_code: string };

export type CodexUsageIpcResult =
  | { success: true; account_id: string; usage: CodexUsage }
  | { success: false; error_code: string };

export interface CodexSubscriptionIpcResult {
  success: boolean;
  error_code?: string;
  error?: string;
}

export interface CodexResolverRuntime {
  url: string;
  secret: string;
  close: () => Promise<void>;
}
