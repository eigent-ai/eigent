#!/usr/bin/env node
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

/* global console, process, fetch, AbortSignal, setTimeout, clearTimeout */

/**
 * Checks that running the packaged app leaves its bundle as it was signed.
 *
 *   node scripts/verify-bundle-unchanged.js release/mac-arm64/Eigent.app
 *
 * macOS ties a keychain item to the signature of the app that made it. When the
 * app adds or changes a file inside its own bundle, the signature is no longer
 * valid and macOS can keep asking the user for the keychain password.
 *
 * This starts the backend and the bundled Pythons from the bundle, as a first
 * launch does, with an empty home folder. It then lists every file that changed
 * and, on macOS, checks the signature. It does not open the window.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const BACKEND_START_TIMEOUT_MS = 5 * 60 * 1000;
const BACKEND_STOP_TIMEOUT_MS = 60 * 1000;
const MAX_LISTED_FILES = 40;

// Imports the whole standard library, as agent code may. Left out: modules the
// app does not ship caches for, and two that open a browser or print a poem.
const IMPORT_STDLIB = `
import importlib, sys, warnings
warnings.simplefilter("ignore")
skipped = {"antigravity", "this", "idlelib", "turtledemo", "test"}
for name in sorted(sys.stdlib_module_names - skipped):
    try:
        importlib.import_module(name)
    except ImportError:
        pass
`;

function snapshot(root) {
  const files = new Map();
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else {
        const stat = fs.lstatSync(full);
        const content = entry.isSymbolicLink()
          ? fs.readlinkSync(full)
          : `${stat.size}:${stat.mtimeMs}`;
        files.set(path.relative(root, full), content);
      }
    }
  };
  visit(root);
  return files;
}

function compareSnapshots(before, after) {
  const changes = [];
  for (const [file, content] of after) {
    if (!before.has(file)) changes.push(`added    ${file}`);
    else if (before.get(file) !== content) changes.push(`modified ${file}`);
  }
  for (const file of before.keys()) {
    if (!after.has(file)) changes.push(`removed  ${file}`);
  }
  return changes;
}

function codesign(...args) {
  const result = spawnSync('codesign', args, {
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    ok: result.status === 0,
    output: `${result.stdout}${result.stderr}`.trim(),
  };
}

/** A build without a certificate, as in a fork, is unsigned or ad hoc. */
function hasCertificate(appPath) {
  return codesign('-d', '--verbose=2', appPath).output.includes('Authority=');
}

function assertValidSignature(appPath, when) {
  const { ok, output } = codesign(
    '--verify',
    '--deep',
    '--strict',
    '--verbose=2',
    appPath
  );
  if (!ok) throw new Error(`The signature is invalid ${when}:\n${output}`);
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Copies the backend venv out of the bundle, as the app does. */
function copyBackendVenv(prebuilt, home) {
  const venv = path.join(home, '.eigent', 'venvs', 'backend');
  fs.cpSync(path.join(prebuilt, 'venv'), venv, {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });

  const configPath = path.join(venv, 'pyvenv.cfg');
  const config = fs
    .readFileSync(configPath, 'utf-8')
    .replaceAll('{{PREBUILT_PYTHON_DIR}}', path.join(prebuilt, 'uv_python'));
  fs.writeFileSync(configPath, config);

  const pythonHome = config.match(/^home\s*=\s*(.+)$/m)?.[1].trim();
  if (!pythonHome) throw new Error(`No Python home in ${configPath}`);
  const python = path.join(venv, 'bin', 'python');
  fs.rmSync(python, { force: true });
  fs.symlinkSync(path.join(pythonHome, 'python3'), python);
  return python;
}

async function waitUntilHealthy(port, backend) {
  const deadline = Date.now() + BACKEND_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (backend.exitCode !== null || backend.signalCode !== null) {
      throw new Error('The backend stopped while it was starting');
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('The backend did not start in time');
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(
    () => child.kill('SIGKILL'),
    BACKEND_STOP_TIMEOUT_MS
  );
  await exited;
  clearTimeout(timer);
}

/** Starts the backend, returns what `whileRunning` returns, and stops it. */
async function runBackend(python, resources, env, whileRunning) {
  const port = await findFreePort();
  const logPath = path.join(env.HOME, 'backend.log');
  const logFile = fs.openSync(logPath, 'w');
  const backend = spawn(
    python,
    ['-m', 'uvicorn', 'main:api', '--port', `${port}`, '--loop', 'asyncio'],
    {
      cwd: path.join(resources, 'backend'),
      env,
      stdio: ['ignore', logFile, logFile],
    }
  );
  const failedToSpawn = new Promise((_resolve, reject) =>
    backend.once('error', reject)
  );
  try {
    await Promise.race([waitUntilHealthy(port, backend), failedToSpawn]);
    return whileRunning();
  } catch (error) {
    const lines = fs.readFileSync(logPath, 'utf-8').trimEnd().split('\n');
    console.error(lines.slice(-60).join('\n'));
    throw error;
  } finally {
    if (backend.pid) await stop(backend);
    fs.closeSync(logFile);
  }
}

function importStandardLibraries(prebuilt, env) {
  const uvPython = path.join(prebuilt, 'uv_python');
  for (const entry of fs.readdirSync(uvPython, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('cpython-')) continue;
    const python = path.join(uvPython, entry.name, 'bin', 'python3');
    const result = spawnSync(python, ['-c', IMPORT_STDLIB], {
      cwd: env.HOME,
      env,
      encoding: 'utf-8',
      timeout: 2 * 60 * 1000,
    });
    if (result.error || result.status !== 0) {
      throw new Error(
        `${entry.name} failed: ${result.error?.message ?? result.stderr}`
      );
    }
    console.log(`✅ Ran ${entry.name}`);
  }
}

async function main() {
  const appPath = process.argv[2] && path.resolve(process.argv[2]);
  const resources = appPath && path.join(appPath, 'Contents', 'Resources');
  if (!resources || !fs.existsSync(path.join(resources, 'prebuilt'))) {
    throw new Error('Usage: verify-bundle-unchanged.js <path to Eigent.app>');
  }
  const prebuilt = path.join(resources, 'prebuilt');

  const isSigned = process.platform === 'darwin' && hasCertificate(appPath);
  if (isSigned) {
    assertValidSignature(appPath, 'before the first launch');
  } else {
    console.warn('⚠️  Not signed: only comparing the files.');
  }

  const before = snapshot(resources);
  const changes = new Set();
  const collectChanges = () => {
    for (const change of compareSnapshots(before, snapshot(resources))) {
      changes.add(change);
    }
  };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-first-launch-'));
  try {
    const env = {
      HOME: home,
      PATH: process.env.PATH,
      TMPDIR: os.tmpdir(),
      LANG: 'en_US.UTF-8',
      EIGENT_RUNTIME: 'electron',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
    };
    console.log(`Starting the backend from ${resources} ...`);
    const python = copyBackendVenv(prebuilt, home);
    // Also look while it runs: a file it removes on exit breaks the signature
    // for as long as the app is open.
    await runBackend(python, resources, env, collectChanges);
    console.log('✅ The backend started and stopped');
    importStandardLibraries(prebuilt, env);
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }

  collectChanges();
  if (changes.size > 0) {
    console.error(
      `❌ Running the app changed ${changes.size} files in its bundle:`
    );
    for (const change of [...changes].sort().slice(0, MAX_LISTED_FILES)) {
      console.error(`   ${change}`);
    }
    throw new Error('This breaks the macOS signature of the installed app');
  }
  console.log(`✅ All ${before.size} files in the bundle are unchanged`);

  if (isSigned) {
    assertValidSignature(appPath, 'after the first launch');
    console.log('✅ The signature is still valid');
  }
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exit(1);
});
