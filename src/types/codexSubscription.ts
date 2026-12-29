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

// Renderer view of the Codex subscription sign-in. Mirrors the shapes the
// Electron main process returns (electron/main/subscriptionAuth/types.ts).
// None of these carry token material.

export type CodexAccountStatus =
  | 'connected'
  | 'connected_non_refreshable'
  | 'expired'
  | 'revoked'
  | 'plan_unavailable'
  | 'quota_exceeded'
  | 'error';

export interface CodexAccount {
  /** Local id of the saved login; names it in IPC calls. */
  id: string;
  /** The login that runs use. */
  active: boolean;
  connected: boolean;
  status: CodexAccountStatus;
  account_label: string | null;
  plan_type: string | null;
  expires_at: string | null;
  last_error_code: string | null;
}

export interface CodexSubscriptionStatus {
  connected: boolean;
  status: CodexAccountStatus | 'not_connected';
  account_label?: string | null;
  expires_at?: string | null;
  last_error_code?: string | null;
  active_account_id?: string | null;
  accounts?: CodexAccount[];
}

export interface CodexModel {
  slug: string;
  display_name: string;
  description: string | null;
  default_reasoning_level: string | null;
  supported_reasoning_levels: string[];
}

export interface CodexUsageWindow {
  used_percent: number;
  window_minutes: number | null;
  resets_at: string | null;
}

export interface CodexUsage {
  plan_type: string | null;
  limit_reached: boolean;
  primary: CodexUsageWindow | null;
  secondary: CodexUsageWindow | null;
  fetched_at: string;
}

export interface CodexIpcResult {
  success: boolean;
  error_code?: string;
  error?: string;
}

export type CodexModelsResult =
  | { success: true; account_id: string; models: CodexModel[] }
  | { success: false; error_code: string };

export type CodexUsageResult =
  | { success: true; account_id: string; usage: CodexUsage }
  | { success: false; error_code: string };
