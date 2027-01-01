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
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const requireCjs = createRequire(import.meta.url);
const { default: afterPack } = requireCjs('../../../config/before-sign.cjs');

describe('packaging without dxcompiler.dll', () => {
  let appOutDir: string;

  beforeEach(() => {
    appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-pack-'));
    for (const name of ['dxcompiler.dll', 'd3dcompiler_47.dll', 'Eigent.exe']) {
      fs.writeFileSync(path.join(appOutDir, name), name);
    }
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(appOutDir, { recursive: true, force: true });
  });

  const pack = (electronPlatformName: string) =>
    afterPack({
      electronPlatformName,
      appOutDir,
      packager: { appInfo: { productName: 'Eigent' } },
    });

  it('removes only dxcompiler.dll from the Windows package', async () => {
    await pack('win32');

    expect(fs.readdirSync(appOutDir).sort()).toEqual([
      'Eigent.exe',
      'd3dcompiler_47.dll',
    ]);
  });

  it('does not stop the build when Electron no longer ships the file', async () => {
    await pack('win32');
    await expect(pack('win32')).resolves.toBeUndefined();
  });

  it.each(['darwin', 'linux'])('leaves %s packages alone', async (platform) => {
    await pack(platform);

    expect(fs.existsSync(path.join(appOutDir, 'dxcompiler.dll'))).toBe(true);
  });

  it('has Chromium compile WebGPU shaders without it on Windows', () => {
    // Without this switch, WebGPU pages find a GPU but cannot open a device.
    const main = fs.readFileSync(
      path.resolve(process.cwd(), 'electron/main/index.ts'),
      'utf-8'
    );
    expect(main).toMatch(
      /process\.platform === 'win32'\) \{\s*app\.commandLine\.appendSwitch\('disable-dawn-features', 'use_dxc'\)/
    );
  });
});
