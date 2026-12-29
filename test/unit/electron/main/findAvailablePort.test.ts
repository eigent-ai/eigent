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

import * as net from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';

const execMock = vi.hoisted(() =>
  vi.fn(
    (
      _command: string,
      callback: (error: Error | null, result: unknown) => void
    ) => callback(null, { stdout: '', stderr: '' })
  )
);

vi.mock('child_process', () => {
  const mocked = { exec: execMock, spawn: vi.fn() };
  return { ...mocked, default: mocked };
});
// The jsdom environment resolves 'util' to the browser polyfill.
vi.mock('util', async () => {
  const actual = await vi.importActual<typeof import('node:util')>('node:util');
  return { ...actual, default: actual };
});
vi.mock('electron', () => ({ app: {}, BrowserWindow: vi.fn() }));
vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../../electron/main/install-deps', () => ({}));
vi.mock('../../../../electron/main/utils/process', () => ({}));

import { findAvailablePort } from '../../../../electron/main/init';

const servers: net.Server[] = [];

function holdPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    servers.push(server);
    server.once('error', reject);
    server.listen({ port: 0, host: '127.0.0.1' }, () => {
      resolve((server.address() as net.AddressInfo).port);
    });
  });
}

afterEach(async () => {
  execMock.mockClear();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise((resolve) => server.close(resolve)))
  );
});

describe('findAvailablePort', () => {
  it('skips a port in use without ending its process', async () => {
    // A background Eigent's Chrome holds the CDP port.
    const held = await holdPort();

    const port = await findAvailablePort(held, 5, { killExisting: false });

    expect(port).not.toBe(held);
    expect(port).toBeGreaterThan(held);
    expect(execMock).not.toHaveBeenCalled();
  });

  it('still frees its own ports by default', async () => {
    const held = await holdPort();

    await findAvailablePort(held, 1).catch(() => undefined);

    expect(execMock).toHaveBeenCalled();
  });
});
