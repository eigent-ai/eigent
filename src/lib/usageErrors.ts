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

import i18n from 'i18next';
import {
  ERROR_DEPTH_LIMIT,
  ERROR_NODE_LIMIT,
  ERROR_TEXT_LIMIT,
  ownErrorField,
  parseErrorLiteral,
} from './errorEnvelope';

export type UsageReason =
  | 'credits'
  | 'trial-daily'
  | 'trial-total'
  | 'free-credits'
  | 'model-access'
  | 'service';
export type ErrorReason =
  | UsageReason
  | 'provider-credits'
  | 'api-key'
  | 'connection'
  | 'timeout'
  | 'rate-limit'
  | 'context'
  | 'request'
  | 'model-restricted'
  | 'model-unavailable'
  | 'thinking-effort'
  | 'space-folder-home'
  | 'space-folder-app-data'
  | 'space-folder-missing'
  | 'task';
export interface ErrorContext {
  /** Routing selected for this request, never inferred from provider wording. */
  modelType?: string;
  modelId?: string;
}

const copyKeys: Record<ErrorReason, string> = {
  credits: 'chat.notice-credits',
  'trial-daily': 'chat.notice-trial-daily',
  'trial-total': 'chat.notice-trial-total',
  'free-credits': 'chat.notice-free-credits',
  'model-access': 'chat.notice-model-access',
  service: 'chat.notice-service',
  'provider-credits': 'chat.notice-provider-credits',
  'api-key': 'chat.notice-api-key',
  connection: 'chat.notice-connection',
  timeout: 'chat.notice-timeout',
  'rate-limit': 'chat.notice-rate-limit',
  context: 'chat.notice-context',
  request: 'chat.notice-request',
  'model-restricted': 'chat.notice-model-restricted',
  'model-unavailable': 'chat.notice-model-unavailable',
  'thinking-effort': 'chat.notice-thinking-effort',
  'space-folder-home': 'chat.notice-space-folder-home',
  'space-folder-app-data': 'chat.notice-space-folder-app-data',
  'space-folder-missing': 'chat.notice-space-folder-missing',
  task: 'chat.notice-task',
};

export const errorCopy = (reason: ErrorReason) => i18n.t(copyKeys[reason]);
/** The Space's folder can't hold Tasks; a new folder Space is the way out. */
export const isSpaceFolderReason = (reason: ErrorReason) =>
  reason === 'space-folder-home' ||
  reason === 'space-folder-app-data' ||
  reason === 'space-folder-missing';
export const isUsageReason = (reason: ErrorReason): reason is UsageReason =>
  [
    'credits',
    'trial-daily',
    'trial-total',
    'free-credits',
    'model-access',
    'service',
  ].includes(reason);
/** Status-level classifications that a more specific signal may refine. */
export const isRefinableReason = (reason: ErrorReason) =>
  ['task', 'request', 'model-unavailable', 'rate-limit'].includes(reason);

function record(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const key of [
    'usageReason',
    'response',
    'data',
    'detail',
    'error',
    'message',
    'text',
    'code',
    'reason',
    'type',
    'status',
    'cause',
  ]) {
    result[key] = ownErrorField(value, key);
  }
  return result;
}

/** Read structured envelopes first. Legacy Python repr is only matched, never evaluated. */
export function classifyError(
  value: unknown,
  context: ErrorContext = {}
): ErrorReason {
  const outer = record(value);
  if (
    typeof outer.usageReason === 'string' &&
    Object.prototype.hasOwnProperty.call(copyKeys, outer.usageReason)
  )
    return outer.usageReason as ErrorReason;
  const response = record(outer.response);
  const body = record(response.data ?? value);
  const detail = record(body.detail);
  const error = record(body.error ?? detail.error);
  const parts = [
    outer.message,
    body.message,
    body.text,
    body.detail,
    error.message,
    detail.message,
  ];
  if (typeof value === 'string') parts.push(value);
  const text = parts
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase();
  const localized = (Object.keys(copyKeys) as ErrorReason[]).find((reason) =>
    parts.some((part) => typeof part === 'string' && part === errorCopy(reason))
  );
  if (localized) return localized;
  const scalar = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const code = scalar(body.code ?? detail.code ?? error.code);
  const reason = scalar(
    body.reason ?? detail.reason ?? error.type ?? body.type ?? ''
  );
  const cloud = context.modelType === 'cloud';
  const ownProvider = context.modelType === 'custom';
  const status = Number(
    scalar(outer.status ?? response.status ?? body.status ?? code)
  );

  // Gateway entitlement and spend-limit signals are distinct from upstream quota.
  if (reason === 'managed_service_unavailable') return 'service';
  // This restriction still permits Eigent; it must not lock all cloud models.
  if (
    [body.code, detail.code, error.code, reason].includes(
      'eigent_low_balance_model_restricted'
    ) ||
    /\beigent_low_balance_model_restricted\b/.test(text)
  )
    return 'model-restricted';
  if (code === '20' || code === '22') return 'credits';
  if (
    reason === 'budget_exceeded' ||
    /\bbudget_exceeded\b|budget has been exceeded/.test(text)
  )
    return ownProvider ? 'provider-credits' : 'credits';
  if (
    /this model requires (an )?eigent plus or pro/.test(text) ||
    reason === 'model_plan_required'
  )
    return 'model-access';
  if (reason === 'trial_daily_exhausted') return 'trial-daily';
  if (reason === 'trial_total_exhausted') return 'trial-total';
  if (code === 'unsupported_thinking_effort') return 'thinking-effort';
  if (code === 'space_folder_is_home') return 'space-folder-home';
  if (code === 'space_folder_holds_app_data') return 'space-folder-app-data';
  if (code === 'space_folder_missing') return 'space-folder-missing';

  const providerQuota =
    /insufficient_quota|insufficient[_ ]balance|余额不足|额度已用尽|quota.*exceed|credit.*(exhaust|insufficient)|run out of credit/.test(
      text + ' ' + reason
    );
  if (providerQuota)
    return cloud
      ? 'service'
      : ownProvider
        ? 'provider-credits'
        : 'model-unavailable';
  if (
    /invalid[_ ]api[_ ]key|incorrect api key|authenticationerror/.test(text) ||
    status === 401
  )
    return ownProvider ? 'api-key' : 'model-unavailable';
  if (/context[_ ]length|context.*(too long|exceed)|maximum context/.test(text))
    return 'context';
  if (/timeout|timed out/.test(text) || status === 408 || status === 504)
    return 'timeout';
  if (/rate[_ ]limit|too many requests/.test(text) || status === 429)
    return 'rate-limit';
  if (
    /failed to fetch|networkerror|connection (error|refused)|could not connect/.test(
      text
    )
  )
    return 'connection';
  if (status === 400 || /error code: 400\b/.test(text)) return 'request';
  if (status === 403 || /error code: 403\b/.test(text))
    return 'model-unavailable';
  // A provider's own 5xx reply. A bare status may come from the local backend.
  if (/error code: 5\d\d\b/.test(text)) return 'model-unavailable';
  // The backend's code for a provider failure it can retry, such as a gateway
  // page that carries no status in its text.
  if (reason === 'model_transport_error') return 'model-unavailable';
  return 'task';
}

/** Only a known legacy system-error envelope, never ordinary assistant prose. */
export function isLegacyTaskError(content: string): boolean {
  return (
    /^❌\s*\*\*(?:Error|Fehler|Erreur|Ошибка|错误|錯誤|エラー|오류|خطأ)\*\*\s*[:：]/.test(
      content.trimStart()
    ) || /^Errore:\s*(?:Error code:|HTTP \d{3}|\{)/.test(content.trimStart())
  );
}

/** Untrusted diagnostics are never copy. Ordinary local notification text is allowed. */
export function isRawErrorMessage(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (value.length > 1000 ||
      /error code:|HTTP \d{3}|\{\s*["']|\[object Object\]|<\/?[a-z][^>]*>|\b(?:api[_ -]?key|authorization|secret|token)\s*[:=]/i.test(
        value
      ))
  );
}

/**
 * Presentation only: unwrap known transport fields without changing the incident
 * classifier (which also owns admission). Never evaluate Python repr or walk
 * arbitrary diagnostic fields. Bounds apply to both parsing and traversal.
 */
export function errorPresentationReason(
  value: unknown,
  context: ErrorContext = {}
): ErrorReason {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  const seen = new Set<unknown>();
  let fallback: ErrorReason = 'task';
  let messageReason: ErrorReason | null = null;
  let remaining = ERROR_NODE_LIMIT;
  const signal = (code: unknown): ErrorReason => {
    if (typeof code !== 'string' && typeof code !== 'number') return 'task';
    switch (String(code)) {
      case 'trial_daily_exhausted':
        return 'trial-daily';
      case 'trial_total_exhausted':
        return 'trial-total';
      case 'model_plan_required':
        return 'model-access';
      case 'managed_service_unavailable':
        return 'service';
      case 'space_folder_is_home':
        return 'space-folder-home';
      case 'space_folder_holds_app_data':
        return 'space-folder-app-data';
      case 'space_folder_missing':
        return 'space-folder-missing';
      case '20':
      case '22':
      case 'budget_exceeded':
      case 'eigent_low_balance_model_restricted':
      case 'insufficient_quota':
        return classifyError({ reason: String(code), code }, context);
      default:
        return 'task';
    }
  };
  while (pending.length && remaining-- > 0) {
    const { value: current, depth } = pending.shift()!;
    if (depth > ERROR_DEPTH_LIMIT || current == null || seen.has(current))
      continue;
    seen.add(current);
    let reason: ErrorReason = 'task';
    if (typeof current === 'string') {
      if (current.length > ERROR_TEXT_LIMIT) continue;
      // Only strip complete, recognized transport/display prefixes. The rest
      // must parse as one literal; never search its unknown fields for codes.
      const text = current
        .trim()
        .replace(
          /^❌\s*\*\*(?:Error|Fehler|Erreur|Ошибка|错误|錯誤|エラー|오류|خطأ)\*\*\s*[:：]\s*/,
          ''
        )
        .replace(/^Errore:\s*(?=Error code:|HTTP \d{3}|\{)/, '')
        .replace(
          /^Run (?:admission did not return an event stream: |stream returned )/,
          ''
        );
      const prefix =
        /^(?:Error code:\s*(\d{3})\s*-\s*|(?:HTTP\s+)?(\d{3}):\s*)/.exec(text);
      const literal = prefix ? text.slice(prefix[0].length) : text;
      if (/^[{["']/.test(literal)) {
        try {
          const parsed = parseErrorLiteral(literal, depth);
          pending.push({ value: parsed, depth: depth + 1 });
          if (prefix) {
            const statusReason = classifyError(
              { status: Number(prefix[1] ?? prefix[2]), message: prefix[0] },
              context
            );
            if (statusReason !== 'task') fallback = statusReason;
          }
        } catch {
          // Malformed, oversized, or overly nested diagnostics stay generic.
        }
        continue;
      }
      // Braces in unrecognized prefixes / malformed literals are diagnostics,
      // not natural-language evidence of a billing cause.
      if (/[{}\[\]]/.test(literal)) continue;
      reason = classifyError(literal, context);
      if (prefix && reason === 'task')
        reason = classifyError(
          { status: Number(prefix[1] ?? prefix[2]), message: prefix[0] },
          context
        );
    } else if (typeof current === 'object') {
      const item = record(current);
      for (const code of [item.reason, item.type, item.code]) {
        const matched = signal(code);
        if (matched !== 'task') return matched;
      }
      // Read status independently: nested objects and large messages must not
      // be coerced into strings by the legacy classifier.
      const statusReason = classifyError(
        { status: item.status, code: item.code },
        context
      );
      if (statusReason !== 'task') fallback = statusReason;
      for (const field of [
        'response',
        'data',
        'detail',
        'error',
        'message',
        'text',
        'cause',
      ]) {
        if (item[field] != null && pending.length < ERROR_NODE_LIMIT)
          pending.push({ value: item[field], depth: depth + 1 });
      }
    }
    if (!isRefinableReason(reason)) messageReason ??= reason;
    if (reason !== 'task') fallback = reason;
  }
  return messageReason ?? fallback;
}
