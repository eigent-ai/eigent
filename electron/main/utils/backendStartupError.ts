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

// Python ends a traceback with "package.module.SomeError: what went wrong".
const PYTHON_EXCEPTION_LINE =
  /^(?:[A-Za-z_][\w]*\.)*([A-Za-z_]\w*(?:Error|Exception)): (.+)$/;
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

/**
 * Return the last Python exception in a chunk of backend output, as
 * "SomeError: message" without its module path, or null if there is none.
 */
export function lastPythonException(output: string): string | null {
  let found: string | null = null;
  for (const rawLine of output.replace(ANSI_ESCAPE, '').split(/\r?\n/)) {
    const match = PYTHON_EXCEPTION_LINE.exec(rawLine.trim());
    if (match) {
      found = `${match[1]}: ${match[2]}`;
    }
  }
  return found;
}

/** The message shown when the backend exits before it is ready. */
export function backendExitMessage(
  code: number | null,
  lastException: string | null
): string {
  const base = `Backend exited prematurely with code ${code}`;
  return lastException ? `${base}: ${lastException}` : base;
}
