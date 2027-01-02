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

import { adaptChatProjectionEvent } from '@/lib/projector/chat/adapter';
import {
  composeTimelineRun,
  segmentTimelineRun,
} from '@/lib/projector/chat/presentation';
import type {
  ChatProjectionInput,
  ChatProjectionNode,
} from '@/lib/projector/chat/types';
import { describe, expect, it } from 'vitest';

const NOTES = 'Two workers fit this request, so I will split it.';
const FIRST = 'Write three capitals to capitals.md.';
const SECOND = 'Check capitals.md.';
const PLANNER_OUTPUT = `${NOTES}\n\n<tasks>\n<task>${FIRST}</task>\n<task>${SECOND}</task>\n</tasks>`;

type Lane = 'canonical' | 'legacy';

/** The planner's stream as Brain records it, or as the live chat stream does. */
function plannerChunk(
  content: string,
  runSequence: number,
  lane: Lane
): ChatProjectionInput {
  const id = `planner-${runSequence}`;
  if (lane === 'legacy') {
    return {
      source: 'cloud_legacy',
      eventId: id,
      stepId: id,
      projectId: 'project-1',
      taskId: 'run-1',
      step: 'decompose_text',
      data: { content, task_id: 'run-1' },
      timestamp: 1_798_000_000 + runSequence,
      runSequence,
      cloudCursor: null,
    } as ChatProjectionInput;
  }
  return canonicalEvent(
    'activity.progress',
    {
      semantic_schema_version: 1,
      display_schema_version: 1,
      semantic: {
        kind: 'narration',
        subject: { type: 'activity_stream', id: 'run-1:narration' },
        lifecycle: { phase: 'progress', status: 'running' },
        completeness: { state: 'complete', missing_fields: [] },
        provenance: { source: 'legacy.decompose_text' },
      },
      status: 'running',
      display_title: content,
      display_fragment_exact: true,
    },
    runSequence
  );
}

function canonicalEvent(
  eventType: string,
  payload: Record<string, unknown>,
  runSequence: number
): ChatProjectionInput {
  return {
    eventId: `event-${runSequence}`,
    projectId: 'project-1',
    runId: 'run-1',
    runSequence,
    runVersion: 1,
    cloudCursor: null,
    eventType,
    payload,
    legacyStep: null,
    createdAt: '2026-12-29T00:00:00Z',
    source: 'canonical',
    raw: payload,
  } as ChatProjectionInput;
}

function composeRun(inputs: readonly ChatProjectionInput[]) {
  const nodes = inputs.flatMap<ChatProjectionNode>((input) => {
    const decision = adaptChatProjectionEvent(input);
    return decision.kind === 'display' ? [decision.node] : [];
  });
  return composeTimelineRun(nodes, 'run-1')!;
}

function rowTexts(inputs: readonly ChatProjectionInput[]): string[] {
  return composeRun(inputs).traceRows.map((row) =>
    row.kind === 'node' && row.node.kind === 'activity' ? row.node.title : ''
  );
}

/** Seven characters at a time, so tags are cut in the middle. */
function streamed(text: string, lane: Lane): ChatProjectionInput[] {
  return (text.match(/[\s\S]{1,7}/g) ?? []).map((part, index) =>
    plannerChunk(part, index + 1, lane)
  );
}

describe.each<Lane>(['canonical', 'legacy'])('planner stream (%s)', (lane) => {
  it('stays out of the narrative chat', () => {
    expect(
      segmentTimelineRun(composeRun(streamed(PLANNER_OUTPUT, lane)))
    ).toEqual([]);
  });

  it('keeps its words but not its tags in the trajectory', () => {
    expect(rowTexts(streamed(PLANNER_OUTPUT, lane))).toEqual([
      `${NOTES}\n\n${FIRST}\n\n${SECOND}`,
    ]);
  });

  it('never shows a tag that is still arriving', () => {
    const chunks = streamed(PLANNER_OUTPUT, lane);
    for (let count = 1; count <= chunks.length; count += 1) {
      const text = rowTexts(chunks.slice(0, count)).join('');
      expect(text).not.toMatch(/[<>]/);
    }
  });

  it('has no trajectory row while it holds only tags', () => {
    expect(rowTexts([plannerChunk('<tasks>\n', 1, lane)])).toEqual([]);
  });

  it('shows the & sign in its subtasks, as the plan card does', () => {
    const shell = 'run `cmd /d /c "echo SHELL_OK &amp; dir /b"`';
    const output = `R&amp;D notes.\n\n<tasks>\n<task>${shell}</task>\n</tasks>`;
    expect(rowTexts(streamed(output, lane))).toEqual([
      'R&amp;D notes.\n\nrun `cmd /d /c "echo SHELL_OK & dir /b"`',
    ]);
    const chunks = streamed(output, lane);
    for (let count = 1; count <= chunks.length; count += 1) {
      const text = rowTexts(chunks.slice(0, count)).join('');
      expect(text.replace('R&amp;D', '')).not.toContain('&amp;');
    }
  });
});

it('keeps what an agent says about its own work in the narrative chat', () => {
  const run = composeRun([
    plannerChunk(PLANNER_OUTPUT, 1, 'canonical'),
    canonicalEvent(
      'activity.progress',
      {
        semantic_schema_version: 1,
        display_schema_version: 1,
        semantic: {
          kind: 'narration',
          subject: { type: 'activity_stream', id: 'run-1:agent' },
          lifecycle: { phase: 'progress', status: 'running' },
          completeness: { state: 'complete', missing_fields: [] },
        },
        display_title: 'I will use the `<task>` tag from the brief.',
      },
      2
    ),
  ]);

  expect(segmentTimelineRun(run)).toEqual([
    expect.objectContaining({
      narration: 'I will use the `<task>` tag from the brief.',
    }),
  ]);
});
