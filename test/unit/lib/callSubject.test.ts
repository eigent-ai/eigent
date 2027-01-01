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

import {
  callDescription,
  callSubject,
  runsInlinePython,
} from '@/lib/projector/chat/presentation';
import { describe, expect, it } from 'vitest';

describe('callSubject', () => {
  it('keeps plain request text and strips known prefixes', () => {
    expect(callSubject({ actionKind: 'command', input: '$ npm test' })).toBe(
      'npm test'
    );
    expect(
      callSubject({ actionKind: 'search', input: 'query: Eigent timeline' })
    ).toBe('Eigent timeline');
  });

  it('reads the named field from JSON requests', () => {
    expect(
      callSubject({
        actionKind: 'search',
        input: '{"query":"Eigent timeline","limit":5}',
      })
    ).toBe('Eigent timeline');
    expect(
      callSubject({ actionKind: 'browse', input: '{"url":"https://a.test"}' })
    ).toBe('https://a.test');
    expect(
      callSubject({ actionKind: 'plan', input: '{"todo":"one"}' })
    ).toBeNull();
  });

  it('reads toolkit argument text without showing the raw arguments', () => {
    expect(
      callSubject({
        actionKind: 'command',
        input: "command='npm test', timeout=30",
      })
    ).toBe('npm test');
    expect(
      callSubject({
        actionKind: 'search',
        input: 'query="it\'s new", num_results=5',
      })
    ).toBe("it's new");
    expect(
      callSubject({ actionKind: 'inspect', input: "'src/index.ts'" })
    ).toBe('src/index.ts');
    expect(
      callSubject({
        actionKind: 'command',
        input: "cwd='/tmp', env={'A': '1'}",
      })
    ).toBeNull();
  });

  it('never promotes credential-like or multi-line text', () => {
    expect(
      callSubject({
        actionKind: 'command',
        input: "command='export API_KEY=x'",
      })
    ).toBeNull();
    expect(
      callSubject({ actionKind: 'command', input: "command='a\\nb'" })
    ).toBeNull();
  });

  it('puts a typed command with line breaks on one line', () => {
    expect(
      callSubject({
        actionKind: 'command',
        input: 'Command: cd site\n  npm test',
      })
    ).toBe('cd site npm test');
  });

  it('keeps redacted parameter-key summaries out of collapsed row subjects', () => {
    const summary = 'Parameters: file paths';
    expect(callSubject({ actionKind: 'inspect', input: summary })).toBeNull();
    expect(callDescription({ detail: summary })).toBeNull();
  });
});

describe('runsInlinePython', () => {
  const inline = (command: string) =>
    runsInlinePython({ actionKind: 'command', input: `Command: ${command}` });

  it.each([
    `python3 -c "print('hi')"`,
    "python -u -c 'print(1)'",
    "python3 - <<'PY'\nprint(1)\nPY",
    'python3 <<EOF\nprint(1)\nEOF',
    `cd "My reports" && MPLBACKEND=Agg python3.11 -c "print(1)"`,
    `…/venv/bin/python -c "print(1)"`,
    `"C:\\Program Files\\Python\\python.exe" -c "print(1)"`,
    'py -3 -c "print(1)"',
  ])('recognizes %s', (command) => {
    expect(inline(command)).toBe(true);
  });

  it.each([
    'python3 report.py',
    'python3 report.py -c config.toml',
    'python3 -m pip install pillow',
    'python3 --version',
    'cat > notes.py <<EOF\npython3 -c "x"\nEOF',
    'ls -la && python3 -c "print(1)"',
  ])('leaves %s as a command', (command) => {
    expect(inline(command)).toBe(false);
  });

  it('reads the request formats of older records', () => {
    expect(
      runsInlinePython({
        actionKind: 'command',
        input: 'command=\'python3 -c "print(1)"\', timeout=30',
      })
    ).toBe(true);
    expect(
      runsInlinePython({ actionKind: 'search', input: 'python -c "x"' })
    ).toBe(false);
  });
});

describe('callDescription', () => {
  it.each([
    'Outcome unknown after 17 s',
    'Completed in 465 ms',
    'Prepared',
    'Stopped after 5 s',
  ])('omits lifecycle-only detail %s from row titles', (detail) => {
    expect(callDescription({ detail })).toBeNull();
  });

  it('keeps a toolkit work description', () => {
    expect(callDescription({ detail: 'Fetching Anthropic news page' })).toBe(
      'Fetching Anthropic news page'
    );
  });
});

describe('legacy toolkit subjects', () => {
  it('extracts only the query from the SearchToolkit formatter', () => {
    expect(
      callSubject({
        actionKind: 'search',
        input:
          "With query 'Eigent AI', web type, 1 result pages starting from page 1",
      })
    ).toBe('Eigent AI');
    expect(
      callSubject({
        actionKind: 'search',
        input:
          "With query 'sea, life', web type, 1 result pages starting from page 1",
      })
    ).toBe('sea, life');
    expect(
      callSubject({
        actionKind: 'search',
        input: 'With query malformed options',
      })
    ).toBeNull();
  });
  it('extracts filenames from the FileWriteToolkit formatter and canonical prefixes', () => {
    expect(
      callSubject({
        actionKind: 'write',
        input:
          'Write content to file: notes.txt with encoding: utf-8 and use_latex: False',
      })
    ).toBe('notes.txt');
    expect(callSubject({ actionKind: 'write', input: 'File: notes.txt' })).toBe(
      'notes.txt'
    );
  });
});
