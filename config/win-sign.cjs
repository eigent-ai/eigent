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

/**
 * electron-builder Windows signing hook (`win.sign` in electron-builder.json).
 *
 * electron-builder calls it for every file it signs on Windows: Eigent.exe,
 * the .exe files in app.asar.unpacked, the NSIS uninstaller and the installer.
 * The installer is signed before its blockmap and latest.yml checksum are
 * computed, so the update feed matches the signed file.
 *
 * Signing uses Azure Artifact Signing through SignTool's /dlib plugin. The
 * release pipeline that signs builds provides:
 *   WIN_SIGNTOOL_PATH       signtool.exe (x64, from a current Windows SDK)
 *   WIN_SIGN_DLIB_PATH      Azure.CodeSigning.Dlib.dll (x64, from the
 *                           Microsoft.ArtifactSigning.Client NuGet package)
 *   WIN_SIGN_METADATA_PATH  metadata.json with Endpoint,
 *                           CodeSigningAccountName and CertificateProfileName
 * The dlib signs in through DefaultAzureCredential, for example with
 * AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET.
 *
 * Without those paths the build stays unsigned, which is the default for
 * local and open-source builds, unless WIN_SIGNING_REQUIRED=true, which turns
 * a missing setup into a build error.
 */

const { execFile } = require('node:child_process');
const fs = require('node:fs');

const TIMESTAMP_URL = 'http://timestamp.acs.microsoft.com';
const SIGN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;

function readSigningSettings(env = process.env) {
  const signtoolPath = env.WIN_SIGNTOOL_PATH || '';
  const dlibPath = env.WIN_SIGN_DLIB_PATH || '';
  const metadataPath = env.WIN_SIGN_METADATA_PATH || '';
  return {
    configured: Boolean(signtoolPath && dlibPath && metadataPath),
    required: env.WIN_SIGNING_REQUIRED === 'true',
    signtoolPath,
    dlibPath,
    metadataPath,
  };
}

function signtoolArguments(settings, filePath) {
  return [
    'sign',
    '/v',
    '/fd',
    'SHA256',
    '/tr',
    TIMESTAMP_URL,
    '/td',
    'SHA256',
    '/dlib',
    settings.dlibPath,
    '/dmdf',
    settings.metadataPath,
    filePath,
  ];
}

function runSigntool(command, args) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: SIGN_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createSigner({
  env = process.env,
  run = runSigntool,
  exists = fs.existsSync,
  log = console,
  retryDelayMs = 5000,
} = {}) {
  let warnedUnsigned = false;

  return async function signWindowsFile(configuration) {
    // Artifact Signing issues SHA-256 signatures only. electron-builder asks
    // for a SHA-1 pass too unless win.signingHashAlgorithms is ["sha256"].
    if (configuration.hash && configuration.hash !== 'sha256') {
      return;
    }

    const settings = readSigningSettings(env);
    if (!settings.configured) {
      if (settings.required) {
        throw new Error(
          'Windows signing is required (WIN_SIGNING_REQUIRED=true) but ' +
            'WIN_SIGNTOOL_PATH, WIN_SIGN_DLIB_PATH or WIN_SIGN_METADATA_PATH ' +
            'is not set.'
        );
      }
      if (!warnedUnsigned) {
        warnedUnsigned = true;
        log.warn(
          '[win-sign] Azure Artifact Signing is not configured; Windows files stay unsigned.'
        );
      }
      return;
    }

    for (const [name, value] of [
      ['WIN_SIGNTOOL_PATH', settings.signtoolPath],
      ['WIN_SIGN_DLIB_PATH', settings.dlibPath],
      ['WIN_SIGN_METADATA_PATH', settings.metadataPath],
    ]) {
      if (!exists(value)) {
        throw new Error(
          `[win-sign] ${name} points to a missing file: ${value}`
        );
      }
    }

    const args = signtoolArguments(settings, configuration.path);
    for (let attempt = 1; ; attempt += 1) {
      log.log(
        `[win-sign] signing ${configuration.path} (attempt ${attempt}/${MAX_ATTEMPTS})`
      );
      try {
        await run(settings.signtoolPath, args);
        return;
      } catch (error) {
        const output = [error.stdout, error.stderr]
          .filter(Boolean)
          .join('\n')
          .trim();
        if (attempt >= MAX_ATTEMPTS) {
          throw new Error(
            `[win-sign] signtool failed for ${configuration.path}: ${error.message}` +
              (output ? `\n${output}` : '')
          );
        }
        log.warn(
          `[win-sign] signtool failed (${error.message}); retrying.` +
            (output ? `\n${output}` : '')
        );
        await wait(retryDelayMs * attempt);
      }
    }
  };
}

// electron-builder resolves the `sign` export of this module.
exports.sign = createSigner();
exports.createSigner = createSigner;
exports.readSigningSettings = readSigningSettings;
exports.signtoolArguments = signtoolArguments;
exports.TIMESTAMP_URL = TIMESTAMP_URL;
