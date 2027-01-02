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
import { describe, expect, it, vi } from 'vitest';

import {
  buildRunSyncServer,
  buildServerUrl,
  resolveServerSettings,
  type BuildServerSettings,
  type ServerSettingSources,
} from '../../../../electron/main/serverUrl';

const HOSTED = 'https://hosted.example.test';
const hostedBuild: BuildServerSettings = {
  VITE_USE_LOCAL_PROXY: 'false',
  VITE_PROXY_URL: HOSTED,
  VITE_BASE_URL: '/api',
};
const localBuild: BuildServerSettings = {
  VITE_USE_LOCAL_PROXY: 'true',
  VITE_PROXY_URL: 'http://localhost:3001',
};

function sources(
  overrides: Partial<{
    processEnv: Record<string, string | undefined>;
    devEnv: Record<string, string>;
    globalEnv: Record<string, string>;
    build: BuildServerSettings;
    warn: (message: string) => void;
  }> = {}
): ServerSettingSources {
  return {
    processEnv: overrides.processEnv ?? {},
    readDevEnv: (key) => overrides.devEnv?.[key],
    readGlobalEnv: (key) => overrides.globalEnv?.[key],
    build: overrides.build ?? hostedBuild,
    warn: overrides.warn,
  };
}

describe('server address of the backend', () => {
  it('is the server the build was made for when nothing else is set', () => {
    expect(resolveServerSettings(sources())).toEqual({
      serverUrl: HOSTED,
      source: 'build settings',
      runSyncServer: HOSTED,
    });
  });

  it('names no server when the build has none', () => {
    expect(resolveServerSettings(sources({ build: {} }))).toEqual({
      serverUrl: undefined,
      source: 'none',
      runSyncServer: undefined,
    });
    // A relative address is the dev proxy path, not a server.
    expect(buildServerUrl({ VITE_BASE_URL: '/api' })).toBeUndefined();
    expect(buildServerUrl({ VITE_PROXY_URL: 'ftp://files.test' })).toBe(
      undefined
    );
  });

  it('uses the same server as the window of the app', () => {
    // Mirrors getProxyBaseURL in src/api/http.ts.
    expect(buildServerUrl(hostedBuild)).toBe(HOSTED);
    expect(
      buildServerUrl({
        VITE_USE_LOCAL_PROXY: 'true',
        VITE_PROXY_URL: 'http://localhost:3001',
        VITE_BASE_URL: 'https://base.example.test/api/v1/',
      })
    ).toBe('https://base.example.test');
    expect(buildServerUrl(localBuild)).toBe('http://localhost:3001');
  });

  it('prefers settings in the order they were always read', () => {
    const all = {
      processEnv: {
        VITE_USE_LOCAL_PROXY: 'true',
        VITE_PROXY_URL: 'http://proxy.test:3001/api/v1',
        SERVER_URL: 'https://process.test',
      },
      devEnv: {
        VITE_USE_LOCAL_PROXY: 'true',
        VITE_PROXY_URL: 'http://dev-proxy.test:3001/',
        SERVER_URL: 'https://dev-file.test',
      },
      globalEnv: { SERVER_URL: 'https://global-file.test' },
    };
    expect(resolveServerSettings(sources(all))).toMatchObject({
      serverUrl: 'http://proxy.test:3001',
      source: 'process.env VITE_*',
    });

    all.processEnv.VITE_USE_LOCAL_PROXY = 'false';
    expect(resolveServerSettings(sources(all))).toMatchObject({
      serverUrl: 'http://dev-proxy.test:3001',
      source: 'dev env file VITE_*',
    });

    all.devEnv.VITE_USE_LOCAL_PROXY = 'false';
    expect(resolveServerSettings(sources(all))).toMatchObject({
      serverUrl: 'https://dev-file.test',
      source: 'dev env file SERVER_URL',
    });

    all.devEnv.SERVER_URL = '';
    expect(resolveServerSettings(sources(all))).toMatchObject({
      serverUrl: 'https://process.test',
      source: 'process.env SERVER_URL',
    });

    all.processEnv.SERVER_URL = '';
    expect(resolveServerSettings(sources(all))).toMatchObject({
      serverUrl: 'https://global-file.test',
      source: 'global env file SERVER_URL',
    });
  });

  it('warns about a local proxy that is on but has no address', () => {
    const warn = vi.fn();
    const resolved = resolveServerSettings(
      sources({ processEnv: { VITE_USE_LOCAL_PROXY: 'true' }, warn })
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(resolved.serverUrl).toBe(HOSTED);
  });
});

describe('server that may receive Task records', () => {
  it('is the hosted server of the build', () => {
    expect(buildRunSyncServer(hostedBuild)).toBe(HOSTED);
  });

  it('is none for a build made for a server on the user machine', () => {
    expect(buildRunSyncServer(localBuild)).toBeUndefined();
    expect(
      resolveServerSettings(sources({ build: localBuild })).runSyncServer
    ).toBeUndefined();
  });

  it('does not follow SERVER_URL when a user points it elsewhere', () => {
    const resolved = resolveServerSettings(
      sources({ globalEnv: { SERVER_URL: 'https://my-own-server.test' } })
    );
    expect(resolved.serverUrl).toBe('https://my-own-server.test');
    // Still only the hosted server of the build, so nothing is sent there.
    expect(resolved.runSyncServer).toBe(HOSTED);
  });

  it('is what the user names, and none when the user names nothing', () => {
    expect(
      resolveServerSettings(
        sources({
          globalEnv: {
            SERVER_URL: 'https://my-own-server.test',
            EIGENT_RUN_SYNC_SERVER: ' https://my-own-server.test ',
          },
        })
      ).runSyncServer
    ).toBe('https://my-own-server.test');
    expect(
      resolveServerSettings(
        sources({ processEnv: { EIGENT_RUN_SYNC_SERVER: '' } })
      ).runSyncServer
    ).toBeUndefined();
    // The process environment comes before the settings file.
    expect(
      resolveServerSettings(
        sources({
          processEnv: { EIGENT_RUN_SYNC_SERVER: 'https://a.test' },
          globalEnv: { EIGENT_RUN_SYNC_SERVER: 'https://b.test' },
        })
      ).runSyncServer
    ).toBe('https://a.test');
  });
});

describe('backend start', () => {
  const startupSource = fs.readFileSync(
    path.resolve(process.cwd(), 'electron/main/init.ts'),
    'utf-8'
  );

  it('takes every server address from settings', () => {
    expect(startupSource).toContain('resolveServerSettings({');
    expect(startupSource).toContain('build: readBuildServerSettings()');
    // No host name is written in the code that starts the backend.
    expect(startupSource).not.toMatch(/https?:\/\/[a-z0-9.-]*eigent\.ai/i);
  });

  it('tells the backend which server may receive Task records', () => {
    expect(startupSource).toContain(
      "[RUN_SYNC_SERVER_KEY]: runSyncServer ?? ''"
    );
  });
});
