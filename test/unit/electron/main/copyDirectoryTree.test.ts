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
import {
  copyDirectoryTree,
  countDirectoryTreeEntries,
} from '../../../../electron/main/utils/copyDirectoryTree';

const isWindows = process.platform === 'win32';

type Entry =
  | { type: 'dir'; mode: number }
  | { type: 'file'; mode: number; content: string }
  | { type: 'link'; target: string };

/** Lists every entry under `root` with what a copy has to preserve. */
function snapshot(root: string): Record<string, Entry> {
  const entries: Record<string, Entry> = {};

  const walk = (dir: string) => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, dirent.name);
      const relative = path.relative(root, full).split(path.sep).join('/');
      const mode = fs.lstatSync(full).mode & 0o777;

      if (dirent.isSymbolicLink()) {
        entries[relative] = { type: 'link', target: fs.readlinkSync(full) };
      } else if (dirent.isDirectory()) {
        entries[relative] = { type: 'dir', mode };
        walk(full);
      } else {
        entries[relative] = {
          type: 'file',
          mode,
          content: fs.readFileSync(full).toString('base64'),
        };
      }
    }
  };

  walk(root);
  return entries;
}

function writeFile(root: string, relative: string, content: string | Buffer) {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

/** A small tree shaped like a Python venv: nested packages and launchers. */
function writeVenvLikeTree(root: string) {
  writeFile(root, 'pyvenv.cfg', 'home = /somewhere/python\n');
  writeFile(root, 'lib/site-packages/pkg/__init__.py', '');
  writeFile(root, 'lib/site-packages/pkg/core.py', 'VALUE = 1\n');
  writeFile(root, 'lib/site-packages/pkg/data/blob.bin', Buffer.alloc(70_000));
  writeFile(root, 'lib/site-packages/other/deep/er/mod.py', 'pass\n');
  fs.mkdirSync(path.join(root, 'include'), { recursive: true });
  const launcher = writeFile(root, 'bin/tool', '#!/bin/sh\nexit 0\n');

  if (!isWindows) {
    fs.chmodSync(launcher, 0o755);
    fs.chmodSync(path.join(root, 'lib/site-packages/pkg/core.py'), 0o444);
    fs.symlinkSync('tool', path.join(root, 'bin/tool3'));
    fs.symlinkSync('../lib/site-packages', path.join(root, 'bin/packages'));
    fs.symlinkSync('/nowhere/python3.11', path.join(root, 'bin/python'));
  }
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

describe('copyDirectoryTree', () => {
  let tmp: string;
  let src: string;
  let dest: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-copy-tree-'));
    src = path.join(tmp, 'src');
    dest = path.join(tmp, 'dest');
    fs.mkdirSync(src);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('copies files, empty directories, modes and symlinks', async () => {
    writeVenvLikeTree(src);

    await copyDirectoryTree(src, dest);

    const copied = snapshot(dest);
    expect(copied).toEqual(snapshot(src));
    expect(copied['include']).toMatchObject({ type: 'dir' });
    expect(copied['lib/site-packages/pkg/__init__.py']).toMatchObject({
      type: 'file',
      content: '',
    });
    if (!isWindows) {
      expect(copied['bin/tool']).toMatchObject({ mode: 0o755 });
      expect(copied['bin/tool3']).toEqual({ type: 'link', target: 'tool' });
      expect(copied['bin/python']).toEqual({
        type: 'link',
        target: '/nowhere/python3.11',
      });
    }
  });

  it('gives the same result as the fs.cpSync call it replaces', async () => {
    writeVenvLikeTree(src);
    const reference = path.join(tmp, 'reference');
    fs.cpSync(src, reference, { recursive: true, verbatimSymlinks: true });

    await copyDirectoryTree(src, dest);

    expect(snapshot(dest)).toEqual(snapshot(reference));
  });

  it('overwrites what is already at the destination', async () => {
    writeFile(src, 'lib/mod.py', 'new\n');
    writeFile(dest, 'lib/mod.py', 'old contents that are longer\n');
    writeFile(dest, 'lib/kept.py', 'kept\n');

    await copyDirectoryTree(src, dest);

    expect(fs.readFileSync(path.join(dest, 'lib/mod.py'), 'utf-8')).toBe(
      'new\n'
    );
    expect(fs.readFileSync(path.join(dest, 'lib/kept.py'), 'utf-8')).toBe(
      'kept\n'
    );
  });

  it('keeps the event loop running while it copies', async () => {
    for (let i = 0; i < 300; i += 1) {
      writeFile(src, `pkg${i % 20}/module${i}.py`, `VALUE = ${i}\n`);
    }

    // The copy this replaces: nothing else in the process runs until the
    // whole tree is copied. In the Electron main process that is a frozen
    // window that cannot take a click or a login callback.
    const blocking = countEventLoopTurns();
    fs.cpSync(src, path.join(tmp, 'blocking'), {
      recursive: true,
      verbatimSymlinks: true,
    });
    expect(blocking.stop()).toBe(0);

    const nonBlocking = countEventLoopTurns();
    await copyDirectoryTree(src, dest);
    expect(nonBlocking.stop()).toBeGreaterThan(10);

    expect(Object.keys(snapshot(dest))).toHaveLength(320);
  });

  it('never has more copies in flight than the limit', async () => {
    for (let i = 0; i < 60; i += 1) {
      writeFile(src, `pkg${i % 6}/module${i}.py`, `VALUE = ${i}\n`);
    }

    const copyFile = fs.promises.copyFile.bind(fs.promises);
    let inFlight = 0;
    let mostInFlight = 0;
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (...args) => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      try {
        await copyFile(...args);
      } finally {
        inFlight -= 1;
      }
    });

    await copyDirectoryTree(src, dest, 4);

    expect(fs.promises.copyFile).toHaveBeenCalledTimes(60);
    expect(mostInFlight).toBeGreaterThan(1);
    expect(mostInFlight).toBeLessThanOrEqual(4);
  });

  it('stops starting copies after one fails', async () => {
    for (let i = 0; i < 40; i += 1) {
      writeFile(src, `module${i}.py`, `VALUE = ${i}\n`);
    }
    const diskFull = Object.assign(new Error('ENOSPC: no space left'), {
      code: 'ENOSPC',
    });
    const copyFile = vi
      .spyOn(fs.promises, 'copyFile')
      .mockRejectedValue(diskFull);

    await expect(copyDirectoryTree(src, dest, 1)).rejects.toBe(diskFull);

    expect(copyFile).toHaveBeenCalledTimes(1);
  });

  it('counts the entries it copies and reports each one', async () => {
    writeVenvLikeTree(src);
    const copiedEntries = Object.values(snapshot(src)).filter(
      (entry) => entry.type !== 'dir'
    ).length;

    await expect(countDirectoryTreeEntries(src)).resolves.toBe(copiedEntries);

    const onEntryCopied = vi.fn();
    await copyDirectoryTree(src, dest, 4, onEntryCopied);
    expect(onEntryCopied).toHaveBeenCalledTimes(copiedEntries);
  });

  it('rejects when the source is missing or is not a directory', async () => {
    await expect(
      copyDirectoryTree(path.join(tmp, 'missing'), dest)
    ).rejects.toMatchObject({ code: 'ENOENT' });

    const file = writeFile(tmp, 'file.txt', 'not a directory');
    await expect(copyDirectoryTree(file, dest)).rejects.toThrow(
      'not a directory'
    );
    expect(fs.existsSync(dest)).toBe(false);
  });
});
