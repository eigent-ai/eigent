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
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appState = vi.hoisted(() => ({ isPackaged: true, appPath: '' }));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged;
    },
    getVersion: () => '9.9.9',
    getAppPath: () => appState.appPath,
  },
}));
vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  ensureBackendVenvAtUserPath,
  ensureTerminalVenvAtUserPath,
  getBackendWorkingDir,
  getPrebuiltTerminalVenvPath,
  getTerminalVenvPath,
  getUvSyncProjectPath,
  getVenvPath,
} from '../../../../electron/main/utils/process';

const VERSION = '9.9.9';
const MODULE_COUNT = 240;

function writeFile(root: string, relative: string, content = '') {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** Every file and link under `root`, with its content or target. */
function readTree(root: string): Record<string, string> {
  const tree: Record<string, string> = {};
  for (const entry of fs.readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) continue;
    const full = path.join(entry.parentPath, entry.name);
    tree[path.relative(root, full)] = entry.isSymbolicLink()
      ? `-> ${fs.readlinkSync(full)}`
      : fs.readFileSync(full, 'utf-8');
  }
  return tree;
}

/** Counts event loop turns for as long as it is running. */
function countEventLoopTurns() {
  let turns = 0;
  let running = true;
  const turn = () => {
    if (!running) return;
    turns += 1;
    setImmediate(turn);
  };
  setImmediate(turn);

  return {
    stop: () => {
      running = false;
      return turns;
    },
  };
}

describe('copying the prebuilt venvs on the first launch of a version', () => {
  let tmp: string;
  let home: string;
  let resources: string;
  let userVenvs: string;
  let userBackendVenv: string;
  let userTerminalVenv: string;

  const prebuilt = (...parts: string[]) =>
    path.join(resources, 'prebuilt', ...parts);

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-venv-copy-'));
    home = path.join(tmp, 'home');
    resources = path.join(tmp, 'resources');
    userVenvs = path.join(home, '.eigent', 'venvs');
    userBackendVenv = path.join(userVenvs, `backend-${VERSION}`);
    userTerminalVenv = path.join(userVenvs, `terminal_base-${VERSION}`);
    fs.mkdirSync(home);

    // What a packaged build ships: resources/prebuilt/{venv,terminal_venv}.
    writeFile(prebuilt('venv'), 'pyvenv.cfg', `home = ${tmp}\n`);
    for (let i = 0; i < MODULE_COUNT; i += 1) {
      writeFile(
        prebuilt('venv'),
        `Lib/site-packages/pkg${i % 12}/module${i}.py`,
        `VALUE = ${i}\n`
      );
    }
    writeFile(prebuilt('terminal_venv'), 'pyvenv.cfg', `home = ${tmp}\n`);
    writeFile(prebuilt('terminal_venv'), '.packages_installed');
    writeFile(prebuilt('terminal_venv'), 'Lib/site-packages/pandas/core.py');

    appState.isPackaged = true;
    appState.appPath = path.join(resources, 'app.asar');
    Object.defineProperty(process, 'resourcesPath', {
      value: resources,
      configurable: true,
    });
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (process as { resourcesPath?: string }).resourcesPath;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('copies the backend venv and records the version', async () => {
    await ensureBackendVenvAtUserPath(VERSION);

    expect(
      fs.readFileSync(
        path.join(userBackendVenv, 'Lib/site-packages/pkg7/module7.py'),
        'utf-8'
      )
    ).toBe('VALUE = 7\n');
    expect(
      fs.readFileSync(path.join(userVenvs, '.backend_venv_version'), 'utf-8')
    ).toBe(VERSION);
    expect(getVenvPath(VERSION)).toBe(userBackendVenv);
  });

  it('keeps the main process responsive while it copies', async () => {
    const cpSync = vi.spyOn(fs, 'cpSync');
    const rmSync = vi.spyOn(fs, 'rmSync');
    // A copy left behind by a launch that was closed part way through.
    writeFile(userBackendVenv, 'pyvenv.cfg', 'home = stale\n');
    writeFile(userBackendVenv, 'Lib/site-packages/stale/module.py');

    // A blocking copy lets nothing else run until it is done. In the Electron
    // main process that froze the window, so the Log in click and the
    // eigent:// callback from the browser were not handled.
    const turns = countEventLoopTurns();
    await ensureBackendVenvAtUserPath(VERSION);
    expect(turns.stop()).toBeGreaterThan(10);

    expect(cpSync).not.toHaveBeenCalled();
    expect(rmSync).not.toHaveBeenCalled();
    expect(
      fs.existsSync(path.join(userBackendVenv, 'Lib/site-packages/stale'))
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(userBackendVenv, 'Lib/site-packages/pkg0/module0.py')
      )
    ).toBe(true);
  });

  it('copies once when two callers ask at the same time', async () => {
    const copyFile = vi.spyOn(fs.promises, 'copyFile');

    const first = ensureBackendVenvAtUserPath(VERSION);
    const second = ensureBackendVenvAtUserPath(VERSION);
    await Promise.all([first, second]);

    expect(second).toBe(first);
    // Every module and pyvenv.cfg, once each.
    expect(copyFile).toHaveBeenCalledTimes(MODULE_COUNT + 1);
  });

  it('does not copy again on the next launch of the same version', async () => {
    await ensureBackendVenvAtUserPath(VERSION);
    const copyFile = vi.spyOn(fs.promises, 'copyFile');

    await ensureBackendVenvAtUserPath(VERSION);

    expect(copyFile).not.toHaveBeenCalled();
  });

  it('leaves the copying to ensureBackendVenvAtUserPath', () => {
    const copyFile = vi.spyOn(fs.promises, 'copyFile');

    // getVenvPath used to start the blocking copy itself, from whichever
    // caller asked for the path first. Now it only resolves the path.
    getVenvPath(VERSION);

    expect(copyFile).not.toHaveBeenCalled();
    expect(fs.existsSync(userBackendVenv)).toBe(false);
  });

  it('copies the terminal venv the same way', async () => {
    const cpSync = vi.spyOn(fs, 'cpSync');

    await ensureTerminalVenvAtUserPath(VERSION);

    expect(cpSync).not.toHaveBeenCalled();
    expect(
      fs.existsSync(
        path.join(userTerminalVenv, 'Lib/site-packages/pandas/core.py')
      )
    ).toBe(true);
    expect(
      fs.readFileSync(path.join(userVenvs, '.terminal_venv_version'), 'utf-8')
    ).toBe(VERSION);
  });

  it('does nothing outside a packaged build', async () => {
    appState.isPackaged = false;

    await ensureBackendVenvAtUserPath(VERSION);
    await ensureTerminalVenvAtUserPath(VERSION);

    expect(fs.existsSync(path.join(home, '.eigent'))).toBe(false);
  });

  // A file added or changed in the bundle breaks the macOS signature.
  describe('leaves the signed app bundle unchanged', () => {
    const pythonDir = 'uv_python/cpython-3.10.20-macos-aarch64-none/bin';

    /** The terminal venv as scripts/fix-venv-paths.js leaves it for a build. */
    function shipTerminalVenvWithPlaceholders() {
      writeFile(prebuilt(pythonDir), 'python3', '#!/bin/sh\n');
      fs.chmodSync(prebuilt(pythonDir, 'python3'), 0o755);
      writeFile(
        prebuilt('terminal_venv'),
        'pyvenv.cfg',
        `home = {{PREBUILT_PYTHON_DIR}}/${path.basename(path.dirname(pythonDir))}/bin\n`
      );
      writeFile(
        prebuilt('terminal_venv'),
        'bin/f2py',
        '#!{{PREBUILT_VENV_PYTHON}}\nimport numpy\n'
      );
      fs.symlinkSync(
        path.join('../..', pythonDir, 'python3'),
        prebuilt('terminal_venv', 'bin', 'python')
      );
    }

    it.skipIf(process.platform === 'win32')(
      'fixes the terminal venv paths in the copy only',
      async () => {
        shipTerminalVenvWithPlaceholders();
        const shipped = readTree(resources);

        // The order of a first launch: install-deps looks for the prebuilt
        // terminal venv, then the backend start copies it.
        expect(getPrebuiltTerminalVenvPath()).toBe(prebuilt('terminal_venv'));
        await ensureTerminalVenvAtUserPath(VERSION);

        expect(readTree(resources)).toEqual(shipped);
        const python = prebuilt(pythonDir, 'python3');
        expect(
          fs.readFileSync(path.join(userTerminalVenv, 'pyvenv.cfg'), 'utf-8')
        ).toBe(`home = ${path.dirname(python)}\n`);
        expect(fs.realpathSync(path.join(userTerminalVenv, 'bin/python'))).toBe(
          fs.realpathSync(python)
        );
        expect(
          fs.readFileSync(path.join(userTerminalVenv, 'bin/f2py'), 'utf-8')
        ).toBe(`#!${python}\nimport numpy\n`);
      }
    );

    it('never resolves the terminal venv to the bundle', () => {
      expect(getTerminalVenvPath(VERSION)).toBe(userTerminalVenv);
    });

    it('does not use a prebuilt terminal venv without its packages', () => {
      fs.rmSync(prebuilt('terminal_venv', '.packages_installed'));

      expect(getPrebuiltTerminalVenvPath()).toBeNull();
    });

    it('gives uv sync its own copy of the lock file', () => {
      writeFile(resources, 'backend/pyproject.toml', '[project]\n');
      writeFile(resources, 'backend/uv.lock', 'shipped\n');
      writeFile(home, '.eigent/cache/uv_sync/9.9.8/uv.lock', 'old version\n');

      const project = getUvSyncProjectPath();

      expect(project).toBe(path.join(home, '.eigent/cache/uv_sync', VERSION));
      expect(readTree(path.dirname(project))).toEqual({
        [path.join(VERSION, 'pyproject.toml')]: '[project]\n',
        [path.join(VERSION, 'uv.lock')]: 'shipped\n',
      });

      // What uv writes for another package index stays for the next launch.
      writeFile(project, 'uv.lock', 'for a mirror\n');
      expect(getUvSyncProjectPath()).toBe(project);
      expect(readTree(project)['uv.lock']).toBe('for a mirror\n');
      expect(readTree(path.join(resources, 'backend'))['uv.lock']).toBe(
        'shipped\n'
      );
    });

    it('runs uv sync in the backend folder of a source checkout', () => {
      appState.isPackaged = false;

      expect(getUvSyncProjectPath()).toBe(
        path.join(appState.appPath, 'backend')
      );
    });

    it('runs the backend outside the bundle', () => {
      const workingDir = getBackendWorkingDir();

      expect(workingDir).toBe(path.join(home, '.eigent', 'backend_cwd'));
      expect(fs.statSync(workingDir).isDirectory()).toBe(true);
      expect(path.relative(resources, workingDir).startsWith('..')).toBe(true);
    });

    it('runs the backend in its own folder in a source checkout', () => {
      appState.isPackaged = false;

      expect(getBackendWorkingDir()).toBe(
        path.join(appState.appPath, 'backend')
      );
      expect(fs.existsSync(path.join(home, '.eigent', 'backend_cwd'))).toBe(
        false
      );
    });
  });
});
