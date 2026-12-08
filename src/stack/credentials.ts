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

const STACK_OAUTH_TOKEN_URL =
  'https://api.stack-auth.com/api/v1/auth/oauth/token';
const STACK_CODE_VERIFIER_STORAGE_KEY = 'stack-oauth-outer-';

export interface StackClientCredentials {
  projectId: string;
  publishableClientKey: string;
}

const readSetting = (value: unknown): string =>
  typeof value === 'string' ? value : '';

/**
 * The Stack Auth project this build signs in with, read from
 * `VITE_STACK_PROJECT_ID` and `VITE_STACK_PUBLISHABLE_CLIENT_KEY`.
 *
 * Returns `null` unless both are set. There is no built-in project to fall
 * back to: a sign-in code can only be redeemed by the project that issued it,
 * and the app starts sign-in with these same settings.
 */
export function getStackClientCredentials(): StackClientCredentials | null {
  const projectId = readSetting(import.meta.env.VITE_STACK_PROJECT_ID);
  const publishableClientKey = readSetting(
    import.meta.env.VITE_STACK_PUBLISHABLE_CLIENT_KEY
  );
  if (!projectId || !publishableClientKey) return null;
  return { projectId, publishableClientKey };
}

/**
 * Redeem the sign-in code handed back to the app for a Stack access token,
 * against the project this build is configured for.
 *
 * Throws when the build has no sign-in project configured or the request
 * fails. Resolves `undefined` when Stack answers without an access token.
 */
export async function exchangeStackAuthCode(
  code: string
): Promise<string | undefined> {
  const credentials = getStackClientCredentials();
  if (!credentials) {
    throw new Error(
      'Sign-in project is not configured. Set VITE_STACK_PROJECT_ID and VITE_STACK_PUBLISHABLE_CLIENT_KEY.'
    );
  }

  const formData = new URLSearchParams();
  formData.append(
    'redirect_uri',
    import.meta.env.PROD
      ? `${import.meta.env.VITE_BASE_URL}/api/v1/redirect/callback`
      : `${import.meta.env.VITE_PROXY_URL}/api/v1/redirect/callback`
  );
  formData.append(
    'code_verifier',
    localStorage.getItem(STACK_CODE_VERIFIER_STORAGE_KEY) || ''
  );
  formData.append('code', code);
  formData.append('grant_type', 'authorization_code');
  formData.append('client_id', credentials.projectId);
  formData.append('client_secret', credentials.publishableClientKey);

  const res = await fetch(STACK_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    },
    body: formData,
  });
  const data = await res.json();
  return data.access_token;
}
