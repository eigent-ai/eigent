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
  fetchGet,
  fetchGetBlob,
  proxyFetchGet,
  sseTransport,
  uploadFileToBrain,
} from '@/api/http';
import { downloadFromUrl, fetchRemoteFileAsDataUrl } from '@/components/Folder';
import { BRAIN_ACCESS_TOKEN_HEADER } from '@/lib/brainAccess';
import {
  authorizeBrainFile,
  getBrainFilePreviewUrl,
} from '@/lib/brainFileAccess';
import { loadFilePreview } from '@/lib/filePreviewLoader';
import {
  resetConnectionConfig,
  setConnectionConfig,
} from '@/store/connectionStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  host: { electronAPI: null as unknown, ipcRenderer: null as unknown },
}));
vi.mock('@/host/createHost', () => ({ createHost: () => mocks.host }));
vi.mock('@/store/authStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/authStore')>()),
  getAuthStore: () => ({ token: 'account-token', user_id: 1 }),
}));

const BRAIN = 'https://brain.example/brain';
const request = vi.fn();

/** The token each request carried, in order. */
const sentTokens = () =>
  request.mock.calls.map(([, init]) =>
    new Headers(init?.headers).get(BRAIN_ACCESS_TOKEN_HEADER)
  );

describe('access token of a standalone Brain', () => {
  beforeEach(() => {
    mocks.host = { electronAPI: null, ipcRenderer: null };
    vi.stubEnv('VITE_BRAIN_ENDPOINT', BRAIN);
    vi.stubEnv('VITE_BRAIN_ACCESS_TOKEN', ' web-token ');
    resetConnectionConfig();
    setConnectionConfig({ channel: 'web' });
    request.mockReset();
    request.mockImplementation(async () => new Response('{}'));
    vi.stubGlobal('fetch', request);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetConnectionConfig();
  });

  it('goes with ordinary, binary, upload and streaming requests', async () => {
    await fetchGet('/runs', undefined, {
      [BRAIN_ACCESS_TOKEN_HEADER]: 'forged',
    });
    await fetchGetBlob('/files/content');
    await uploadFileToBrain(new File(['x'], 'x.txt'));
    request.mockImplementation(
      async () =>
        new Response('', { headers: { 'content-type': 'text/event-stream' } })
    );
    await sseTransport({ url: '/chat', body: {}, onmessage: vi.fn() });

    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${BRAIN}/runs`,
      `${BRAIN}/files/content`,
      `${BRAIN}/files`,
      `${BRAIN}/chat`,
    ]);
    expect(sentTokens()).toEqual(Array(4).fill('web-token'));
    // The account token keeps its own header.
    expect(
      new Headers(request.mock.calls[0][1].headers).get('authorization')
    ).toBe('Bearer account-token');
  });

  it('goes with file previews and downloads from that Brain only', async () => {
    setConnectionConfig({ brainEndpoint: BRAIN });
    vi.stubGlobal('open', vi.fn());
    request.mockImplementation(async () => new Response('', { status: 404 }));
    const load = async (url: string) => {
      await loadFilePreview(
        { name: 'a.txt', type: 'txt', path: url, isRemote: true },
        {}
      ).catch(() => null);
      await downloadFromUrl(url, 'a.txt');
      await fetchRemoteFileAsDataUrl(url).catch(() => null);
    };

    await load(`${BRAIN}/files/stream?path=a.txt`);
    expect(sentTokens().length).toBeGreaterThanOrEqual(4);
    expect(new Set(sentTokens())).toEqual(new Set(['web-token']));

    request.mockClear();
    await load('https://files.example/a.txt');
    await load('https://brain.example/other/a.txt');
    await load('https://brain.example/brainy/a.txt');
    await load('http://brain.example/brain/a.txt');
    await load(`${BRAIN}/../other/a.txt`);
    expect(sentTokens().length).toBeGreaterThanOrEqual(20);
    expect(new Set(sentTokens())).toEqual(new Set([null]));
  });

  it('gets the grant that image, media and page URLs carry', async () => {
    request.mockImplementation(async () => Response.json({ access: 'G.1' }));
    const file = await authorizeBrainFile({
      name: 'clip.mp4',
      type: 'mp4',
      path: `${BRAIN}/files/stream?path=clip.mp4&project_id=p1&email=a@b.c`,
      isRemote: true,
    });

    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${BRAIN}/files/access`,
    ]);
    expect(sentTokens()).toEqual(['web-token']);
    expect(new URL(file.path).searchParams.get('access')).toBe('G.1');
    expect(getBrainFilePreviewUrl(file.path, 'site/index.html')).toBe(
      `${BRAIN}/files/preview/G.1/site/index.html`
    );
    expect(file.path).not.toContain('web-token');
  });

  it('stays out of requests to the server and to absolute URLs', async () => {
    await proxyFetchGet('/api/v1/user');
    request.mockImplementation(
      async () =>
        new Response('', { headers: { 'content-type': 'text/event-stream' } })
    );
    await sseTransport({
      url: 'https://server.example/api/v1/chat/share/playback/1',
      onmessage: vi.fn(),
    });
    expect(sentTokens()).toEqual([null, null]);
  });

  it('is not sent when none is configured', async () => {
    vi.stubEnv('VITE_BRAIN_ACCESS_TOKEN', '');
    await fetchGet('/runs');
    expect(sentTokens()).toEqual([null]);
  });

  it('is not sent by the desktop app', async () => {
    mocks.host = {
      electronAPI: { getLocalControlCapability: async () => 'capability' },
      ipcRenderer: { invoke: async () => 5001 },
    };
    await fetchGet('/runs');
    const headers = new Headers(request.mock.calls[0][1].headers);
    expect(headers.get('x-eigent-local-capability')).toBe('capability');
    expect(sentTokens()).toEqual([null]);
  });
});
