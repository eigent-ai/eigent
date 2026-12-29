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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isNativeExecutable,
  resolveBunProgram,
} from '../../../scripts/bundled-bun.js';

const root = process.cwd();

// The start of the launcher script that npm writes on Windows, which 1.0.13
// and 1.0.14 shipped as bun.exe.
const NPM_LAUNCHER = `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")

exec "$basedir/node_modules/bun/bin/bun.exe"   "$@"
`;

// What the npm package has in place of bun until its postinstall step ran.
const NPM_PLACEHOLDER = `echo "Error: Bun's postinstall script was not run." >&2
exit 1
`;

describe('bundled bun', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-bun-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeFile(content: string | Buffer) {
    const file = path.join(dir, 'bun.exe');
    fs.writeFileSync(file, content);
    return file;
  }

  it.each([
    ['win32', '4d5a9000'],
    ['linux', '7f454c46'],
    ['darwin', 'cffaedfe'],
    ['darwin', 'cafebabe'],
  ])('accepts a %s program starting with %s', (platform, header) => {
    const file = writeFile(Buffer.from(`${header}00000000`, 'hex'));

    expect(isNativeExecutable(file, platform)).toBe(true);
  });

  it.each(['win32', 'linux', 'darwin'])(
    'rejects scripts, placeholders and empty files on %s',
    (platform) => {
      for (const content of [NPM_LAUNCHER, NPM_PLACEHOLDER, '']) {
        expect(isNativeExecutable(writeFile(content), platform)).toBe(false);
      }
    }
  );

  it('rejects a program made for another platform', () => {
    const file = writeFile(Buffer.from('7f454c4600000000', 'hex'));

    expect(isNativeExecutable(file, 'win32')).toBe(false);
  });

  it.each(['bun', 'bun.cmd', 'bun.ps1'])(
    'finds the program behind the npm launcher %s on Windows',
    (launcher) => {
      expect(resolveBunProgram(`C:\\npm\\prefix\\${launcher}`, 'win32')).toBe(
        'C:\\npm\\prefix\\node_modules\\bun\\bin\\bun.exe'
      );
    }
  );

  it('keeps a path that already names the program', () => {
    expect(resolveBunProgram('C:\\bun\\BUN.EXE', 'win32')).toBe(
      'C:\\bun\\BUN.EXE'
    );
    expect(resolveBunProgram('/usr/local/bin/bun', 'linux')).toBe(
      '/usr/local/bin/bun'
    );
  });

  it('uses one bun version in the build, the workflows and the app', () => {
    const versionIn = (file: string, pattern: RegExp) =>
      fs.readFileSync(path.join(root, file), 'utf-8').match(pattern)?.[1];
    const bundled = versionIn(
      'scripts/preinstall-deps.js',
      /^const BUN_VERSION = '([\d.]+)'/m
    );

    expect(bundled).toBeDefined();
    expect(
      versionIn(
        'resources/scripts/install-bun.js',
        /^const DEFAULT_BUN_VERSION = '([\d.]+)'/m
      )
    ).toBe(bundled);
    for (const workflow of [
      'build',
      'build-view',
      'pre-build',
      'pre-build-view',
    ]) {
      expect(
        versionIn(
          `.github/workflows/${workflow}.yml`,
          /npm install -g bun@([\d.]+)/
        ),
        workflow
      ).toBe(bundled);
    }
  });
});
