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

/* global console */

import fs from 'fs';
import path from 'path';

/**
 * Recursively copy directory, replacing symlinks with what they point to.
 * `skip` applies to the entries of `src` itself, not to nested directories.
 */
function copyDirRecursiveSync(src, dest, skip = () => false) {
  if (!fs.existsSync(src)) {
    return;
  }

  // Create destination directory
  fs.mkdirSync(dest, { recursive: true });

  // Get all files and directories
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    if (skip(entry)) continue;

    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirRecursiveSync(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      try {
        const realPath = fs.realpathSync(srcPath);
        const realStat = fs.statSync(realPath);
        if (realStat.isDirectory()) {
          copyDirRecursiveSync(realPath, destPath);
        } else {
          fs.copyFileSync(realPath, destPath);
        }
      } catch (err) {
        console.error(`Error copying file: ${err}`);
        // If symlink target doesn't exist, skip it
        console.log(`   Skipping broken symlink: ${srcPath}`);
      }
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Copy the Python versions that uv installed, one real folder per version.
 *
 * uv 0.10 and newer adds a link (a junction on Windows) for each minor version
 * next to the full one: cpython-3.10-<platform> -> cpython-3.10.19-<platform>.
 * The target is copied under its own name, so following the link as well would
 * bundle the same Python twice.
 */
export function copyPythonInstalls(src, dest) {
  const root = fs.realpathSync(src);

  copyDirRecursiveSync(src, dest, (entry) => {
    if (!entry.isSymbolicLink()) return false;
    try {
      const target = fs.realpathSync(path.join(src, entry.name));
      return path.dirname(target) === root;
    } catch {
      return false; // Broken link: let the copy report it
    }
  });
}

/**
 * Resolve the `home` of a venv to the folder that copyPythonInstalls keeps.
 * uv writes the minor version link there when a venv asks for "3.10" rather
 * than for an exact version.
 */
export function resolvePythonHome(home) {
  try {
    return fs.realpathSync(home);
  } catch {
    return home; // Already a placeholder, or no longer on disk
  }
}
