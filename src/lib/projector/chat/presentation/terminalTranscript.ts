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

import type { ChatActivityNode } from '../types';

/** A row keeps the end of long output; the terminal panel has all of it. */
const MAX_OUTPUT_LENGTH = 20_000;

/** The line the toolkit writes before each command it starts. */
const SESSION_HEADER = /^--- (?:Starting|Executing) [^\n]* at [^\n]* ---\n/;

/**
 * Runs recorded before `command_echo` existed show a command the way Eigent
 * launched it on macOS and Linux: wrapped, and quoted as one shell word that
 * can span lines. Newer records hold the command itself.
 */
const LAUNCHED_COMMAND =
  /^> exec (?:'[^'\n]*'|\S+) -c '[^'\n]*sys\.argv\[1\]\]\)' ('[^']*'(?:"'"'[^']*')*)(?:\n|$)/;

/**
 * True for one streamed line of a command's echo or output. The backend sends
 * an event per line, so a line is never a call of its own.
 */
export function isTerminalLine(node: ChatActivityNode): boolean {
  return (
    node.activityType === 'terminal' &&
    node.legacyStep === 'terminal' &&
    !node.input
  );
}

/** True for the header line that opens each command's transcript. */
export function startsTerminalSession(node: ChatActivityNode): boolean {
  return SESSION_HEADER.test(node.output ?? '');
}

export interface TerminalTranscript {
  /** The command as its echo repeats it, line breaks included. */
  command?: string;
  output?: string;
}

function visibleOutput(text: string): string | undefined {
  if (!text.trim()) return undefined;
  if (text.length <= MAX_OUTPUT_LENGTH) return text;
  const tail = text.slice(-MAX_OUTPUT_LENGTH);
  return `…\n${tail.slice(tail.indexOf('\n') + 1)}`;
}

/** Join the streamed lines of one command and set its echo aside. */
export function terminalTranscript(
  lines: readonly ChatActivityNode[]
): TerminalTranscript {
  const textOf = (part: readonly ChatActivityNode[]) =>
    part.map((line) => line.output ?? '').join('');
  const echoed = textOf(lines.filter((line) => line.commandEcho));
  if (echoed) {
    return {
      command: echoed.replace(SESSION_HEADER, '').replace(/^> /, '').trim(),
      output: visibleOutput(textOf(lines.filter((line) => !line.commandEcho))),
    };
  }

  const text = textOf(lines);
  const header = SESSION_HEADER.exec(text);
  if (!header) return { output: visibleOutput(text) };

  const body = text.slice(header[0].length);
  const launched = LAUNCHED_COMMAND.exec(body);
  if (launched) {
    return {
      command: launched[1]!.slice(1, -1).replaceAll(`'"'"'`, "'").trim(),
      output: visibleOutput(body.slice(launched[0].length)),
    };
  }
  // A Workspace environment run writes its whole transcript at the end, with
  // a marker between the command and the output.
  const echo = header[0].startsWith('--- Executing')
    ? /^> ([\s\S]*?)\n--- (?:Output|Error) ---\n/.exec(body)
    : /^> ([^\n]*)(?:\n|$)/.exec(body);
  return {
    command: echo?.[1]!.trim(),
    output: visibleOutput(body.slice(echo?.[0].length ?? 0)),
  };
}
