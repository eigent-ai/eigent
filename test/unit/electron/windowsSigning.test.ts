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

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import builderConfig from '../../../electron-builder.json';

const repository = path.resolve(__dirname, '../../..');
const requireFromTest = createRequire(__filename);
const winSign = requireFromTest(
  path.join(repository, 'config/win-sign.cjs')
) as {
  sign: (configuration: { path: string; hash?: string }) => Promise<void>;
  createSigner: (
    options?: Record<string, unknown>
  ) => (configuration: { path: string; hash?: string }) => Promise<void>;
  TIMESTAMP_URL: string;
};

const configuredEnv = {
  WIN_SIGNTOOL_PATH: 'C:\\tools\\signtool.exe',
  WIN_SIGN_DLIB_PATH: 'C:\\tools\\Azure.CodeSigning.Dlib.dll',
  WIN_SIGN_METADATA_PATH: 'C:\\tools\\metadata.json',
};

function quietLog() {
  return { log: vi.fn(), warn: vi.fn() };
}

describe('Windows signing hook', () => {
  it('is wired into electron-builder for SHA-256 only', () => {
    expect(builderConfig.win.sign).toBe('./config/win-sign.cjs');
    expect(builderConfig.win.signingHashAlgorithms).toEqual(['sha256']);
    expect(typeof winSign.sign).toBe('function');
  });

  it('leaves files unsigned and warns once when signing is not set up', async () => {
    const run = vi.fn();
    const log = quietLog();
    const sign = winSign.createSigner({ env: {}, run, log });

    await sign({ path: 'Eigent.exe', hash: 'sha256' });
    await sign({ path: 'Eigent.Setup.1.0.12.exe', hash: 'sha256' });

    expect(run).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('fails the build when signing is required but not set up', async () => {
    const sign = winSign.createSigner({
      env: { WIN_SIGNING_REQUIRED: 'true' },
      run: vi.fn(),
      log: quietLog(),
    });

    await expect(sign({ path: 'Eigent.exe', hash: 'sha256' })).rejects.toThrow(
      /WIN_SIGNING_REQUIRED=true/
    );
  });

  it('fails when a configured tool path is missing', async () => {
    const sign = winSign.createSigner({
      env: configuredEnv,
      run: vi.fn(),
      exists: (file: string) => !file.endsWith('metadata.json'),
      log: quietLog(),
    });

    await expect(sign({ path: 'Eigent.exe', hash: 'sha256' })).rejects.toThrow(
      /WIN_SIGN_METADATA_PATH points to a missing file/
    );
  });

  it('signs with SignTool and the Artifact Signing dlib, timestamped', async () => {
    const run = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
    const sign = winSign.createSigner({
      env: configuredEnv,
      run,
      exists: () => true,
      log: quietLog(),
    });

    await sign({
      path: 'C:\\release\\Eigent.Setup.1.0.12.exe',
      hash: 'sha256',
    });

    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(configuredEnv.WIN_SIGNTOOL_PATH, [
      'sign',
      '/v',
      '/fd',
      'SHA256',
      '/tr',
      winSign.TIMESTAMP_URL,
      '/td',
      'SHA256',
      '/dlib',
      configuredEnv.WIN_SIGN_DLIB_PATH,
      '/dmdf',
      configuredEnv.WIN_SIGN_METADATA_PATH,
      'C:\\release\\Eigent.Setup.1.0.12.exe',
    ]);
  });

  it('skips the SHA-1 pass that Artifact Signing cannot produce', async () => {
    const run = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
    const sign = winSign.createSigner({
      env: configuredEnv,
      run,
      exists: () => true,
      log: quietLog(),
    });

    await sign({ path: 'Eigent.exe', hash: 'sha1' });

    expect(run).not.toHaveBeenCalled();
  });

  it('retries a failed signature and then succeeds', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('timestamp server busy'), { stderr: 'busy' })
      )
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    const sign = winSign.createSigner({
      env: configuredEnv,
      run,
      exists: () => true,
      log: quietLog(),
      retryDelayMs: 0,
    });

    await sign({ path: 'Eigent.exe', hash: 'sha256' });

    expect(run).toHaveBeenCalledTimes(2);
  });

  it('fails the build after three failed attempts, with SignTool output', async () => {
    const run = vi.fn().mockRejectedValue(
      Object.assign(new Error('Command failed'), {
        stderr: 'SignTool Error: 403 Forbidden',
      })
    );
    const sign = winSign.createSigner({
      env: configuredEnv,
      run,
      exists: () => true,
      log: quietLog(),
      retryDelayMs: 0,
    });

    await expect(sign({ path: 'Eigent.exe', hash: 'sha256' })).rejects.toThrow(
      /403 Forbidden/
    );
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe('Windows signing in release workflows', () => {
  for (const workflow of ['build.yml', 'pre-build.yml']) {
    it(`${workflow} prepares, signs and verifies Windows builds`, () => {
      const text = readFileSync(
        path.join(repository, '.github/workflows', workflow),
        'utf8'
      );

      expect(text).not.toContain('Windows without signing');
      expect(text).toContain(
        'run: ./scripts/windows-signing/prepare-artifact-signing.ps1'
      );
      expect(text).toContain(
        'run: ./scripts/windows-signing/verify-signatures.ps1 -ReleaseDir release'
      );
      expect(text).toContain(
        'AZURE_CLIENT_SECRET: ${{ secrets.ARTIFACT_SIGNING_CLIENT_SECRET }}'
      );
      expect(text).toContain(
        "WIN_SIGNING_REQUIRED: ${{ vars.ARTIFACT_SIGNING_ACCOUNT_NAME != '' }}"
      );
    });
  }
});
