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

export function expiresAtFromTokenPayload(payload: Record<string, unknown>) {
  if (typeof payload.expires_at === 'string') {
    return payload.expires_at;
  }
  const expiresIn = Number(payload.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0) {
    return new Date(Date.now() + expiresIn * 1000).toISOString();
  }
  const accessToken = payload.access_token;
  if (typeof accessToken === 'string') {
    return expiresAtFromAccessToken(accessToken);
  }
  return null;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
  } catch {
    return null;
  }
}

export function expiresAtFromAccessToken(token: string): string | null {
  const payload = decodeJwtPayload(token);
  const exp = Number(payload?.exp);
  if (!Number.isFinite(exp) || exp <= 0) {
    return null;
  }
  return new Date(exp * 1000).toISOString();
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function codexAccountMetadataFromAccessToken(token: string): {
  account_label: string | null;
  external_account_id: string | null;
  external_user_id: string | null;
  plan_type: string | null;
} {
  const payload = decodeJwtPayload(token);
  const auth = readRecord(payload?.['https://api.openai.com/auth']);
  const profile = readRecord(payload?.['https://api.openai.com/profile']);
  const text = (value: unknown) =>
    typeof value === 'string' && value ? value : null;
  return {
    account_label: text(profile.email),
    external_account_id: text(auth.chatgpt_account_id),
    external_user_id: text(auth.chatgpt_user_id) ?? text(auth.user_id),
    plan_type: text(auth.chatgpt_plan_type),
  };
}

/**
 * Account details from the token response. The access token is read first;
 * the ID token, when the response has one, fills what it leaves out.
 */
export function codexAccountMetadataFromTokenPayload(
  payload: Record<string, unknown>
): ReturnType<typeof codexAccountMetadataFromAccessToken> {
  const fromAccess =
    typeof payload.access_token === 'string'
      ? codexAccountMetadataFromAccessToken(payload.access_token)
      : null;
  if (typeof payload.id_token !== 'string') {
    return (
      fromAccess ?? {
        account_label: null,
        external_account_id: null,
        external_user_id: null,
        plan_type: null,
      }
    );
  }
  const idClaims = decodeJwtPayload(payload.id_token);
  const fromId = codexAccountMetadataFromAccessToken(payload.id_token);
  const idEmail =
    typeof idClaims?.email === 'string' && idClaims.email
      ? idClaims.email
      : null;
  return {
    account_label: fromAccess?.account_label ?? fromId.account_label ?? idEmail,
    external_account_id:
      fromAccess?.external_account_id ?? fromId.external_account_id,
    external_user_id: fromAccess?.external_user_id ?? fromId.external_user_id,
    plan_type: fromAccess?.plan_type ?? fromId.plan_type,
  };
}
