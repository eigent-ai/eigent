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

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  isPackaged: true,
  root: '',
  failPreflight: false,
  commands: [] as {
    command: string;
    env: Record<string, string>;
    cwd?: string;
  }[],
  uvEnv: {
    UV_PYTHON_INSTALL_DIR: '/Eigent.app/prebuilt/uv_python',
    UV_PROJECT_ENVIRONMENT: '/home/.eigent/venvs/backend-9.9.9',
  },
}));

vi.mock('child_process', () => {
  type Options = { env: Record<string, string> };
  const exec = (
    command: string,
    { env }: Options,
    done: (error: Error | null, result?: unknown) => void
  ) => {
    state.commands.push({ command, env });
    const fails = state.failPreflight && command.includes('Python OK');
    if (fails) state.failPreflight = false;
    done(fails ? new Error('broken venv') : null, { stdout: '', stderr: '' });
  };
  const spawn = (
    command: string,
    args: string[],
    { env, cwd }: Options & { cwd?: string }
  ) => {
    state.commands.push({ command: [command, ...args].join(' '), env, cwd });
    return Object.assign(new EventEmitter(), { pid: 1, killed: false });
  };
  return { exec, spawn, default: { exec, spawn } };
});
// The jsdom environment resolves 'util' to the browser polyfill.
vi.mock('util', async () => {
  const actual = await vi.importActual<typeof import('node:util')>('node:util');
  return { ...actual, default: actual };
});
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.isPackaged;
    },
    getVersion: () => '9.9.9',
    getPath: () => state.root,
    getAppPath: () => state.root,
  },
  BrowserWindow: vi.fn(),
}));
vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../../electron/main/install-deps', () => ({}));
vi.mock('../../../../electron/main/utils/backendReadiness', () => ({
  BackendStartCancelledError: class extends Error {},
  waitForBackendReady: async () => undefined,
}));
vi.mock('../../../../electron/main/utils/cliLauncher', () => ({
  writeCliLauncher: () => null,
}));
vi.mock('../../../../electron/main/utils/process', () => ({
  ensureBackendVenvAtUserPath: async () => undefined,
  ensureTerminalVenvAtUserPath: async () => undefined,
  findNodejsWheelBinPath: () => null,
  findNodejsWheelNpmPath: () => null,
  getBackendPath: () => state.root,
  getBackendWorkingDir: () =>
    state.isPackaged ? `${state.root}/home/.eigent/backend_cwd` : state.root,
  getBinaryPath: async () => '/bin/uv',
  getBundledGitPath: () => null,
  getCachePath: (name: string) => `${state.root}/cache/${name}`,
  getPrebuiltPythonDir: () => null,
  getUvEnv: () => state.uvEnv,
  getUvSyncProjectPath: () => state.root,
  getVenvPath: () => `${state.root}/venv`,
  getVenvPythonPath: (venv: string) => `${venv}/bin/python`,
  killProcessByName: async () => undefined,
}));

import { startBackend } from '../../../../electron/main/init';

const UV_KEYS = Object.keys(state.uvEnv);

const uvSettingsIn = (env: Record<string, string>) =>
  UV_KEYS.filter((key) => env[key] !== undefined);
const backendSpawn = () =>
  state.commands.find(({ command }) => command.includes('uvicorn'))!;

describe('the environment the backend starts with', () => {
  beforeEach(() => {
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-backend-env-'));
    state.isPackaged = true;
    state.failPreflight = false;
    state.commands = [];
    vi.spyOn(os, 'homedir').mockReturnValue(state.root);
    // The machine that runs the tests may set these itself.
    for (const key of UV_KEYS) vi.stubEnv(key, undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(state.root, { recursive: true, force: true });
  });

  it("keeps Eigent's uv settings away from agent terminals", async () => {
    await startBackend(undefined, { EXTRA: 'yes' });

    const { command, env } = backendSpawn();
    expect(command).toContain('/venv/bin/python -P -m uvicorn main:api');
    expect(env).toMatchObject({ EXTRA: 'yes', EIGENT_APP_VERSION: '9.9.9' });
    expect(uvSettingsIn(env)).toEqual([]);
  });

  it('runs the backend outside the app, with its code on sys.path', async () => {
    await startBackend();

    const { command, cwd } = backendSpawn();
    expect(cwd).toBe(`${state.root}/home/.eigent/backend_cwd`);
    expect(command).toContain(
      `-P -m uvicorn main:api --app-dir ${state.root} `
    );
  });

  it('keeps the uv settings of the user', async () => {
    vi.stubEnv('UV_PYTHON_INSTALL_DIR', '/users/own/pythons');

    await startBackend();

    expect(backendSpawn().env.UV_PYTHON_INSTALL_DIR).toBe('/users/own/pythons');
  });

  it('still repairs the backend venv with them', async () => {
    state.failPreflight = true;

    await startBackend();

    const uvCommands = state.commands.filter(({ command }) =>
      command.startsWith('/bin/uv')
    );
    expect(uvCommands.map(({ command }) => command)).toEqual([
      '/bin/uv python install 3.11',
      expect.stringContaining('/bin/uv sync --no-dev'),
    ]);
    for (const { env } of uvCommands) expect(env).toMatchObject(state.uvEnv);
    expect(uvSettingsIn(backendSpawn().env)).toEqual([]);
  });

  it('passes them to `uv run` in a checkout without a venv', async () => {
    state.isPackaged = false;

    await startBackend();

    const { command, env } = backendSpawn();
    expect(command).toContain('/bin/uv run python -m uvicorn');
    expect(env).toMatchObject(state.uvEnv);
  });
});
