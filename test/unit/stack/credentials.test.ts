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

import {
  exchangeStackAuthCode,
  getStackClientCredentials,
} from '@/stack/credentials';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TOKEN_URL = 'https://api.stack-auth.com/api/v1/auth/oauth/token';

const stubSignInProject = (projectId: string, publishableClientKey: string) => {
  vi.stubEnv('VITE_STACK_PROJECT_ID', projectId);
  vi.stubEnv('VITE_STACK_PUBLISHABLE_CLIENT_KEY', publishableClientKey);
};

const mockTokenResponse = (body: unknown) => {
  const fetchMock = vi.fn().mockResolvedValue({ json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('getStackClientCredentials', () => {
  it('returns the project and key the build was configured with', () => {
    stubSignInProject('project-one', 'publishable-one');

    expect(getStackClientCredentials()).toEqual({
      projectId: 'project-one',
      publishableClientKey: 'publishable-one',
    });
  });

  it('follows the build settings rather than a fixed project', () => {
    stubSignInProject('project-two', 'publishable-two');

    expect(getStackClientCredentials()).toEqual({
      projectId: 'project-two',
      publishableClientKey: 'publishable-two',
    });
  });

  it.each([
    ['neither setting', '', ''],
    ['only the project id', 'project-one', ''],
    ['only the publishable key', '', 'publishable-one'],
  ])('returns null with %s', (_label, projectId, publishableClientKey) => {
    stubSignInProject(projectId, publishableClientKey);

    expect(getStackClientCredentials()).toBeNull();
  });
});

describe('exchangeStackAuthCode', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_PROXY_URL', 'https://app.example.com');
  });

  it('redeems the code against the configured project', async () => {
    stubSignInProject('project-one', 'publishable-one');
    localStorage.setItem('stack-oauth-outer-', 'verifier-123');
    const fetchMock = mockTokenResponse({ access_token: 'access-123' });

    await expect(exchangeStackAuthCode('code-123')).resolves.toBe('access-123');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(TOKEN_URL);
    expect(init.method).toBe('POST');
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      redirect_uri: 'https://app.example.com/api/v1/redirect/callback',
      code_verifier: 'verifier-123',
      code: 'code-123',
      grant_type: 'authorization_code',
      client_id: 'project-one',
      client_secret: 'publishable-one',
    });
  });

  it('sends an empty verifier when none was stored', async () => {
    stubSignInProject('project-one', 'publishable-one');
    const fetchMock = mockTokenResponse({ access_token: 'access-123' });

    await exchangeStackAuthCode('code-123');

    const body = fetchMock.mock.calls[0][1].body as URLSearchParams;
    expect(body.get('code_verifier')).toBe('');
  });

  it('resolves undefined when the answer carries no access token', async () => {
    stubSignInProject('project-one', 'publishable-one');
    mockTokenResponse({ code: 'INVALID_AUTHORIZATION_CODE' });

    await expect(exchangeStackAuthCode('code-123')).resolves.toBeUndefined();
  });

  it.each([
    ['neither setting', '', ''],
    ['only the project id', 'project-one', ''],
    ['only the publishable key', '', 'publishable-one'],
  ])(
    'sends nothing and rejects with %s',
    async (_label, projectId, publishableClientKey) => {
      stubSignInProject(projectId, publishableClientKey);
      const fetchMock = mockTokenResponse({ access_token: 'access-123' });

      await expect(exchangeStackAuthCode('code-123')).rejects.toThrow(
        /VITE_STACK_PROJECT_ID and VITE_STACK_PUBLISHABLE_CLIENT_KEY/
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('rejects when the request fails', async () => {
    stubSignInProject('project-one', 'publishable-one');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    await expect(exchangeStackAuthCode('code-123')).rejects.toThrow('offline');
  });
});
