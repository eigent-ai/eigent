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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { precompileBundledPython } from '../../../config/precompile-python.cjs';

/** Stands in for a bundled Python: records its arguments, then exits. */
const FAKE_PYTHON = `#!/bin/sh
printf '%s\\n' "$0" "$@" '' >> "$(dirname "$0")/../../calls.txt"
exit "$(cat "$(dirname "$0")/exit-code")"
`;

const systemPython = spawnSync('python3', [
  '-I',
  '-c',
  'import sys; print(f"python{sys.version_info[0]}.{sys.version_info[1]}", sys.executable)',
]);
const [systemPythonName, systemPythonPath] =
  systemPython.status === 0
    ? systemPython.stdout.toString().trim().split(' ')
    : [];

// The hook only runs in macOS builds.
describe.skipIf(process.platform === 'win32')('precompileBundledPython', () => {
  let resources: string;

  const write = (relative: string, content = '') => {
    const full = path.join(resources, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
  };

  const shipFakePython = (name: string, exitCode = 0) => {
    const root = `prebuilt/uv_python/cpython-${name}.9-macos-aarch64-none`;
    fs.chmodSync(write(`${root}/bin/python${name}`, FAKE_PYTHON), 0o755);
    write(`${root}/bin/exit-code`, `${exitCode}`);
    write(`${root}/lib/python${name}/os.py`);
    return root;
  };

  const calls = () =>
    fs
      .readFileSync(path.join(resources, 'prebuilt/uv_python/calls.txt'))
      .toString()
      .trim()
      .split('\n\n')
      .map((call) => {
        const args = call.split('\n');
        return {
          python: path.basename(args[0]),
          dir: path.relative(resources, args.at(-1)!),
          args,
        };
      });

  beforeEach(() => {
    // The folder names the hook skips must only count inside the bundle.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-precompile-'));
    resources = path.join(root, 'tests', 'Resources');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(path.resolve(resources, '../..'), { recursive: true });
  });

  it('compiles each standard library, and the backend with its own Python', () => {
    const terminalPython = shipFakePython('3.10');
    const backendPython = shipFakePython('3.11');
    // A link uv keeps to the same Python must not be compiled again.
    fs.symlinkSync(
      path.basename(backendPython),
      path.join(resources, 'prebuilt/uv_python/cpython-3.11-macos-aarch64-none')
    );
    write('prebuilt/venv/lib/python3.11/site-packages/uvicorn.py');
    write('backend/main.py');

    precompileBundledPython(resources);

    expect(calls().map(({ python, dir }) => [python, dir])).toEqual([
      ['python3.10', `${terminalPython}/lib/python3.10`],
      ['python3.11', `${backendPython}/lib/python3.11`],
      ['python3.11', 'backend'],
    ]);
    // Caches checked by file time go stale when the app is copied.
    for (const { args } of calls()) {
      expect(args.join(' ')).toContain('--invalidation-mode checked-hash');
    }
  });

  it('fails the build when a file cannot be compiled', () => {
    shipFakePython('3.11', 1);

    expect(() => precompileBundledPython(resources)).toThrow(
      /Could not precompile .*python3\.11/
    );
  });

  it('fails the build when the Python is missing', () => {
    write('backend/main.py');
    fs.mkdirSync(path.join(resources, 'prebuilt'), { recursive: true });

    expect(() => precompileBundledPython(resources)).toThrow(
      /No bundled Python/
    );
  });

  it.skipIf(!systemPythonName)(
    'leaves a real Python nothing to write, except for the skipped folders',
    () => {
      const root = 'prebuilt/uv_python/cpython-test';
      const lib = `${root}/lib/${systemPythonName}`;
      const python = write(`${root}/bin/${systemPythonName}`);
      fs.rmSync(python);
      fs.symlinkSync(systemPythonPath, python);
      write(`${lib}/json/decoder.py`);
      write(`${lib}/json/tests/broken.py`, 'not python(');
      write(`${lib}/site-packages/pip/main.py`);
      write(`prebuilt/venv/lib/${systemPythonName}/site-packages/a.py`);
      const mainPath = write('backend/main.py', 'import app.pip\n');
      write('backend/app/pip/__init__.py');
      write('backend/tests/test_main.py');

      precompileBundledPython(resources);
      // Copying an app changes file times.
      fs.utimesSync(mainPath, 1, 1);

      const readCaches = () =>
        Object.fromEntries(
          fs
            .readdirSync(resources, { recursive: true, encoding: 'utf-8' })
            .filter((file) => file.endsWith('.pyc'))
            .map((file) => [
              path.dirname(path.dirname(file)),
              fs.readFileSync(path.join(resources, file), 'hex'),
            ])
        );
      const shipped = readCaches();
      expect(Object.keys(shipped).sort()).toEqual([
        'backend',
        'backend/app/pip',
        `${lib}/json`,
      ]);

      const run = spawnSync(python, ['-c', 'import main'], {
        cwd: path.join(resources, 'backend'),
        env: {},
      });
      expect(run.stderr.toString()).toBe('');
      expect(readCaches()).toEqual(shipped);
    }
  );
});
