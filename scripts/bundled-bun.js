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

/* global Buffer, process */

import fs from 'fs';
import path from 'path';

// First bytes of a program on each platform. A launcher script has none of them.
const PROGRAM_SIGNATURES = {
  win32: ['4d5a'], // PE
  linux: ['7f454c46'], // ELF
  darwin: ['cffaedfe', 'cafebabe'], // Mach-O, single and universal
};

/**
 * Check that a file is a real program and not a script named like one.
 */
export function isNativeExecutable(filePath, platform = process.platform) {
  const header = Buffer.alloc(4);
  const file = fs.openSync(filePath, 'r');
  try {
    fs.readSync(file, header, 0, header.length, 0);
  } finally {
    fs.closeSync(file);
  }
  return (PROGRAM_SIGNATURES[platform] ?? []).some((signature) =>
    header.toString('hex').startsWith(signature)
  );
}

/**
 * Get the bun program behind a path found on Windows.
 *
 * `npm install -g bun` puts launcher scripts (bun, bun.cmd, bun.ps1) in the
 * npm prefix and keeps bun.exe in node_modules. `where bun` finds the scripts.
 */
export function resolveBunProgram(foundPath, platform = process.platform) {
  if (platform !== 'win32' || /\.exe$/i.test(foundPath)) return foundPath;
  return path.win32.join(
    path.win32.dirname(foundPath),
    'node_modules',
    'bun',
    'bin',
    'bun.exe'
  );
}
