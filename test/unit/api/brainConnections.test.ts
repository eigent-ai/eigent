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
  selectBrainConnection,
  unregisterBrainConnection,
} from '@/lib/connections/registry';
import {
  getBrainConnectionGeneration,
  getConnectionConfig,
  getCurrentConnectionId,
  LOCAL_CONNECTION_ID,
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
    resetBrainConnections();
    resetConnectionConfig();
  });

  describe('with only the Brain inside the app', () => {
    it('sends every request where it always went, with the same headers', async () => {
      expect(listBrainConnections()).toEqual([]);
      expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);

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
      // The current connection did not move.
      expect(getCurrentConnectionId()).toBe(LOCAL_CONNECTION_ID);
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

  describe('the current connection', () => {
    beforeEach(() => registerOffice());

    it('is used by every request that names none', async () => {
      const generation = getBrainConnectionGeneration();

      selectBrainConnection('office');

      expect(getBrainConnectionGeneration()).toBe(generation + 1);
      expect(getConnectionConfig().brainEndpoint).toBe(OFFICE);
      await fetchGet('/runs');
      await fetchGetBlob('/files/content');
      await uploadFileToBrain(new File(['x'], 'x.txt'));
      await checkBackendHealth();
      const calls = sent();
      expect(calls.map((call) => call.url)).toEqual([
        `${OFFICE}/runs`,
        `${OFFICE}/files/content`,
        `${OFFICE}/files`,
        `${OFFICE}/health`,
      ]);
      for (const call of calls.slice(0, 3)) {
        expect(call.headers.get(BRAIN_ACCESS_TOKEN_HEADER)).toBe(
          'office-token'
        );
        expect(call.headers.has(CAPABILITY_HEADER)).toBe(false);
      }

      selectBrainConnection(LOCAL_CONNECTION_ID);
      await fetchGet('/runs');
      expect(sent()[4].url).toBe(`${LOCAL}/runs`);
      expect(sent()[4].headers.get(CAPABILITY_HEADER)).toBe('local-capability');
    });

    it('does not change when the local Brain restarts or gets its address', () => {
      selectBrainConnection('office');
      const generation = getBrainConnectionGeneration();

      // What the install and restart flow does for the Brain inside the app.
      setConnectionConfig({ brainEndpoint: 'http://localhost:5002' });

      expect(getCurrentConnectionId()).toBe('office');
      expect(getConnectionConfig().brainEndpoint).toBe(OFFICE);
      expect(getConnectionConfig(LOCAL_CONNECTION_ID).brainEndpoint).toBe(
        'http://localhost:5002'
      );
      expect(getBrainConnectionGeneration()).toBe(generation);

      resetConnectionConfig();
      expect(getCurrentConnectionId()).toBe('office');
      expect(getConnectionConfig().brainEndpoint).toBe(OFFICE);
    });

    it('keeps a stream on the connection it was opened on', async () => {
      const opened: string[] = [];
      request.mockImplementation(async (url: string, init?: RequestInit) => {
        opened.push(
          `${url} ${new Headers(init?.headers).get(BRAIN_ACCESS_TOKEN_HEADER)}`
        );
        // The current connection changes while the stream is being opened.
        selectBrainConnection(LOCAL_CONNECTION_ID);
        return new Response('', {
          headers: { 'content-type': 'text/event-stream' },
        });
      });
      selectBrainConnection('office');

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
