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

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error Build script without type declarations
import { copyPythonInstalls } from '../../../scripts/bundled-python.js';

const scriptsDir = path.resolve(process.cwd(), 'scripts');
const FULL_310 = 'cpython-3.10.19-test-none';
const FULL_311 = 'cpython-3.11.11-test-none';
const LINK_310 = 'cpython-3.10-test-none';
const LINK_311 = 'cpython-3.11-test-none';

describe('bundled Python', () => {
  let project: string;
  let uvPython: string;
  let bundled: string;

  function installPython(folder: string, minor: string) {
    const bin = path.join(uvPython, folder, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, `python${minor}`), `python ${minor}`);
  }

  // uv links by absolute path, with a junction on Windows. Node ignores the
  // link type on the other platforms.
  function linkMinorVersion(link: string, target: string) {
    fs.symlinkSync(
      path.join(uvPython, target),
      path.join(uvPython, link),
      'junction'
    );
  }

  function writeVenv(name: string, home: string) {
    const venv = path.join(project, 'resources', 'prebuilt', name);
    fs.mkdirSync(venv, { recursive: true });
    fs.writeFileSync(path.join(venv, 'pyvenv.cfg'), `home = ${home}\n`);
  }

  function fixVenvPaths() {
    return spawnSync(
      process.execPath,
      [path.join(project, 'scripts', 'fix-venv-paths.js')],
      { encoding: 'utf-8' }
    );
  }

  /** The venv's `home` as the app resolves it on the user's machine. */
  function readHome(name: string) {
    const cfg = fs.readFileSync(
      path.join(project, 'resources', 'prebuilt', name, 'pyvenv.cfg'),
      'utf-8'
    );
    const home = /^home = (.+)$/m.exec(cfg)?.[1] ?? '';
    expect(home).toContain('{{PREBUILT_PYTHON_DIR}}');
    return home.replace('{{PREBUILT_PYTHON_DIR}}', bundled);
  }

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-python-'));
    uvPython = path.join(project, 'resources/prebuilt/cache/uv_python');
    bundled = path.join(project, 'resources/prebuilt/uv_python');

    // The scripts find the project from their own location
    fs.mkdirSync(path.join(project, 'scripts'));
    for (const script of ['bundled-python.js', 'fix-venv-paths.js']) {
      fs.copyFileSync(
        path.join(scriptsDir, script),
        path.join(project, 'scripts', script)
      );
    }
    fs.writeFileSync(path.join(project, 'package.json'), '{"type":"module"}');

    installPython(FULL_310, '3.10');
    installPython(FULL_311, '3.11');
  });

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true });
  });

  it('keeps one real folder for each version when uv links minor versions', () => {
    linkMinorVersion(LINK_310, FULL_310);
    linkMinorVersion(LINK_311, FULL_311);

    copyPythonInstalls(uvPython, bundled);

    expect(fs.readdirSync(bundled).sort()).toEqual([FULL_310, FULL_311]);
    for (const folder of [FULL_310, FULL_311]) {
      const stat = fs.lstatSync(path.join(bundled, folder));
      expect(stat.isDirectory()).toBe(true);
    }
  });

  it('copies the same folders when uv adds no links', () => {
    copyPythonInstalls(uvPython, bundled);

    expect(fs.readdirSync(bundled).sort()).toEqual([FULL_310, FULL_311]);
  });

  it('still copies a linked Python that lives outside the uv folder', () => {
    const outside = path.join(project, 'elsewhere');
    fs.renameSync(path.join(uvPython, FULL_310), outside);
    fs.symlinkSync(outside, path.join(uvPython, FULL_310), 'junction');

    copyPythonInstalls(uvPython, bundled);

    expect(
      fs.readFileSync(path.join(bundled, FULL_310, 'bin/python3.10'), 'utf-8')
    ).toBe('python 3.10');
  });

  it('points venvs at the bundled folder, also when uv recorded the link', () => {
    linkMinorVersion(LINK_310, FULL_310);
    linkMinorVersion(LINK_311, FULL_311);
    // `uv sync` records the exact version, `uv venv --python 3.10` the link
    writeVenv('venv', path.join(uvPython, FULL_311, 'bin'));
    writeVenv('terminal_venv', path.join(uvPython, LINK_310, 'bin'));
    copyPythonInstalls(uvPython, bundled);

    const result = fixVenvPaths();

    expect(result.status, result.stderr).toBe(0);
    expect(fs.existsSync(path.join(readHome('venv'), 'python3.11'))).toBe(true);
    expect(
      fs.existsSync(path.join(readHome('terminal_venv'), 'python3.10'))
    ).toBe(true);
  });

  it('fails the build when a venv needs a Python that is not bundled', () => {
    copyPythonInstalls(uvPython, bundled);
    writeVenv('terminal_venv', '/gone/cpython-3.12.1-test-none/bin');

    const result = fixVenvPaths();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cpython-3.12.1-test-none is not bundled');
  });
});
