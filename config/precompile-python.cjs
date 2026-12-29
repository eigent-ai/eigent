const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/**
 * Python writes a __pycache__ folder next to every module it imports. The
 * packaged backend and its Python run from inside the app bundle, so the first
 * launch added hundreds of files to a bundle that was already signed. That
 * breaks the macOS signature, and the keychain can then stop recognising Eigent
 * and ask for the password again.
 *
 * Shipping the caches leaves Python nothing to write. Environment variables are
 * no replacement: PYTHONDONTWRITEBYTECODE would also stop the caches in
 * ~/.eigent/venvs, which make every later start faster, and neither the `eigent`
 * launcher (`python -I`) nor agent terminals pass PYTHON* variables on.
 */

// Never imported by the app. Several test files are invalid Python on purpose.
const SKIPPED_IN_STDLIB = ['test', 'tests', 'idlelib', 'turtledemo'];
const SKIPPED_IN_BACKEND = ['tests', 'benchmark'];
// Python only imports pip from here for `<bundled python> -m pip`. The app
// runs uv, or the pip in a venv.
const SKIPPED_PACKAGES = ['pip'];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

/** The bundled Pythons, each with its executable and standard library. */
function findBundledPythons(resourcesPath) {
  const uvPythonDir = path.join(resourcesPath, 'prebuilt', 'uv_python');
  if (!fs.existsSync(uvPythonDir)) return [];

  const pythons = [];
  // uv also keeps links such as cpython-3.11-macos-... to the same folders.
  for (const entry of fs.readdirSync(uvPythonDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('cpython-')) continue;
    const root = path.join(uvPythonDir, entry.name);
    const libDir = path.join(root, 'lib');
    if (!fs.existsSync(libDir)) continue;
    for (const name of fs.readdirSync(libDir)) {
      if (!/^python3\.\d+$/.test(name)) continue;
      const executable = path.join(root, 'bin', name);
      if (fs.existsSync(executable)) {
        pythons.push({ name, executable, stdlib: path.join(libDir, name) });
      }
    }
  }
  return pythons;
}

/** Name of the Python the backend venv was built with, such as python3.11. */
function findBackendPythonName(resourcesPath) {
  const libDir = path.join(resourcesPath, 'prebuilt', 'venv', 'lib');
  if (!fs.existsSync(libDir)) return undefined;
  return fs.readdirSync(libDir).find((name) => /^python3\.\d+$/.test(name));
}

/**
 * Compiles every module under `dir`, except the folders matched by `skipped`,
 * a Python regular expression for paths relative to `dir`.
 */
function compileDirectory(python, dir, skipped, resourcesPath) {
  const result = spawnSync(
    python.executable,
    [
      // Ignore the environment of the build machine.
      '-I',
      // compileall must not leave caches of its own imports behind: they would
      // be checked by file time, and file times change when the app is copied.
      '-B',
      '-m',
      'compileall',
      '-q',
      '-f',
      // Checked by content, so a new file time never makes Python rewrite them.
      '--invalidation-mode',
      'checked-hash',
      // Keep the path of the build machine out of the caches.
      '-s',
      resourcesPath,
      '-x',
      `^${escapeRegExp(dir)}/${skipped}/`,
      dir,
    ],
    { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `Could not precompile ${dir} with ${python.executable}: ` +
        (result.error?.message ||
          `${result.stdout}${result.stderr}`.trim() ||
          `exit code ${result.status}`)
    );
  }
}

/**
 * Adds the __pycache__ folders for the backend and for the bundled Pythons.
 * Throws when that fails: the build would look fine, and every user's first
 * launch would break the signature.
 */
function precompileBundledPython(resourcesPath) {
  const pythons = findBundledPythons(resourcesPath);
  if (pythons.length === 0) {
    throw new Error(`No bundled Python found in ${resourcesPath}`);
  }

  const stdlibSkipped = `((.*/)?(${SKIPPED_IN_STDLIB.join('|')})|site-packages/(${SKIPPED_PACKAGES.join('|')}))`;
  for (const python of pythons) {
    compileDirectory(python, python.stdlib, stdlibSkipped, resourcesPath);
    console.log(`✅ Precompiled the standard library of ${python.name}`);
  }

  const backendDir = path.join(resourcesPath, 'backend');
  if (!fs.existsSync(backendDir)) return;
  const backendPythonName = findBackendPythonName(resourcesPath);
  const backendPython = pythons.find(({ name }) => name === backendPythonName);
  if (!backendPython) {
    throw new Error(
      `No bundled Python for the backend (${backendPythonName ?? 'unknown version'})`
    );
  }
  const backendSkipped = `(${SKIPPED_IN_BACKEND.join('|')})`;
  compileDirectory(backendPython, backendDir, backendSkipped, resourcesPath);
  console.log(`✅ Precompiled the backend with ${backendPython.name}`);
}

module.exports = { precompileBundledPython };
