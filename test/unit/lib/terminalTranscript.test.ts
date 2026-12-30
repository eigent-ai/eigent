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
  projectChatEvents,
  selectRenderableChatNodes,
} from '@/lib/projector/chat';
import { composeTimelineRun } from '@/lib/projector/chat/presentation';
import type { CanonicalProjectEvent } from '@/lib/projector/types';
import { describe, expect, it } from 'vitest';

const HEADER =
  '--- Starting non-blocking session at Tue Dec 29 20:14:02 2026 ---\n';
const SCRIPT = `python3 - <<'PY'
for name in ['a', 'b']:

    print(name)
PY`;

type Payload = Record<string, unknown>;

/** Build one Run from backend events, in the order the backend sent them. */
function runOf(events: readonly [type: string, payload: Payload][]) {
  const chat = projectChatEvents(
    'project-1',
    events.map(([eventType, payload], index): CanonicalProjectEvent => {
      const legacyStep = /^legacy\.(.+)$/.exec(eventType)?.[1] ?? null;
      return {
        eventId: `event-${index + 1}`,
        projectId: 'project-1',
        runId: 'run-1',
        runSequence: index + 1,
        runVersion: 1,
        cloudCursor: index + 1,
        eventType,
        payload,
        legacyStep,
        createdAt: new Date(Date.UTC(2026, 11, 29, 20, 0, index)).toISOString(),
        source: 'canonical',
        raw: payload,
      };
    })
  );
  return composeTimelineRun(selectRenderableChatNodes(chat), 'run-1')!;
}

/** Terminal text split the way the backend streams it: one event per line. */
function lines(text: string, facts: Payload = {}): [string, Payload][] {
  return text
    .split(/(?<=\n)/)
    .map((output) => [
      'legacy.terminal',
      { output, process_task_id: 'run-1', ...facts },
    ]);
}

function typed(
  phase: string,
  id: string,
  command: string,
  facts: Payload = {}
): [string, Payload] {
  return [
    `tool.${phase}`,
    {
      tool_call_id: id,
      tool_name: 'shell_exec',
      toolkit_name: 'Terminal Toolkit',
      process_task_id: 'run-1',
      status: phase,
      display_title: 'Ran command',
      display_input: `Command: ${command}`,
      ...facts,
    },
  ];
}

function bracket(
  step: 'activate_toolkit' | 'deactivate_toolkit',
  facts: Payload = {}
): [string, Payload] {
  return [
    `legacy.${step}`,
    {
      toolkit_name: 'Terminal Toolkit',
      method_name: 'shell exec',
      process_task_id: 'run-1',
      message: 'raw text',
      ...facts,
    },
  ];
}

/** What Eigent logged for a command before the echo was marked. */
function launchedEcho(command: string) {
  const quoted = command.replaceAll("'", `'"'"'`);
  return (
    `${HEADER}> exec '/Users/me/Application Support/python' -c ` +
    `'import os,sys; os.setsid(); os.execv("/bin/sh", ["/bin/sh", "-c", ` +
    `sys.argv[1]])' '${quoted}'\n`
  );
}

function commandRows(events: readonly [string, Payload][]) {
  return runOf(events).traceRows.flatMap((row) =>
    row.kind === 'tool'
      ? [
          {
            id: row.invocation.id,
            status: row.invocation.status,
            input: row.invocation.input,
            output: row.invocation.output,
          },
        ]
      : []
  );
}

describe('terminal lines in the timeline', () => {
  it('puts a multi-line command and its output in one row', () => {
    const run = runOf([
      typed('prepared', 'call-1', SCRIPT),
      bracket('activate_toolkit', { tool_call_id: 'call-1' }),
      ...lines(`${HEADER}> ${SCRIPT}\n`, {
        tool_call_id: 'call-1',
        command_echo: true,
      }),
      ...lines('a\n\n  b\n', { tool_call_id: 'call-1' }),
      typed('completed', 'call-1', SCRIPT, {
        display_output: 'Returned text (6 characters)',
      }),
      // The stream can still be draining when the call has completed.
      ...lines('> late\n', { tool_call_id: 'call-1' }),
      bracket('deactivate_toolkit', { tool_call_id: 'call-1' }),
    ]);

    expect(run.summary.toolCallCount).toBe(1);
    expect(run.traceRows).toHaveLength(1);
    expect(run.traceRows[0]).toMatchObject({
      kind: 'tool',
      invocation: {
        status: 'completed',
        title: 'Ran command',
        input: `Command: ${SCRIPT}`,
        output: 'a\n\n  b\n> late\n',
      },
    });
  });

  it('keeps the command running while its lines arrive', () => {
    expect(
      commandRows([
        typed('dispatched', 'call-1', SCRIPT),
        ...lines(`${HEADER}> ${SCRIPT}\n`, {
          tool_call_id: 'call-1',
          command_echo: true,
        }),
        ...lines('a\n', { tool_call_id: 'call-1' }),
      ])
    ).toEqual([expect.objectContaining({ status: 'running', output: 'a\n' })]);
  });

  it('keeps background output with the command that printed it', () => {
    expect(
      commandRows([
        typed('completed', 'server', 'python3 -m http.server'),
        ...lines('ready\n', { tool_call_id: 'server' }),
        typed('completed', 'list', 'ls'),
        ...lines('GET /\n', { tool_call_id: 'server' }),
        ...lines('notes.md\n', { tool_call_id: 'list' }),
        ...lines('GET /favicon.ico\n', { tool_call_id: 'server' }),
      ]).map((row) => row.output)
    ).toEqual(['ready\nGET /\nGET /favicon.ico\n', 'notes.md\n']);
  });

  it('says why a command failed after the text it printed', () => {
    expect(
      commandRows([
        ...lines('step 1\n', { tool_call_id: 'call-1' }),
        typed('failed', 'call-1', SCRIPT, { display_output: 'Error: no disk' }),
      ])
    ).toEqual([
      expect.objectContaining({
        status: 'failed',
        output: 'step 1\nError: no disk',
      }),
    ]);
  });

  it('keeps the recorded result when a command printed nothing', () => {
    expect(
      commandRows([
        ...lines(`${HEADER}> true\n`, {
          tool_call_id: 'call-1',
          command_echo: true,
        }),
        typed('completed', 'call-1', 'true', {
          display_output: 'Returned text (42 characters)',
        }),
      ])[0].output
    ).toBe('Returned text (42 characters)');
  });

  it('keeps the end of very long output', () => {
    const output = commandRows([
      typed('completed', 'call-1', 'seq 9999'),
      ...lines(
        Array.from({ length: 9_999 }, (_, index) => `${index + 1}\n`).join(''),
        { tool_call_id: 'call-1' }
      ),
    ])[0].output!;

    expect(output.length).toBeLessThanOrEqual(20_002);
    expect(output).toMatch(/^…\n\d{4}\n/);
    expect(output.endsWith('\n9999\n')).toBe(true);
  });
});

describe('terminal lines of Runs recorded before they named their call', () => {
  const flattened = `${SCRIPT.replace(/\s+/g, ' ').slice(0, 30)}…`;

  it('restores the code and drops the launcher text', () => {
    expect(
      commandRows([
        typed('prepared', 'call-1', flattened),
        bracket('activate_toolkit', { tool_call_id: 'call-1' }),
        ...lines(launchedEcho(SCRIPT)),
        typed('completed', 'call-1', flattened),
        ...lines('a\nb\n'),
        bracket('deactivate_toolkit', { tool_call_id: 'call-1' }),
      ])
    ).toEqual([
      {
        id: 'tool-call:run-1:call-1',
        status: 'completed',
        input: `Command: ${SCRIPT}`,
        output: 'a\nb\n',
      },
    ]);
  });

  it('never undoes the redaction of a recorded request', () => {
    const redacted = 'python3 - <<PY key="[REDACTED]" PY';
    expect(
      commandRows([
        typed('prepared', 'call-1', redacted),
        bracket('activate_toolkit', { tool_call_id: 'call-1' }),
        ...lines(launchedEcho('python3 - <<PY\nkey="sk-private"\nPY')),
      ])[0].input
    ).toBe(`Command: ${redacted}`);
  });

  it('gives each transcript to the command that was waiting for it', () => {
    expect(
      commandRows([
        bracket('activate_toolkit', { tool_call_id: 'first' }),
        bracket('activate_toolkit', { tool_call_id: 'second' }),
        ...lines(`${HEADER}> echo 1\n1\n`),
        bracket('deactivate_toolkit', { tool_call_id: 'first' }),
        ...lines(`${HEADER}> echo 2\n2\n`),
        bracket('deactivate_toolkit', { tool_call_id: 'second' }),
        ...lines('2 again\n'),
      ]).map((row) => row.output)
    ).toEqual(['1\n', '2\n2 again\n']);
  });

  it('skips a command that never reached the terminal', () => {
    expect(
      commandRows([
        bracket('activate_toolkit', { tool_call_id: 'refused' }),
        bracket('deactivate_toolkit', {
          tool_call_id: 'refused',
          message: 'Error: not allowed',
        }),
        bracket('activate_toolkit', { tool_call_id: 'allowed' }),
        ...lines(`${HEADER}> ls\nnotes.md\n`),
      ]).map((row) => row.output)
    ).toEqual(['Error: not allowed', 'notes.md\n']);
  });

  it('keeps the commands of parallel Workforce Tasks apart', () => {
    const inTask = (task: string) => ({ process_task_id: task });
    expect(
      commandRows([
        bracket('activate_toolkit', inTask('task.1')),
        bracket('activate_toolkit', inTask('task.2')),
        ...lines(`${HEADER}> echo 2\n`, inTask('task.2')),
        ...lines(`${HEADER}> echo 1\n`, inTask('task.1')),
        ...lines('2\n', inTask('task.2')),
        ...lines('1\n', inTask('task.1')),
      ]).map((row) => row.output)
    ).toEqual(['1\n', '2\n']);
  });

  it('shares one row when no command is on record', () => {
    expect(commandRows(lines(`${HEADER}> ls\nnotes.md\n\ntodo.md\n`))).toEqual([
      expect.objectContaining({
        input: 'Command: ls',
        output: 'notes.md\n\ntodo.md\n',
      }),
    ]);
  });

  it('separates a Workspace environment command from its output', () => {
    expect(
      commandRows([
        typed('completed', 'call-1', 'python3 report.py'),
        ...lines(
          '--- Executing protected Bundle command at Tue Dec 29 ---\n' +
            '> . /venv/bin/activate && python3 report.py\n' +
            '--- Output ---\nok\n',
          { tool_call_id: 'call-1' }
        ),
      ])
    ).toEqual([
      expect.objectContaining({
        input: 'Command: python3 report.py',
        output: 'ok\n',
      }),
    ]);
  });
});
