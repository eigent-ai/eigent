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
  checkBackendHealth,
  fetchGet,
  fetchGetBlob,
  fetchPost,
  getBaseURL,
  sseTransport,
  uploadFileToBrain,
} from '@/api/http';
import { BRAIN_ACCESS_TOKEN_HEADER } from '@/lib/brainAccess';
import {
  BrainConnectionUnavailableError,
  getBrainConnection,
  isBrainConnectionAvailable,
  listBrainConnections,
  onBrainConnectionsChanged,
  registerBrainConnection,
  resetBrainConnections,
  unregisterBrainConnection,
} from '@/lib/connections/registry';
import {
  getBrainConnectionGeneration,
  getConnectionConfig,
  LOCAL_CONNECTION_ID,
  resetConnectionConfig,
  setBrainRequestRouter,
  setConnectionConfig,
} from '@/store/connectionStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  host: { electronAPI: null as unknown, ipcRenderer: null as unknown },
}));
vi.mock('@/host/createHost', () => ({ createHost: () => mocks.host }));
vi.mock('@/store/authStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/authStore')>()),
  getAuthStore: () => ({ token: 'account-token', user_id: 7 }),
}));

const LOCAL = 'http://localhost:5001';
const OFFICE = 'https://office.example';
const CAPABILITY_HEADER = 'X-Eigent-Local-Capability';
const request = vi.fn();

const sent = () =>
  request.mock.calls.map(([url, init]) => ({
    url: String(url),
    headers: new Headers(init?.headers),
  }));

function desktopHost() {
  mocks.host = {
    electronAPI: {
      getLocalControlCapability: async () => 'local-capability',
      getBackendPort: async () => 5001,
    },
    ipcRenderer: { invoke: async () => 5001 },
  };
}

function registerOffice(overrides: { sendAccount?: boolean } = {}) {
  registerBrainConnection({
    id: 'office',
    name: 'Office server',
    endpoint: `${OFFICE}/`,
    getAccessToken: async () => ' office-token ',
    ...overrides,
  });
}

describe('Brain connections', () => {
  beforeEach(() => {
    desktopHost();
    resetConnectionConfig();
    resetBrainConnections();
    request.mockReset();
    request.mockImplementation(async () => new Response('{}'));
    vi.stubGlobal('fetch', request);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setBrainRequestRouter(null);
    resetBrainConnections();
    resetConnectionConfig();
  });

  describe('with only the Brain inside the app', () => {
    it('sends every request where it always went, with the same headers', async () => {
      expect(listBrainConnections()).toEqual([]);

      await fetchGet('/runs');

      const [call] = sent();
      expect(call.url).toBe(`${LOCAL}/runs`);
      expect(call.headers.get(CAPABILITY_HEADER)).toBe('local-capability');
      expect(call.headers.get('Authorization')).toBe('Bearer account-token');
      expect(call.headers.get('X-User-ID')).toBe('7');
      expect(call.headers.get('X-Channel')).toBe('desktop');
      expect(call.headers.has(BRAIN_ACCESS_TOKEN_HEADER)).toBe(false);
      expect(await getBaseURL()).toBe(LOCAL);
    });
  });

  describe('registry', () => {
    it('keeps a connection by id with a clean address', () => {
      const changed = vi.fn();
      const stop = onBrainConnectionsChanged(changed);

      registerOffice();

      expect(getBrainConnection('office')?.endpoint).toBe(OFFICE);
      expect(isBrainConnectionAvailable('office')).toBe(true);
      expect(isBrainConnectionAvailable(LOCAL_CONNECTION_ID)).toBe(true);
      expect(isBrainConnectionAvailable('elsewhere')).toBe(false);
      expect(getConnectionConfig('office').brainEndpoint).toBe(OFFICE);
      expect(changed).toHaveBeenCalledTimes(1);

      unregisterBrainConnection('office');
      expect(getBrainConnection('office')).toBeNull();
      expect(changed).toHaveBeenCalledTimes(2);
      stop();
    });

    it.each([
      ['', OFFICE],
      [LOCAL_CONNECTION_ID, OFFICE],
      ['office', 'office.example'],
      ['office', 'ftp://office.example'],
      ['office', 'https://user:secret@office.example'],
      ['office', 'https://office.example?x=1'],
    ])('refuses id %j with address %j', (id, endpoint) => {
      expect(() =>
        registerBrainConnection({ id, endpoint, getAccessToken: () => '' })
      ).toThrow();
      expect(listBrainConnections()).toEqual([]);
    });
  });

  describe('a request that names another connection', () => {
    beforeEach(() => registerOffice());

    it('goes to that address with that token and nothing of the local Brain', async () => {
      await fetchGet('/runs', undefined, undefined, { connectionId: 'office' });

      const [call] = sent();
      expect(call.url).toBe(`${OFFICE}/runs`);
      expect(call.headers.get(BRAIN_ACCESS_TOKEN_HEADER)).toBe('office-token');
      expect(call.headers.has(CAPABILITY_HEADER)).toBe(false);
      expect(call.headers.has('Authorization')).toBe(false);
      expect(call.headers.has('X-User-ID')).toBe(false);
      expect(call.headers.get('X-Channel')).toBe('desktop');
    });

    it('does not get the account from a header that a caller added', async () => {
      request.mockImplementation(
        async () =>
          new Response('', {
            headers: { 'content-type': 'text/event-stream' },
          })
      );

      // What reopening a Session does.
      await sseTransport({
        url: '/runs/run-1/stream?after_sequence=0',
        method: 'GET',
        connectionId: 'office',
        extraHeaders: { Authorization: 'Bearer account-token' },
        onmessage: () => undefined,
      });

      const [call] = sent();
      expect(call.url).toContain(`${OFFICE}/runs/run-1/stream`);
      expect(call.headers.get(BRAIN_ACCESS_TOKEN_HEADER)).toBe('office-token');
      expect(call.headers.has('Authorization')).toBe(false);
    });

    it('gets the signed-in account only when the connection says so', async () => {
      registerOffice({ sendAccount: true });

      await fetchPost('/chat/x', {}, undefined, { connectionId: 'office' });

      const [call] = sent();
      expect(call.headers.get('Authorization')).toBe('Bearer account-token');
      expect(call.headers.get('X-User-ID')).toBe('7');
      expect(call.headers.has(CAPABILITY_HEADER)).toBe(false);
    });

    it('keeps its own upload id apart from the local one', async () => {
      request.mockImplementation(
        async (url: string) =>
          new Response('{}', {
            headers: {
              'x-session-id':
                new URL(String(url)).origin === OFFICE
                  ? 'sess_office'
                  : 'sess_local',
            },
          })
      );

      await fetchGet('/runs', undefined, undefined, { connectionId: 'office' });
      await fetchGet('/runs');
      await fetchGet('/runs', undefined, undefined, { connectionId: 'office' });
      await fetchGet('/runs');

      expect(getConnectionConfig('office').sessionId).toBe('sess_office');
      expect(getConnectionConfig(LOCAL_CONNECTION_ID).sessionId).toBe(
        'sess_local'
      );
      expect(sent()[2].headers.get('X-Session-ID')).toBe('sess_office');
      expect(sent()[3].headers.get('X-Session-ID')).toBe('sess_local');
    });

    it('is never sent to another Brain when the connection is not set up', async () => {
      await expect(
        fetchGet('/runs', undefined, undefined, { connectionId: 'gone' })
      ).rejects.toBeInstanceOf(BrainConnectionUnavailableError);
      await expect(getBaseURL(undefined, 'gone')).rejects.toThrow(
        'not set up on this device'
      );
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('a request that names no connection', () => {
    beforeEach(() => registerOffice());

    it('goes to the connection of what it is about', async () => {
      setBrainRequestRouter((path, data) =>
        path.startsWith('/runs') ||
        (data as { space_id?: string })?.space_id === 'space-office'
          ? 'office'
          : LOCAL_CONNECTION_ID
      );

      await fetchGet('/runs');
      await fetchGetBlob('/files/content', { space_id: 'space-office' });
      await fetchPost('/chat', { space_id: 'space-office' });
      await fetchGet('/settings');
      await uploadFileToBrain(new File(['x'], 'x.txt'));
      await checkBackendHealth();

      const calls = sent();
      expect(calls.map((call) => new URL(call.url).origin)).toEqual([
        OFFICE,
        OFFICE,
        OFFICE,
        LOCAL,
        LOCAL,
        LOCAL,
      ]);
      for (const call of calls.slice(0, 3)) {
        expect(call.headers.get(BRAIN_ACCESS_TOKEN_HEADER)).toBe(
          'office-token'
        );
        expect(call.headers.has(CAPABILITY_HEADER)).toBe(false);
        expect(call.headers.has('Authorization')).toBe(false);
      }
      for (const call of calls.slice(3, 5)) {
        expect(call.headers.get(CAPABILITY_HEADER)).toBe('local-capability');
        expect(call.headers.has(BRAIN_ACCESS_TOKEN_HEADER)).toBe(false);
      }
    });

    it('waits for a router that has to find out first', async () => {
      let decide!: (connectionId: string) => void;
      setBrainRequestRouter(() => new Promise((resolve) => (decide = resolve)));

      const answer = fetchGet('/runs');
      await Promise.resolve();
      expect(request).not.toHaveBeenCalled();
      decide('office');
      await answer;

      expect(sent()[0].url).toBe(`${OFFICE}/runs`);
    });

    it('leaves the other connections alone when the local Brain restarts', () => {
      const generation = getBrainConnectionGeneration();

      // What the install and restart flow does for the Brain inside the app.
      setConnectionConfig({ brainEndpoint: 'http://localhost:5002' });
      expect(getConnectionConfig().brainEndpoint).toBe('http://localhost:5002');
      resetConnectionConfig();

      expect(getConnectionConfig('office').brainEndpoint).toBe(OFFICE);
      expect(getBrainConnectionGeneration()).toBeGreaterThan(generation);
    });

    it('keeps a stream on the connection it was opened on', async () => {
      const opened: string[] = [];
      setBrainRequestRouter(() => 'office');
      request.mockImplementation(async (url: string, init?: RequestInit) => {
        opened.push(
          `${url} ${new Headers(init?.headers).get(BRAIN_ACCESS_TOKEN_HEADER)}`
        );
        // The Space moves while the stream is being opened.
        setBrainRequestRouter(() => LOCAL_CONNECTION_ID);
        return new Response('', {
          headers: { 'content-type': 'text/event-stream' },
        });
      });

      await sseTransport({
        url: '/runs/run-1/stream?after_sequence=0',
        method: 'GET',
        onmessage: () => undefined,
      });

      expect(opened).toEqual([
        `${OFFICE}/runs/run-1/stream?after_sequence=0 office-token`,
      ]);
    });
  });
});
