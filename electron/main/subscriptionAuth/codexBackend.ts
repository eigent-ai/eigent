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

// Reads the model list and plan usage of a signed-in ChatGPT account from the
// Codex backend, the same service runs call. These endpoints are not a public
// API: parse defensively and let callers fall back when they change.

import { codexOAuthOriginator } from './codexOAuth';
import { codexAccountMetadataFromAccessToken } from './oauthToken';
import type { CodexModelInfo, CodexUsage, CodexUsageWindow } from './types';

const CODEX_MODEL_API_URL_ENV = 'CODEX_MODEL_API_URL';
const CODEX_USAGE_URL_ENV = 'CODEX_USAGE_URL';
const CODEX_CLIENT_VERSION_ENV = 'CODEX_CLIENT_VERSION';

export const DEFAULT_CODEX_API_URL = 'https://chatgpt.com/backend-api/codex';
export const DEFAULT_CODEX_USAGE_URL =
  'https://chatgpt.com/backend-api/wham/usage';
// The models endpoint leaves out models that need a newer Codex client than
// the version a caller names. This is the Codex CLI release of December 2026;
// set CODEX_CLIENT_VERSION to name another.
export const DEFAULT_CODEX_CLIENT_VERSION = '0.178.0';
const REQUEST_TIMEOUT_MS = 10_000;

export class CodexBackendError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string
  ) {
    super(errorCode);
    this.name = 'CodexBackendError';
  }
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
}

export function codexModelsUrl(): string {
  const base = (
    process.env[CODEX_MODEL_API_URL_ENV]?.trim() || DEFAULT_CODEX_API_URL
  ).replace(/\/+$/, '');
  const version =
    process.env[CODEX_CLIENT_VERSION_ENV]?.trim() ||
    DEFAULT_CODEX_CLIENT_VERSION;
  return `${base}/models?client_version=${encodeURIComponent(version)}`;
}

export function codexUsageUrl(): string {
  return process.env[CODEX_USAGE_URL_ENV]?.trim() || DEFAULT_CODEX_USAGE_URL;
}

function codexBackendHeaders(accessToken: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    authorization: `Bearer ${accessToken}`,
    // Same client identity runs send (backend/app/model/subscription_runtime).
    'user-agent': 'codex_cli_rs/0.0.0 (Eigent)',
    originator: codexOAuthOriginator(),
  };
  const { external_account_id } =
    codexAccountMetadataFromAccessToken(accessToken);
  if (external_account_id) headers['chatgpt-account-id'] = external_account_id;
  return headers;
}

async function getJson(url: string, accessToken: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: codexBackendHeaders(accessToken),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new CodexBackendError(0, 'codex_backend_unreachable');
  }
  if (!response.ok) {
    throw new CodexBackendError(
      response.status,
      response.status === 401 || response.status === 403
        ? 'codex_backend_unauthorized'
        : `codex_backend_http_${response.status}`
    );
  }
  try {
    return await response.json();
  } catch {
    throw new CodexBackendError(response.status, 'codex_backend_invalid_json');
  }
}

/**
 * The models a picker should offer, in the server's order: entries the server
 * marks as hidden are left out, and entries without a slug are dropped.
 */
export function parseCodexModels(payload: unknown): CodexModelInfo[] {
  const record = readRecord(payload);
  const entries = Array.isArray(record.models)
    ? record.models
    : Array.isArray(record.data)
      ? record.data
      : [];
  const seen = new Set<string>();
  return entries
    .map((entry, index) => ({ entry: readRecord(entry), index }))
    .filter(({ entry }) => {
      const visibility = entry.visibility;
      return visibility === undefined || visibility === null
        ? true
        : visibility === 'list';
    })
    .map(({ entry, index }) => {
      const slug = text(entry.slug) ?? text(entry.id);
      const levels = Array.isArray(entry.supported_reasoning_levels)
        ? entry.supported_reasoning_levels
            .map((level) =>
              typeof level === 'string'
                ? text(level)
                : text(readRecord(level).effort)
            )
            .filter((level): level is string => Boolean(level))
        : [];
      return {
        index,
        priority: finiteNumber(entry.priority),
        model: slug
          ? {
              slug,
              display_name: text(entry.display_name) ?? slug,
              description: text(entry.description),
              default_reasoning_level: text(entry.default_reasoning_level),
              supported_reasoning_levels: levels,
            }
          : null,
      };
    })
    .filter((item) => {
      if (!item.model || seen.has(item.model.slug)) return false;
      seen.add(item.model.slug);
      return true;
    })
    .sort(
      (a, b) =>
        (a.priority ?? Number.MAX_SAFE_INTEGER) -
          (b.priority ?? Number.MAX_SAFE_INTEGER) || a.index - b.index
    )
    .map((item) => item.model as CodexModelInfo);
}

function usageWindow(value: unknown, now: number): CodexUsageWindow | null {
  const window = readRecord(value);
  const used = finiteNumber(window.used_percent ?? window.usedPercent);
  if (used === null) return null;
  const seconds = finiteNumber(
    window.limit_window_seconds ?? window.limitWindowSeconds
  );
  const minutes =
    seconds !== null
      ? Math.round(seconds / 60)
      : finiteNumber(window.window_minutes ?? window.windowDurationMins);
  const resetAt = finiteNumber(
    window.reset_at ?? window.resetAt ?? window.resets_at ?? window.resetsAt
  );
  const resetAfter = finiteNumber(
    window.reset_after_seconds ?? window.resetAfterSeconds
  );
  const resetMs =
    resetAt !== null
      ? resetAt > 1e12
        ? resetAt
        : resetAt * 1000
      : resetAfter !== null
        ? now + resetAfter * 1000
        : null;
  return {
    used_percent: Math.min(100, Math.max(0, used)),
    window_minutes: minutes !== null && minutes > 0 ? minutes : null,
    resets_at: resetMs !== null ? new Date(resetMs).toISOString() : null,
  };
}

/** Plan usage: the short (primary) and long (secondary) rate-limit windows. */
export function parseCodexUsage(
  payload: unknown,
  now = Date.now()
): CodexUsage {
  const record = readRecord(payload);
  const rateLimit = readRecord(record.rate_limit ?? record.rateLimit);
  return {
    plan_type: text(record.plan_type ?? record.planType),
    limit_reached:
      rateLimit.limit_reached === true || rateLimit.allowed === false,
    primary: usageWindow(rateLimit.primary_window ?? rateLimit.primary, now),
    secondary: usageWindow(
      rateLimit.secondary_window ?? rateLimit.secondary,
      now
    ),
    fetched_at: new Date(now).toISOString(),
  };
}

export async function fetchCodexModels(
  accessToken: string
): Promise<CodexModelInfo[]> {
  return parseCodexModels(await getJson(codexModelsUrl(), accessToken));
}

export async function fetchCodexUsage(
  accessToken: string
): Promise<CodexUsage> {
  return parseCodexUsage(await getJson(codexUsageUrl(), accessToken));
}
