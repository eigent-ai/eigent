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
import { gzipSync } from 'node:zlib';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractTarGz } from '../../../resources/scripts/extract-tar-gz.js';

describe('extractTarGz', () => {
  let dir: string;
  let archive: string;
  let out: string;

  // Laid out like the uv release: uv-<platform>/uv and uv-<platform>/uvx.
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-tar-gz-'));
    archive = path.join(dir, 'uv.tar.gz');
    out = path.join(dir, 'out');
    const release = path.join(dir, 'uv-test');
    fs.mkdirSync(release);
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(release, 'uv'), 'uv binary '.repeat(20_000));
    fs.writeFileSync(path.join(release, 'uvx'), 'uvx binary');
    const plain = path.join(dir, 'uv.tar');
    await tar.c({ file: plain, cwd: dir }, ['uv-test']);
    // Stored without compression, so a changed byte is still a valid stream
    // and only the checksum can tell.
    fs.writeFileSync(archive, gzipSync(fs.readFileSync(plain), { level: 0 }));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const extractUv = () =>
    extractTarGz(archive, {
      cwd: out,
      strip: 1,
      filter: (entry: string) => entry.endsWith('uv'),
    });

  it('extracts the files that pass the filter', async () => {
    await extractUv();

    expect(fs.readdirSync(out)).toEqual(['uv']);
    expect(fs.readFileSync(path.join(out, 'uv'), 'utf-8')).toBe(
      'uv binary '.repeat(20_000)
    );
  });

  it('writes nothing when a byte of the download changed', async () => {
    const bytes = fs.readFileSync(archive);
    const inUv = bytes.indexOf('uv binary ', 100_000);
    bytes[inUv] ^= 0xff;
    fs.writeFileSync(archive, bytes);

    await expect(extractUv()).rejects.toThrow('incorrect data check');
    expect(fs.readdirSync(out)).toEqual([]);
  });

  it('writes nothing when the download is cut off', async () => {
    fs.truncateSync(archive, 150_000);

    await expect(extractUv()).rejects.toThrow('unexpected end of file');
    expect(fs.readdirSync(out)).toEqual([]);
  });
});
