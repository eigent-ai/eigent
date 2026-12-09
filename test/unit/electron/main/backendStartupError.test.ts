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

import { describe, expect, it } from 'vitest';
import {
  backendExitMessage,
  lastPythonException,
} from '../../../../electron/main/utils/backendStartupError';

// The tail of the uvicorn output from a Windows 1.0.10 start that exited with
// code 3, colour codes included.
const UVICORN_STARTUP_FAILURE = [
  '\u001b[31mERROR\u001b[0m:    Traceback (most recent call last):',
  '  File "C:\\backend\\app\\run_journal\\store.py", line 21366, in _migrate',
  '    raise UnsupportedSchemaVersionError(',
  'app.run_journal.store.UnsupportedSchemaVersionError: RunJournal schema 44 is newer than supported version 43',
  '\u001b[31mERROR\u001b[0m:    Application startup failed. Exiting.',
].join('\r\n');

describe('lastPythonException', () => {
  it('names the exception that stopped uvicorn', () => {
    expect(lastPythonException(UVICORN_STARTUP_FAILURE)).toBe(
      'UnsupportedSchemaVersionError: RunJournal schema 44 is newer than supported version 43'
    );
  });

  it('keeps the last exception when a traceback chains several', () => {
    const chained = [
      'KeyError: missing',
      'During handling of the above exception, another exception occurred:',
      'builtins.RuntimeError: could not start',
    ].join('\n');

    expect(lastPythonException(chained)).toBe('RuntimeError: could not start');
  });

  it('ignores log lines that only mention an error', () => {
    expect(
      lastPythonException(
        '2026-12-09 05:28:29,401 - main - INFO - Error handlers registered\n' +
          '\u001b[31mERROR\u001b[0m:    Application startup failed. Exiting.'
      )
    ).toBeNull();
  });
});

describe('backendExitMessage', () => {
  it('adds the exception to the exit code', () => {
    expect(
      backendExitMessage(3, 'UnsupportedSchemaVersionError: schema 44')
    ).toBe(
      'Backend exited prematurely with code 3: UnsupportedSchemaVersionError: schema 44'
    );
  });

  it('keeps the old message when the backend printed no exception', () => {
    expect(backendExitMessage(1, null)).toBe(
      'Backend exited prematurely with code 1'
    );
  });
});
