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

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  brainConnectionsFile,
  isUnencrypted,
  listBrainConnectionInfo,
  loadBrainConnectionSettings,
  localBrainUrl,
  parseBrainConnectionSettings,
  readBrainConnectionToken,
  type BrainConnectionSources,
} from '../../../../electron/main/brainConnections';
import { loadHostBrainConnections } from '../../../../src/lib/connections/hostConnections';
import {
  brainConnectionHeaders,
  getBrainConnection,
  listBrainConnections,
  resetBrainConnections,
} from '../../../../src/lib/connections/registry';

const read = (file: string) =>
  fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');

const settings = (connections: unknown[]) =>
  JSON.stringify({ version: 1, connections });

function sources(
  text: string | null,
  overrides: Partial<BrainConnectionSources> = {}
): BrainConnectionSources {
  return {
    readSettings: () => text,
    env: {},
    readTokenFile: () => {
      throw new Error('no such file');
    },
    home: '/home/me',
    ...overrides,
  };
}

describe('the Brain this app starts', () => {
  it('has its address written in one place', () => {
    expect(localBrainUrl(5001)).toBe('http://127.0.0.1:5001');
    expect(localBrainUrl(5001, '/runs/active')).toBe(
      'http://127.0.0.1:5001/runs/active'
    );
    const main = read('electron/main/index.ts');
    expect(main).toContain("localBrainUrl(backendPort, '/runs/active')");
    expect(main).toContain("localBrainUrl(port, '/health')");
    expect(read('electron/main/utils/backendReadiness.ts')).toContain(
      "localBrainUrl(port, '/health')"
    );
    for (const file of [
      'electron/main/index.ts',
      'electron/main/utils/backendReadiness.ts',
    ]) {
      // No other code builds the address of that Brain.
      expect(read(file)).not.toMatch(/127\.0\.0\.1:\$\{(port|backendPort)\}/);
    }
  });
});

describe('connections the user set up', () => {
  it('are none when there is no settings file', () => {
    expect(loadBrainConnectionSettings(sources(null))).toEqual({
      connections: [],
      problems: [],
    });
    expect(brainConnectionsFile('/home/me').replace(/\\/g, '/')).toBe(
      '/home/me/.eigent/connections.json'
    );
  });

  it('name an address and where the token is kept', () => {
    const text = settings([
      {
        id: 'office',
        name: ' Office server ',
        url: 'https://eigent.example/',
        tokenEnv: 'EIGENT_OFFICE_TOKEN',
      },
      {
        id: 'lab',
        url: 'http://192.168.1.20:5001',
        tokenFile: '~/.eigent/lab-token',
        sendAccount: true,
      },
    ]);

    expect(parseBrainConnectionSettings(text)).toEqual({
      connections: [
        {
          id: 'office',
          name: 'Office server',
          url: 'https://eigent.example',
          tokenEnv: 'EIGENT_OFFICE_TOKEN',
          sendAccount: false,
        },
        {
          id: 'lab',
          url: 'http://192.168.1.20:5001',
          tokenFile: '~/.eigent/lab-token',
          sendAccount: true,
        },
      ],
      // Said in the log: the token goes out in the open.
      problems: [expect.stringContaining('is not encrypted')],
    });
    // The window is told everything but where the token is.
    expect(listBrainConnectionInfo(sources(text))).toEqual([
      {
        id: 'office',
        name: 'Office server',
        url: 'https://eigent.example',
        sendAccount: false,
        unencrypted: false,
      },
      {
        id: 'lab',
        url: 'http://192.168.1.20:5001',
        sendAccount: true,
        unencrypted: true,
      },
    ]);
  });

  it('warn about plain http to another computer only', () => {
    for (const [url, unencrypted] of [
      ['http://192.168.1.20:5001', true],
      ['http://office.example', true],
      ['https://office.example', false],
      ['http://localhost:5001', false],
      ['http://127.0.0.1:5001', false],
    ] as const) {
      expect([url, isUnencrypted(url)]).toEqual([url, unencrypted]);
    }
  });

  it('no longer say which Spaces run there', () => {
    const parsed = parseBrainConnectionSettings(
      settings([
        {
          id: 'office',
          url: 'https://a.example',
          tokenEnv: 'OFFICE_TOKEN',
          spaces: ['space-1'],
        },
      ])
    );
    expect(parsed.connections[0]).not.toHaveProperty('spaces');
    expect(parsed.problems).toEqual([]);
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['[]', 'Expected'],
    ['{"version":2,"connections":[]}', 'Expected'],
    ['{"version":1}', 'Expected'],
  ])('ignore a file that reads %j', (text, problem) => {
    const parsed = parseBrainConnectionSettings(text);
    expect(parsed.connections).toEqual([]);
    expect(parsed.problems.join(' ')).toContain(problem);
  });

  it('leave out an entry that is wrong and keep the others', () => {
    const good = { id: 'ok', url: 'https://ok.example', tokenEnv: 'OK_TOKEN' };
    const parsed = parseBrainConnectionSettings(
      settings([
        { ...good, id: 'local' },
        { ...good, id: '../up' },
        { ...good, id: 'ok-1', url: 'ftp://ok.example' },
        { ...good, id: 'ok-2', url: 'https://user:secret@ok.example' },
        { ...good, id: 'ok-3', url: 'https://ok.example?x=1' },
        { ...good, id: 'ok-4', tokenEnv: undefined },
        { ...good, id: 'ok-5', tokenFile: '/etc/token' },
        { ...good, id: 'ok-6', tokenEnv: 'NOT A NAME' },
        // The token itself is not a setting.
        { id: 'ok-7', url: 'https://ok.example', token: 'secret-value' },
        good,
        good,
        null,
      ])
    );

    expect(parsed.connections.map((connection) => connection.id)).toEqual([
      'ok',
    ]);
    expect(parsed.problems).toHaveLength(11);
    expect(JSON.stringify(parsed)).not.toContain('secret-value');
  });

  it('read the token from the variable or the file the setting names', () => {
    const text = settings([
      { id: 'office', url: 'https://a.example', tokenEnv: 'OFFICE_TOKEN' },
      { id: 'lab', url: 'https://b.example', tokenFile: '~/.eigent/lab' },
      { id: 'abs', url: 'https://c.example', tokenFile: '/secrets/abs' },
    ]);
    const readTokenFile = vi.fn((file: string) => {
      if (file.replace(/\\/g, '/') === '/home/me/.eigent/lab')
        return 'lab-token\n';
      if (file === '/secrets/abs') return ' abs-token ';
      throw new Error('no such file');
    });
    const from = sources(text, {
      env: { OFFICE_TOKEN: ' office-token ' },
      readTokenFile,
    });

    expect(readBrainConnectionToken('office', from)).toBe('office-token');
    expect(readBrainConnectionToken('lab', from)).toBe('lab-token');
    expect(readBrainConnectionToken('abs', from)).toBe('abs-token');
    // Unknown connections and missing tokens give nothing.
    expect(readBrainConnectionToken('elsewhere', from)).toBe('');
    expect(readBrainConnectionToken(null, from)).toBe('');
    expect(readBrainConnectionToken('office', sources(text))).toBe('');
    expect(readBrainConnectionToken('lab', sources(text))).toBe('');
  });

  it('are handed out to the app window only', () => {
    const main = read('electron/main/index.ts');
    for (const channel of [
      'BRAIN_CONNECTIONS_LIST_CHANNEL',
      'BRAIN_CONNECTIONS_TOKEN_CHANNEL',
    ]) {
      const handler = main.slice(main.indexOf(`ipcMain.handle(${channel}`));
      expect(handler.slice(0, 200)).toContain('!isAppRendererFrame(event)');
    }
  });
});

describe('the app window', () => {
  beforeEach(() => {
    resetBrainConnections();
  });
  afterEach(() => {
    resetBrainConnections();
  });

  it('registers the connections and asks for a token only when needed', async () => {
    const getBrainConnectionToken = vi.fn(async (id: string) => `${id}-token`);
    const added = await loadHostBrainConnections({
      electronAPI: {
        listBrainConnections: async () => [
          {
            id: 'office',
            url: 'https://eigent.example',
            sendAccount: false,
          },
          { id: 'local', url: 'https://taken.example', sendAccount: false },
          { id: 'bad', url: 'not an address', sendAccount: false },
        ],
        getBrainConnectionToken,
      },
      ipcRenderer: null,
    });

    expect(added).toEqual(['office']);
    expect(getBrainConnectionToken).not.toHaveBeenCalled();
    const office = getBrainConnection('office')!;
    expect(office.endpoint).toBe('https://eigent.example');
    expect(office.sendAccount).toBe(false);
    expect(await brainConnectionHeaders(office)).toEqual({
      'X-Eigent-Brain-Token': 'office-token',
    });
    // Asked again each time, so a replaced token is picked up.
    await brainConnectionHeaders(office);
    expect(getBrainConnectionToken).toHaveBeenCalledTimes(2);
  });

  it('has no other connection in a web build or when none is set up', async () => {
    expect(
      await loadHostBrainConnections({ electronAPI: null, ipcRenderer: null })
    ).toEqual([]);
    expect(
      await loadHostBrainConnections({
        electronAPI: {
          listBrainConnections: async () => {
            throw new Error('not available');
          },
          getBrainConnectionToken: async () => '',
        },
        ipcRenderer: null,
      })
    ).toEqual([]);
    expect(listBrainConnections()).toEqual([]);
  });
});
