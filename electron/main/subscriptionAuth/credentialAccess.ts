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

// Hands out a usable Codex access token for a saved login, refreshing it when
// it is about to expire. The resolver (for runs) and the model and usage
// lookups (for Settings) both go through here, so a refresh token is used by
// one request at a time. Disconnecting a login goes through here too, so a
// refresh that is still running cannot bring the login back.

import {
  codexOAuthClientId,
  codexOAuthRevokeUrl,
  codexOAuthTokenUrl,
} from './codexOAuth';
import {
  clearCodexCredential,
  codexAccountIds,
  loadCodexCredential,
  saveCodexCredential,
} from './credentialStore';
import { expiresAtFromTokenPayload } from './oauthToken';
import type { CodexCredential } from './types';

const EXPIRES_SOON_MS = 60_000;
const REVOKE_TIMEOUT_MS = 10_000;

export type UsableCodexCredential =
  | { ok: true; credential: CodexCredential }
  | {
      ok: false;
      error_code: 'not_connected' | 'token_expired' | 'token_refresh_failed';
      expires_at: string | null;
    };

const refreshesInFlight = new Map<string, Promise<CodexCredential | null>>();

export function isCodexTokenExpired(expiresAt?: string | null): boolean {
  if (!expiresAt) return false;
  const timestamp = Date.parse(expiresAt);
  if (!Number.isFinite(timestamp)) return true;
  return timestamp <= Date.now() + EXPIRES_SOON_MS;
}

async function requestRefresh(
  email: string,
  credential: CodexCredential
): Promise<CodexCredential | null> {
  if (!credential.refresh_token) return null;
  const tokenUrl = codexOAuthTokenUrl();
  const clientId = codexOAuthClientId();

  const body = new URLSearchParams();
  body.set('grant_type', 'refresh_token');
  body.set('client_id', clientId);
  body.set('refresh_token', credential.refresh_token);

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  if (!response.ok) return null;

  const payload = (await response.json()) as Record<string, unknown>;
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    return null;
  }

  const refreshed: CodexCredential = {
    ...credential,
    access_token: payload.access_token,
    refresh_token:
      typeof payload.refresh_token === 'string'
        ? payload.refresh_token
        : credential.refresh_token,
    token_type:
      typeof payload.token_type === 'string'
        ? payload.token_type
        : credential.token_type || 'Bearer',
    expires_at: expiresAtFromTokenPayload(payload),
    status: 'connected',
    updated_at: new Date().toISOString(),
  };
  // The login was disconnected while this request ran: saving would bring it
  // back, so give up the new token as well.
  if (
    credential.account_id &&
    !codexAccountIds(email).includes(credential.account_id)
  ) {
    void revokeCodexCredential(refreshed);
    return null;
  }
  saveCodexCredential(email, refreshed);
  return refreshed;
}

/**
 * Ask OpenAI to end a login, as `codex logout` does. Best effort: the login is
 * already gone from this device, so a failure only leaves its token to expire.
 */
export async function revokeCodexCredential(
  credential: CodexCredential
): Promise<boolean> {
  const refreshToken = credential.refresh_token;
  const token = refreshToken || credential.access_token;
  if (!token) return false;
  try {
    const response = await fetch(codexOAuthRevokeUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        token_type_hint: refreshToken ? 'refresh_token' : 'access_token',
        ...(refreshToken ? { client_id: codexOAuthClientId() } : {}),
      }),
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Disconnect one saved login, or every login without an `accountId`: remove it
 * from this device, then revoke its token in the background.
 */
export function disconnectCodexAccount(
  email: string,
  accountId?: string | null
): { revoked: Promise<boolean[]> } {
  const removed: CodexCredential[] = [];
  for (const id of accountId ? [accountId] : codexAccountIds(email)) {
    try {
      const credential = loadCodexCredential(email, id);
      if (credential) removed.push(credential);
    } catch {
      // A token that can't be read can't be revoked, but still goes.
    }
  }
  clearCodexCredential(email, accountId);
  return { revoked: Promise.all(removed.map(revokeCodexCredential)) };
}

/** Refresh a saved login's token. Concurrent callers share one request. */
export function refreshCodexCredential(
  email: string,
  credential: CodexCredential
): Promise<CodexCredential | null> {
  const key = `${email}\n${credential.account_id ?? ''}`;
  const running = refreshesInFlight.get(key);
  if (running) return running;
  const request = requestRefresh(email, credential).finally(() => {
    refreshesInFlight.delete(key);
  });
  refreshesInFlight.set(key, request);
  return request;
}

/**
 * A login's credential with a token that is not about to expire, refreshing
 * it first when needed (or when `forceRefresh` is set). Without an
 * `accountId` it uses the active login.
 */
export async function getUsableCodexCredential(
  email: string,
  options: { accountId?: string | null; forceRefresh?: boolean } = {}
): Promise<UsableCodexCredential> {
  let credential: CodexCredential | null = loadCodexCredential(
    email,
    options.accountId
  );
  if (!credential?.access_token) {
    return { ok: false, error_code: 'not_connected', expires_at: null };
  }
  const expiresAt = credential.expires_at ?? null;
  if (options.forceRefresh || isCodexTokenExpired(credential.expires_at)) {
    credential = await refreshCodexCredential(email, credential);
  }
  if (!credential || isCodexTokenExpired(credential.expires_at)) {
    return {
      ok: false,
      error_code: options.forceRefresh
        ? 'token_refresh_failed'
        : 'token_expired',
      expires_at: credential?.expires_at ?? expiresAt,
    };
  }
  return { ok: true, credential };
}
