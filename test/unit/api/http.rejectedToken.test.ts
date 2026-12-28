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

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sessionCleared: vi.fn(),
  setActiveProject: vi.fn(),
}));

vi.mock('@/host/createHost', () => ({
  createHost: () => ({ electronAPI: null, ipcRenderer: null }),
}));
vi.mock('@/lib/notifyError', () => ({ reportError: () => 'task' }));
vi.mock('@/lib/projectCache', () => ({
  clearAllCachedProjects: () => Promise.resolve(),
}));
vi.mock('@/lib/events/appEvents', () => ({
  recordModelConfigured: () => undefined,
  recordModelTypeChanged: () => undefined,
  recordUserIdentityAvailable: () => undefined,
  recordUserSessionCleared: mocks.sessionCleared,
}));
// Signing in would load Spaces from the server.
vi.mock('@/store/spaceStore', () => {
  const state = {
    resetForUser: () => undefined,
    ensureLegacySpace: () => undefined,
    hydrateFromServer: () => Promise.resolve(),
  };
  return { useSpaceStore: { getState: () => state } };
});
vi.mock('@/store/projectRuntimeStore', () => ({
  useProjectRuntimeStore: {
    getState: () => ({ setActiveProject: mocks.setActiveProject }),
  },
}));

import {
  fetchGet,
  fetchPost,
  proxyFetchDelete,
  proxyFetchGet,
  proxyFetchPost,
  uploadFile,
} from '@/api/http';
import { getAccountEnvironmentKey } from '@/lib/authEnvironment';
import { initSessionWindows } from '@/lib/sessionWindows';
import { useAuthStore } from '@/store/authStore';
import { setConnectionConfig } from '@/store/connectionStore';
import {
  sessionDraftKey,
  useSessionDraftStore,
} from '@/store/sessionDraftStore';

const auth = () => useAuthStore.getState();
const signIn = (token: string, user_id = 7) =>
  auth().setAuth({ token, email: `user${user_id}@x`, username: '', user_id });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const answer = (response: () => Response | Promise<Response>) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());
const refused = (code: number) => () =>
  json({ code, text: 'Could not validate credentials' });

function expectSignedIn(token = 'token-1') {
  expect(auth().token).toBe(token);
  expect(auth().signInRejected).toBe(false);
  expect(mocks.sessionCleared).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.location.hash = '';
  setConnectionConfig({ brainEndpoint: 'http://brain.example' });
  signIn('token-1');
  mocks.sessionCleared.mockClear();
  mocks.setActiveProject.mockClear();
});

describe('the server refuses the saved token', () => {
  it.each([
    ['GET', 13, () => proxyFetchGet('/api/v1/spaces')],
    ['GET (expired)', 12, () => proxyFetchGet('/api/v1/spaces')],
    ['POST', 13, () => proxyFetchPost('/api/v1/spaces', { name: 'a' })],
    ['DELETE', 13, () => proxyFetchDelete('/api/v1/spaces/1')],
    ['upload', 13, () => uploadFile('/api/v1/files', new FormData())],
  ])('signs out after a refused %s', async (_name, code, request) => {
    answer(refused(code));
    await expect(request()).rejects.toThrow('Could not validate credentials');

    expect(auth().token).toBeNull();
    expect(auth().user_id).toBeNull();
    expect(auth().signInRejected).toBe(true);
    // A reload starts signed out and does not repeat the notice.
    const saved = JSON.parse(localStorage.getItem('auth-storage')!).state;
    expect(saved.token).toBeNull();
    expect(saved).not.toHaveProperty('signInRejected');
  });

  it('signs out once when several calls fail together', async () => {
    answer(refused(13));
    const results = await Promise.allSettled([
      proxyFetchGet('/api/v1/spaces'),
      proxyFetchGet('/api/v1/user/privacy'),
      proxyFetchPost('/api/v1/spaces', {}),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(mocks.sessionCleared).toHaveBeenCalledTimes(1);
  });

  it('ignores a late answer about a token that was already replaced', async () => {
    let release: ((response: Response) => void) | undefined;
    answer(() => new Promise<Response>((resolve) => (release = resolve)));
    const late = proxyFetchGet('/api/v1/spaces');
    await vi.waitFor(() => expect(release).toBeDefined());
    signIn('token-2');
    release!(refused(13)());

    await expect(late).rejects.toThrow();
    expectSignedIn('token-2');
  });

  it('clears the notice on the next sign-in', async () => {
    answer(refused(13));
    await expect(proxyFetchGet('/api/v1/spaces')).rejects.toThrow();
    signIn('token-2');
    expect(auth().signInRejected).toBe(false);
  });

  it('keeps unsent drafts and the open Session for the same account', async () => {
    const draftKey = () =>
      sessionDraftKey(getAccountEnvironmentKey(auth()), 'project-1');
    const draft = { text: 'unsent', reviewHandoffIds: ['r1'] };
    useSessionDraftStore.setState({ drafts: { [draftKey()]: draft } });
    answer(refused(13));
    await expect(proxyFetchGet('/api/v1/spaces')).rejects.toThrow();
    signIn('token-2');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(useSessionDraftStore.getState().drafts[draftKey()]).toEqual(draft);
    expect(mocks.setActiveProject).not.toHaveBeenCalled();
  });

  it('closes the open Session when another account signs in', async () => {
    answer(refused(13));
    await expect(proxyFetchGet('/api/v1/spaces')).rejects.toThrow();
    signIn('token-other', 8);

    await vi.waitFor(() =>
      expect(mocks.setActiveProject).toHaveBeenCalledWith(null)
    );
  });

  it('leaves the sign-in to the main window when a Session window is refused', async () => {
    window.location.hash = '#/session-window/space/project';
    const send = vi.fn();
    initSessionWindows({ ipcRenderer: { send } } as never);
    answer(refused(13));
    await Promise.allSettled([
      proxyFetchGet('/api/v1/spaces'),
      proxyFetchGet('/api/v1/user/privacy'),
    ]);

    expectSignedIn();
    expect(send.mock.calls).toEqual([
      ['session-window:post', { type: 'sign-in-rejected' }],
    ]);
  });
});

describe('answers that do not end the sign-in', () => {
  it.each([
    ['a call that carried no token (11)', () => json({ code: 11, text: '' })],
    // Also the answer while the server cannot reach its revoked-token list.
    ['a revoked token (14)', () => json({ code: 14, text: '' })],
    ['a refused permission (300)', () => json({ code: 300, text: '' })],
    ['HTTP 401', () => json({ detail: 'Authentication required' }, 401)],
    ['HTTP 403', () => json({ detail: 'Forbidden' }, 403)],
    ['HTTP 500', () => json({ code: 500, message: 'boom' }, 500)],
    [
      'a busy database',
      () => json({ code: 'database_temporarily_unavailable' }, 503),
    ],
    [
      'a gateway error page',
      () =>
        new Response('<html>bad gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    ],
    [
      'a server that is down',
      () => Promise.reject(new TypeError('Failed to fetch')),
    ],
  ])('stays signed in after %s', async (_name, response) => {
    const fetch = answer(response);
    await proxyFetchGet('/api/v1/spaces').catch(() => undefined);

    expect(fetch).toHaveBeenCalledTimes(1);
    expectSignedIn();
  });

  it.each([
    ['Brain (GET)', () => fetchGet('/runs')],
    ['Brain (POST)', () => fetchPost('/chat', {})],
    [
      'a sign-in call',
      () => proxyFetchPost('/api/v1/login-by_stack?token=stack', {}),
    ],
    [
      'a call to another server',
      () => proxyFetchGet('https://other.example/api'),
    ],
  ])('stays signed in when code 13 comes from %s', async (_name, request) => {
    answer(refused(13));
    await expect(request()).rejects.toThrow('Could not validate credentials');
    expectSignedIn();
  });
});
