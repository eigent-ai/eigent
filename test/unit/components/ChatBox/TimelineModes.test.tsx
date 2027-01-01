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

import { presentChatSemanticEntities } from '@/components/ChatBox/EventTimeline/presentationPolicy';
import { TimelineModeRenderer } from '@/components/ChatBox/TimelineModes';
import { useRunElapsedMs } from '@/components/ChatBox/TimelineModes/shared';
import { subscribeAppEvents, type AppEvent } from '@/lib/events/appEvents';
import { selectRenderableChatNodes } from '@/lib/projector/chat';
import {
  composeTimelineRuns,
  reconcileTimelineRun,
  reconcileTimelineRuns,
} from '@/lib/projector/chat/presentation';
import type { ChatProjectionNode } from '@/lib/projector/chat/types';
import { enqueueChatEventProjection } from '@/store/chatEventProjectionBridge';
import { getSessionPreviewSlice, usePageTabStore } from '@/store/pageTabStore';
import {
  getProjectEventStore,
  releaseProjectEventStore,
} from '@/store/projectEventStore';
import { SessionMode } from '@/types/constants';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import i18next from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

const motionPreference = vi.hoisted(() => ({ reduced: false }));

vi.mock('framer-motion', async () => {
  const actual =
    await vi.importActual<typeof import('framer-motion')>('framer-motion');
  return {
    ...actual,
    useReducedMotion: () => motionPreference.reduced,
  };
});

const base = {
  projectId: 'project-1',
  runId: 'run-1',
  cloudCursor: 1,
  legacyStep: null,
} as const;

function nodes(status: 'running' | 'completed'): ChatProjectionNode[] {
  const result: ChatProjectionNode[] = [
    {
      ...base,
      kind: 'message',
      id: 'user-1',
      eventId: 'user-1',
      eventType: 'user.message',
      runSequence: 1,
      createdAt: '2026-08-19T00:00:00Z',
      role: 'user',
      purpose: 'query',
      status: 'complete',
      content: 'Review the event timeline',
      attachments: [
        {
          fileName: 'timeline-notes.md',
          filePath: 'uploads/timeline-notes.md',
          source: 'upload',
        },
      ],
    },
    {
      ...base,
      kind: 'message',
      id: 'narration-1',
      eventId: 'narration-1',
      eventType: 'message.completed',
      runSequence: 2,
      createdAt: '2026-08-19T00:00:01Z',
      role: 'assistant',
      purpose: 'narration',
      status: 'complete',
      content: 'I will inspect the implementation.',
      agentName: 'Developer Agent',
    },
    {
      ...base,
      kind: 'activity',
      id: 'tool-start',
      eventId: 'tool-start',
      eventType: 'tool.started',
      runSequence: 3,
      createdAt: '2026-08-19T00:00:02Z',
      activityType: 'tool',
      phase: 'started',
      status: 'running',
      title: 'read_file',
      input: 'src/components/ChatBox/index.tsx',
      toolCallId: 'call-1',
      toolkitName: 'File Toolkit',
      methodName: 'read_file',
    },
  ];

  if (status === 'completed') {
    result.push(
      {
        ...base,
        kind: 'activity',
        id: 'tool-end',
        eventId: 'tool-end',
        eventType: 'tool.completed',
        runSequence: 4,
        createdAt: '2026-08-19T00:00:03Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'read_file',
        output: 'Loaded 220 lines',
        toolCallId: 'call-1',
        toolkitName: 'File Toolkit',
        methodName: 'read_file',
      },
      {
        ...base,
        kind: 'artifact',
        id: 'artifact-1',
        eventId: 'artifact-1',
        eventType: 'artifact.updated',
        runSequence: 5,
        createdAt: '2026-08-19T00:00:04Z',
        operation: 'updated',
        path: 'src/timeline.tsx',
        relativePath: 'src/timeline.tsx',
      },
      {
        ...base,
        kind: 'run_status',
        id: 'run-completed',
        eventId: 'run-completed',
        eventType: 'run.completed',
        runSequence: 6,
        createdAt: '2026-08-19T00:00:05Z',
        status: 'completed',
      }
    );
  }

  return result;
}

function interactionNodes(
  status: 'requested' | 'responded'
): ChatProjectionNode[] {
  return [
    {
      ...base,
      kind: 'interaction',
      id: 'interaction-request',
      eventId: 'interaction-request',
      eventType:
        status === 'requested'
          ? 'interaction.requested'
          : 'interaction.resolved',
      runSequence: 1,
      createdAt: '2026-08-19T00:00:00Z',
      interactionId: 'format-choice',
      interactionType: 'choice',
      status,
      prompt: 'Which output format should I use?',
      response: status === 'responded' ? 'Markdown file' : undefined,
      options: [{ id: 'markdown', label: 'Markdown file' }],
    },
  ];
}

function runStatusNodes(
  status: 'completed' | 'running' | 'failed' | 'cancelling' | 'cancelled'
): ChatProjectionNode[] {
  return [
    {
      ...base,
      kind: 'run_status',
      id: `run-${status}`,
      eventId: `run-${status}`,
      eventType: `run.${status}`,
      runSequence: 1,
      createdAt: '2026-08-19T00:00:00Z',
      status,
    },
  ];
}

function normalToolActivity({
  id,
  runSequence,
  status = 'running',
  toolkitName = 'File Toolkit',
  methodName = 'read_file',
  title = `${toolkitName} · ${methodName}`,
  toolCallId = id,
  agentName,
  stepId,
  subagentInvocation,
  subagentType,
  subagentName,
  subagentStatus,
  subagentAgentId,
  agentProvider,
  agentModel,
  input,
  output,
}: {
  id: string;
  runSequence: number;
  status?: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  toolkitName?: string;
  methodName?: string;
  title?: string;
  toolCallId?: string;
  agentName?: string;
  stepId?: string;
  subagentInvocation?: boolean;
  subagentType?: string;
  subagentName?: string;
  subagentStatus?: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  subagentAgentId?: string;
  agentProvider?: string;
  agentModel?: string;
  input?: string;
  output?: string;
}): ChatProjectionNode {
  return {
    ...base,
    kind: 'activity',
    id,
    eventId: id,
    eventType: `tool.${
      status === 'pending'
        ? 'requested'
        : status === 'running'
          ? 'started'
          : status
    }`,
    runSequence,
    createdAt: `2026-08-19T00:00:${String(runSequence).padStart(2, '0')}Z`,
    activityType: 'tool',
    phase:
      status === 'pending'
        ? 'requested'
        : status === 'running'
          ? 'started'
          : status,
    status,
    title,
    input,
    output:
      output ?? (status === 'completed' ? `${title} complete` : undefined),
    toolCallId,
    toolkitName,
    methodName,
    agentName,
    stepId,
    subagentInvocation,
    subagentType,
    subagentName,
    subagentStatus,
    subagentAgentId,
    agentProvider,
    agentModel,
  };
}

function runningRunStatus(runSequence: number): ChatProjectionNode {
  return {
    ...base,
    kind: 'run_status',
    id: `running-run-${runSequence}`,
    eventId: `running-run-${runSequence}`,
    eventType: 'run.running',
    runSequence,
    createdAt: `2026-08-19T00:00:${String(runSequence).padStart(2, '0')}Z`,
    status: 'running',
  };
}

/**
 * Narrative folds its calls by default. Tests that assert on individual call
 * rows open every segment first, which is also the real drill-down path.
 */
function openNarrativeSegments(container: HTMLElement) {
  for (const trigger of container.querySelectorAll(
    '[data-narrative-segment-trigger]'
  )) {
    fireEvent.click(trigger as HTMLElement);
  }
}

describe('ChatBox timeline modes', () => {
  afterEach(() => {
    vi.useRealTimers();
    motionPreference.reduced = false;
    act(() => {
      usePageTabStore.setState({
        sessionPreviewProjectId: null,
        sessionPreviewByProject: {},
        narrativeInformationDensity: 'compact',
      });
    });
  });

  it('presents the same work log at three distinct Narrative densities', () => {
    const work: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'message',
        id: 'density-narration',
        eventId: 'density-narration',
        eventType: 'message.completed',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:01Z',
        role: 'assistant',
        purpose: 'narration',
        status: 'complete',
        content: 'I will inspect the files.',
        agentName: 'Developer Agent',
      },
      normalToolActivity({
        id: 'density-read-a',
        runSequence: 2,
        status: 'completed',
        input: 'src/a.ts',
        agentName: 'Developer Agent',
      }),
      normalToolActivity({
        id: 'density-read-b',
        runSequence: 3,
        status: 'completed',
        input: 'src/b.ts',
        agentName: 'Developer Agent',
      }),
      normalToolActivity({
        id: 'density-search',
        runSequence: 4,
        status: 'completed',
        toolkitName: 'Search Toolkit',
        methodName: 'google_search',
        input: 'timeline docs',
        agentName: 'Developer Agent',
      }),
      runningRunStatus(5),
    ];
    const runs = composeTimelineRuns(work);
    usePageTabStore.setState({ narrativeInformationDensity: 'compact' });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={runs}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );
    const rowLabels = () =>
      [
        ...container.querySelectorAll(
          '[data-narrative-timeline] > div > [data-narrative-repeated-calls] > button, [data-narrative-timeline] > div > [data-timeline-call-id] > button'
        ),
      ].map((node) => node.textContent?.trim());

    // Minimum mirrors the legacy event log: narration in place, one row per
    // toolkit method, consecutive repeats counted on a single row.
    expect(screen.getByText('I will inspect the files.')).toBeInTheDocument();
    expect(rowLabels()).toEqual(['Read files · 2 events', 'Searched']);

    act(() =>
      usePageTabStore.setState({ narrativeInformationDensity: 'balanced' })
    );
    expect(rowLabels()).toEqual([
      'Read src/b.ts · 2 events',
      'Searched for timeline docs',
    ]);

    act(() =>
      usePageTabStore.setState({ narrativeInformationDensity: 'expanded' })
    );
    expect(
      container.querySelectorAll('[data-narrative-repeated-calls]')
    ).toHaveLength(0);
    expect(rowLabels()).toEqual([
      'Read src/a.ts',
      'Read src/b.ts',
      'Searched for timeline docs',
    ]);
    expect(
      [...container.querySelectorAll('[data-timeline-call-trigger]')].map(
        (node) => node.getAttribute('aria-expanded')
      )
    ).toEqual(['false', 'false', 'false']);
    expect(screen.getByText('I will inspect the files.')).toBeInTheDocument();
  });

  it('summarizes backend-titled searches by density and the latest call', () => {
    const work = ['octopus', 'squid', 'cuttlefish'].map((query, index) =>
      normalToolActivity({
        id: `search-${index}`,
        runSequence: index + 1,
        status: 'completed',
        toolkitName: 'Search Toolkit',
        methodName: 'search_google',
        title: `Searched for ${query}`,
        input: `Query: ${query}`,
      })
    );
    usePageTabStore.setState({ narrativeInformationDensity: 'balanced' });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([...work, runningRunStatus(4)])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );
    const group = container.querySelector('[data-narrative-segment-trigger]')!;
    expect(group.textContent).toBe('Searched for cuttlefish · 3 events');
    act(() =>
      usePageTabStore.setState({ narrativeInformationDensity: 'compact' })
    );
    expect(
      container.querySelector('[data-narrative-segment-trigger]')?.textContent
    ).toBe('Searched · 3 events');
    fireEvent.click(
      container.querySelector('[data-narrative-segment-trigger]')!
    );
    expect(
      screen.getByRole('button', { name: 'Searched for octopus' })
    ).toBeInTheDocument();
  });

  it('counts only consecutive calls of the same toolkit method', () => {
    const terminal = (
      id: string,
      runSequence: number,
      input?: string
    ): ChatProjectionNode => ({
      ...normalToolActivity({
        id,
        runSequence,
        status: 'completed',
        title: 'Terminal',
        input,
      }),
      activityType: 'terminal',
      toolkitName: undefined,
      methodName: undefined,
    });
    const work = [
      normalToolActivity({
        id: 'search-first',
        runSequence: 1,
        status: 'completed',
        toolkitName: 'Search Toolkit',
        methodName: 'search_google',
        input: 'Eigent timeline',
      }),
      normalToolActivity({
        id: 'search-second',
        runSequence: 2,
        status: 'completed',
        toolkitName: 'SearchToolkit',
        methodName: 'search_google',
        input: 'Eigent event timeline',
      }),
      terminal('terminal-first', 3, 'Command: npm test'),
      terminal('terminal-second', 4, 'git status'),
      terminal('terminal-third', 5, '{"command":"npm run build"}'),
      normalToolActivity({
        id: 'file-read',
        runSequence: 6,
        status: 'completed',
        toolkitName: 'File Toolkit',
        methodName: 'read_file',
        title: 'Read a file',
      }),
      terminal('terminal-after-file', 7, 'pwd'),
      runningRunStatus(8),
    ];
    usePageTabStore.setState({ narrativeInformationDensity: 'balanced' });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(work)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    const groups = [
      ...container.querySelectorAll('[data-narrative-segment-trigger]'),
    ];
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent(
      'Searched for Eigent event timeline · 2 events'
    );
    expect(groups[1]).toHaveTextContent('Ran npm run build · 3 events');
    // Legacy Terminal receipts share the Terminal Toolkit identity and icon.
    expect(groups[1]!.querySelector('svg.lucide-terminal')).toBeInTheDocument();
    expect(
      [
        ...container.querySelectorAll(
          '[data-narrative-timeline] > div > [data-timeline-call-id] [data-timeline-call-trigger]'
        ),
      ].map((node) => node.textContent?.trim())
    ).toEqual(['Read a file', 'Ran pwd']);
    fireEvent.click(groups[1] as HTMLElement);
    expect(
      container.querySelectorAll(
        '[data-narrative-segment-calls] [data-timeline-call-trigger]'
      )
    ).toHaveLength(3);
  });

  it('never counts human decisions into a repeated toolkit row', () => {
    const work: ChatProjectionNode[] = [
      normalToolActivity({ id: 'read-1', runSequence: 1, status: 'completed' }),
      {
        ...base,
        kind: 'interaction',
        id: 'read-approval',
        eventId: 'read-approval',
        eventType: 'approval.decided',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:02Z',
        interactionId: 'approval:read-2',
        interactionType: 'approval',
        status: 'responded',
        prompt: 'Allow another read?',
        response: 'approved',
      },
      normalToolActivity({ id: 'read-2', runSequence: 3, status: 'completed' }),
      runningRunStatus(4),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(work)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    expect(
      container.querySelector('[data-narrative-repeated-calls]')
    ).toBeNull();
    expect(
      container.querySelectorAll('[data-timeline-call-executor="toolkit"]')
    ).toHaveLength(2);
    expect(
      container.querySelectorAll('[data-timeline-call-executor="human"]')
    ).toHaveLength(1);
  });

  it('keeps a manually expanded call open when its repeat turns it into a group', () => {
    const first = normalToolActivity({
      id: 'file-first',
      runSequence: 1,
      status: 'completed',
      toolkitName: 'File Toolkit',
      input: 'first.txt',
    });
    const second = normalToolActivity({
      id: 'file-second',
      runSequence: 2,
      status: 'running',
      toolkitName: 'File Toolkit',
      input: 'second.txt',
    });
    usePageTabStore.setState({ narrativeInformationDensity: 'balanced' });
    const view = (calls: ChatProjectionNode[]) => (
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([...calls, runningRunStatus(3)])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    const { container, rerender } = render(view([first]));
    const firstTrigger = container.querySelector(
      '[data-timeline-call-trigger]'
    ) as HTMLButtonElement;
    fireEvent.click(firstTrigger);
    expect(firstTrigger).toHaveAttribute('aria-expanded', 'true');

    rerender(view([first, second]));

    const group = container.querySelector('[data-narrative-segment-trigger]');
    expect(group).toHaveAttribute('aria-expanded', 'true');
    const preservedCall = container.querySelector(
      '[data-timeline-call-id="file-first"] [data-timeline-call-trigger]'
    );
    expect(preservedCall).toHaveAttribute('aria-expanded', 'true');
  });

  it('refreshes a Moderate repeated row as new calls arrive and hides unsafe subjects', () => {
    const search = (id: string, runSequence: number, input: string) =>
      normalToolActivity({
        id,
        runSequence,
        status: 'completed',
        toolkitName: 'Search Toolkit',
        methodName: 'search_google',
        input,
      });
    const first = search('search-1', 1, 'initial topic');
    const second = search('search-2', 2, 'more precise topic');
    usePageTabStore.setState({ narrativeInformationDensity: 'balanced' });
    const view = (work: ChatProjectionNode[]) => (
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([...work, runningRunStatus(work.length + 1)])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );
    const { container, rerender } = render(view([first, second]));
    const group = () =>
      container.querySelector('[data-narrative-segment-trigger]');

    expect(group()).toHaveTextContent(
      'Searched for more precise topic · 2 events'
    );
    rerender(
      view([first, second, search('search-3', 3, '{"query":"latest topic"}')])
    );
    expect(group()).toHaveTextContent('Searched for latest topic · 3 events');
    rerender(view([first, second, search('search-3', 3, 'api_key=private')]));
    expect(group()).toHaveTextContent('Searched · 3 events');
    expect(group()).not.toHaveTextContent('private');
  });

  it('keeps Python runs apart from the commands around them', () => {
    const command = (id: string, runSequence: number, input: string) =>
      normalToolActivity({
        id,
        runSequence,
        status: 'completed',
        toolkitName: 'Terminal Toolkit',
        methodName: 'shell_exec',
        title: 'Ran command',
        input: `Command: ${input}`,
      });
    const work = [
      command('list', 1, 'ls'),
      command('where', 2, 'pwd'),
      command('python-1', 3, 'python3 -c "print(1)"'),
      command('python-2', 4, "python3 - <<'PY'\nprint(2)\nPY"),
      command('list-again', 5, 'ls -la'),
      runningRunStatus(6),
    ];
    usePageTabStore.setState({ narrativeInformationDensity: 'compact' });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(work)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    expect(
      [...container.querySelectorAll('[data-narrative-segment-trigger]')].map(
        (node) => node.textContent?.trim()
      )
    ).toEqual(['Ran a command · 2 events', 'Ran Python · 2 events']);
  });

  it('shows code in Dev mode as plain text', () => {
    const script = "python3 - <<'PY'\n# Not a heading\n    print(1)\nPY";
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns([
          normalToolActivity({
            id: 'python',
            runSequence: 1,
            status: 'completed',
            toolkitName: 'Terminal Toolkit',
            methodName: 'shell_exec',
            title: 'Ran command',
            input: `Command: ${script}`,
            output: '1\n\n    2\n',
          }),
        ])}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Ran command/ }));

    expect(container.querySelector('[data-tool-input] code')?.textContent).toBe(
      `Command: ${script}`
    );
    expect(
      container.querySelector('[data-tool-output] code')?.textContent
    ).toBe('1\n\n    2\n');
  });

  it('uses a command description instead of a long script in Moderate rows', () => {
    const longCommand = `Command: python3 -c "${'import urllib.request '.repeat(20)}"`;
    const terminal = (
      id: string,
      runSequence: number,
      detail: string
    ): ChatProjectionNode => ({
      ...normalToolActivity({
        id,
        runSequence,
        status: 'completed',
        title: 'Ran command',
        input: longCommand,
      }),
      activityType: 'terminal',
      toolkitName: undefined,
      methodName: undefined,
      detail,
    });
    const work = [
      terminal('fetch-news', 1, 'Fetching Anthropic news page'),
      normalToolActivity({
        id: 'read-file',
        runSequence: 2,
        status: 'completed',
        toolkitName: 'File Toolkit',
        title: 'Read notes',
      }),
      terminal('check-news', 3, 'Checking news sources'),
      terminal('summarize-news', 4, 'Summarizing Anthropic news page'),
      runningRunStatus(5),
    ];
    usePageTabStore.setState({ narrativeInformationDensity: 'balanced' });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(work)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    expect(
      [...container.querySelectorAll('[data-timeline-call-trigger]')].map(
        (node) => node.textContent?.trim()
      )
    ).toEqual(['Ran Python · Fetching Anthropic news page', 'Read notes']);
    const group = container.querySelector('[data-narrative-segment-trigger]');
    expect(group).toHaveTextContent(
      'Ran Python · Summarizing Anthropic news page · 2 events'
    );
    expect(group).not.toHaveTextContent('python3');
  });

  it.each(['narrative', 'trajectory'] as const)(
    'shows a recorded model switch before the next query in %s',
    (detailLevel) => {
      const secondRunNodes = nodes('completed').map(
        (node): ChatProjectionNode => ({
          ...node,
          id: `${node.id}-2`,
          eventId: `${node.eventId}-2`,
          runId: 'run-2',
          createdAt: '2026-08-20T00:00:00Z',
        })
      );
      const runs = composeTimelineRuns([
        ...nodes('completed'),
        ...secondRunNodes,
      ]);
      const modelByRun = {
        'run-1': { platform: 'openai', type: 'gpt-4' },
        'run-2': { platform: 'openai', type: 'gpt-5' },
      };
      const view = render(
        <TimelineModeRenderer
          detailLevel={detailLevel}
          runs={runs}
          resolvedModelsByRun={modelByRun}
        />
      );

      const divider = view.container.querySelector(
        '[data-model-change-divider]'
      );
      expect(divider).toHaveTextContent('Model changed to gpt-5');
      const secondRun = view.container.querySelector('[data-run-id="run-2"]');
      expect(
        detailLevel === 'narrative'
          ? secondRun?.firstElementChild
          : secondRun?.previousElementSibling
      ).toBe(divider);
      view.rerender(
        <TimelineModeRenderer
          detailLevel={detailLevel}
          runs={runs}
          resolvedModelsByRun={{
            'run-1': modelByRun['run-1'],
            'run-2': modelByRun['run-1'],
          }}
        />
      );
      expect(
        view.container.querySelector('[data-model-change-divider]')
      ).toBeNull();
      view.rerender(
        <TimelineModeRenderer detailLevel={detailLevel} runs={runs} />
      );
      expect(
        view.container.querySelector('[data-model-change-divider]')
      ).toBeNull();
    }
  );

  it.each(['narrative', 'trajectory'] as const)(
    'compares with the last recorded model across a Run without one in %s',
    (detailLevel) => {
      const runNodes = (runId: string, minute: number) =>
        nodes('completed').map((node): ChatProjectionNode => ({
          ...node,
          id: `${node.id}-${runId}`,
          eventId: `${node.eventId}-${runId}`,
          runId,
          createdAt: `2026-08-20T00:${minute}:00Z`,
        }));
      const runs = composeTimelineRuns([
        ...nodes('completed'),
        ...runNodes('run-2', 10),
        ...runNodes('run-3', 20),
      ]);
      const { container } = render(
        <TimelineModeRenderer
          detailLevel={detailLevel}
          runs={runs}
          resolvedModelsByRun={{
            'run-1': { platform: 'openai', type: 'gpt-4' },
            'run-2': null,
            'run-3': { platform: 'openai', type: 'gpt-5' },
          }}
        />
      );

      const dividers = container.querySelectorAll(
        '[data-model-change-divider]'
      );
      expect(dividers).toHaveLength(1);
      expect(dividers[0]).toHaveTextContent('Model changed to gpt-5');
    }
  );

  it('records final-message feedback with logical message and Run identities', async () => {
    const finalMessage: ChatProjectionNode = {
      ...base,
      kind: 'message',
      id: 'final-event',
      eventId: 'final-event',
      eventType: 'assistant.final',
      runSequence: 1,
      createdAt: '2026-08-19T00:00:00Z',
      role: 'assistant',
      purpose: 'final',
      status: 'complete',
      content: 'Final answer',
      messageId: 'logical-final-message',
    };
    const events: AppEvent[] = [];
    const unsubscribe = subscribeAppEvents((event) => events.push(event));

    try {
      render(
        <TimelineModeRenderer
          detailLevel="narrative"
          runs={composeTimelineRuns([finalMessage])}
        />
      );

      fireEvent.click(await screen.findByLabelText('Thumb up'));

      expect(events).toContainEqual(
        expect.objectContaining({
          name: 'message_feedback',
          properties: {
            rating: 'up',
            message_id: 'logical-final-message',
            run_id: 'run-1',
            message_step: 'end',
          },
        })
      );
    } finally {
      unsubscribe();
    }
  });

  it.each(['synthetic', 'event_id', 'message_id', 'source_event_id'] as const)(
    'classifies historical feedback with %s identity',
    async (identity) => {
      const projectId = `feedback-legacy-history-${identity}`;
      const runId = 'feedback-legacy-run';
      const store = getProjectEventStore(projectId, {
        scheduleFlush: () => () => {},
      });
      const events: AppEvent[] = [];
      const unsubscribe = subscribeAppEvents((event) => {
        if (event.name === 'message_feedback') events.push(event);
      });

      try {
        expect(
          enqueueChatEventProjection(
            {
              raw: {
                step: 'end',
                ...(identity === 'event_id'
                  ? { event_id: 'source-event' }
                  : {}),
                ...(identity === 'source_event_id'
                  ? { source_event_id: 'source-receipt' }
                  : {}),
                data: {
                  content: 'Historical result',
                  ...(identity === 'message_id'
                    ? { message_id: 'source-message' }
                    : {}),
                },
              },
              projectId,
              runId,
              sequence: 1,
              sourceId: 'history-connection',
              transport: 'legacy_chat',
              historical: true,
            },
            true,
            true
          )
        ).toBe('accepted');
        store.flushAll();
        render(
          <TimelineModeRenderer
            detailLevel="narrative"
            runs={composeTimelineRuns(
              selectRenderableChatNodes(store.getSnapshot().chat)
            )}
          />
        );

        fireEvent.click(await screen.findByLabelText('Thumb up'));
        expect(events).toEqual([
          expect.objectContaining({
            properties: {
              rating: 'up',
              run_id: runId,
              message_step: 'end',
              message_id:
                identity === 'event_id'
                  ? 'source-event'
                  : identity === 'message_id'
                    ? 'source-message'
                    : identity === 'source_event_id'
                      ? 'source-receipt'
                      : `chat_step_v1:${projectId}:${runId}:history-connection:1`,
              ...(identity === 'synthetic'
                ? { message_id_source: 'legacy_ui' }
                : {}),
            },
          }),
        ]);
      } finally {
        unsubscribe();
        releaseProjectEventStore(projectId);
      }
    }
  );

  it('renders Detailed as labelled rows with vertical Input then Output', () => {
    const runs = composeTimelineRuns(nodes('completed'));
    const { container } = render(
      <TimelineModeRenderer detailLevel="trajectory" runs={runs} />
    );

    expect(
      container.querySelector('[data-timeline-mode="trajectory"]')
    ).toBeTruthy();
    expect(screen.getByText('User')).toBeInTheDocument();
    expect(screen.getByText('Assistant')).toBeInTheDocument();
    expect(screen.getByText('Tool')).toBeInTheDocument();

    const rows = container.querySelectorAll('[data-detailed-trace-row]');
    expect(rows.length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-trace-chevron]')).toHaveLength(
      rows.length
    );
    rows.forEach((row) => {
      const rowButton = row.querySelector(':scope > button');
      expect(row).toHaveAttribute(
        'data-expanded',
        row.getAttribute('data-message-role') === 'user' ? 'true' : 'false'
      );
      expect(row).toHaveClass(
        'bg-ds-neutral-subtle-default',
        'hover:bg-ds-neutral-default-default'
      );
      expect(row.querySelectorAll(':scope > button')).toHaveLength(1);
      expect(rowButton).toHaveClass('flex', 'flex-row', 'items-center');
      expect(rowButton).not.toHaveClass('grid');
      expect(row.querySelector('[data-trace-summary]')).toHaveClass(
        'flex-1',
        'truncate',
        '!text-ds-text-meta'
      );
      expect(row.querySelector('[data-trace-tag-column]')).toHaveClass(
        'w-28',
        'shrink-0',
        'justify-end'
      );
      expect(row.querySelector('[data-trace-tag]')).toHaveClass(
        'max-w-full',
        'text-right',
        '!text-ds-text-meta'
      );
      expect(row.querySelector('[data-trace-ending]')).toHaveClass(
        'ml-auto',
        'shrink-0'
      );
    });
    expect(
      container.querySelector('[data-timeline-mode="trajectory"] ol')
    ).toHaveClass('bg-transparent');
    const contextTag = container.querySelector(
      '[data-trace-category="context"] [data-trace-tag]'
    );
    const userTag = container.querySelector(
      '[data-trace-category="user"] [data-trace-tag]'
    );
    const assistantTag = container.querySelector(
      '[data-trace-category="assistant"] [data-trace-tag]'
    );
    const toolTag = container.querySelector(
      '[data-trace-category="tool"] [data-trace-tag]'
    );
    const fileTag = container.querySelector(
      '[data-trace-category="file"] [data-trace-tag]'
    );
    expect(userTag).toHaveClass(
      'bg-ds-category-blue-background-default',
      'text-ds-category-blue-text-strong'
    );
    expect(contextTag).toHaveClass(
      'bg-ds-category-slate-background-default',
      'text-ds-category-slate-text-strong'
    );
    expect(assistantTag).toHaveClass(
      'bg-ds-category-indigo-background-default',
      'text-ds-category-indigo-text-strong'
    );
    expect(toolTag).toHaveClass(
      'bg-ds-category-teal-background-default',
      'text-ds-category-teal-text-strong'
    );
    expect(fileTag).toHaveClass(
      'bg-ds-category-green-background-default',
      'text-ds-category-green-text-strong'
    );
    expect(contextTag?.className).not.toBe(toolTag?.className);

    const toolRow = container.querySelector(
      '[data-trace-category="tool"]'
    ) as HTMLElement;
    fireEvent.click(within(toolRow).getByRole('button'));
    const input = within(toolRow).getByText('Input');
    const output = within(toolRow).getByText('Output');
    expect(
      input.compareDocumentPosition(output) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      within(toolRow).getByText('src/components/ChatBox/index.tsx')
    ).toBeInTheDocument();
    expect(within(toolRow).getByText('Loaded 220 lines')).toBeInTheDocument();
    expect(within(toolRow).getByText('completed').parentElement).toHaveClass(
      '!text-ds-text-meta'
    );
  });

  it('opens a trajectory Artifact in the owning Run review', () => {
    usePageTabStore.setState({
      sessionPreviewProjectId: 'project-1',
      sessionPreviewByProject: {},
    });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns(nodes('completed'))}
      />
    );
    const fileRow = container.querySelector(
      '[data-trace-category="file"]'
    ) as HTMLElement;

    fireEvent.click(fileRow.querySelector(':scope > button') as HTMLElement);
    fireEvent.click(within(fileRow).getByTitle('Review this change'));

    const preview = getSessionPreviewSlice(usePageTabStore.getState());
    expect(preview.tabs[0]).toMatchObject({
      type: 'review',
      reviewTarget: {
        scope: 'run',
        runId: 'run-1',
        focusPath: 'src/timeline.tsx',
      },
    });
  });

  it('auto-expands a pending question and folds it after the answer arrives', () => {
    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns(interactionNodes('requested'))}
      />
    );

    const row = container.querySelector(
      '[data-trace-category="input-required"]'
    ) as HTMLElement;
    expect(row).toHaveAttribute('data-expanded', 'true');
    expect(row.querySelector('[data-trace-tag]')).toHaveClass(
      'bg-ds-category-amber-background-default',
      'text-ds-category-amber-text-strong'
    );
    expect(within(row).getByText('Question')).toHaveClass('!text-ds-text-meta');
    expect(
      within(row).getAllByText('Which output format should I use?')[1]
    ).toHaveClass('!text-ds-text-meta');

    rerender(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns(interactionNodes('responded'))}
      />
    );

    const resolvedRow = container.querySelector(
      '[data-trace-category="input-required"]'
    ) as HTMLElement;
    expect(resolvedRow).toHaveAttribute('data-expanded', 'false');
    expect(within(resolvedRow).queryByText('Question')).toBeNull();
    expect(within(resolvedRow).queryByText('Answer')).toBeNull();

    fireEvent.click(within(resolvedRow).getByRole('button'));
    expect(within(resolvedRow).getByText('Question')).toHaveClass(
      '!text-ds-text-meta'
    );
    expect(within(resolvedRow).getByText('Answer')).toHaveClass(
      '!text-ds-text-meta'
    );
    expect(within(resolvedRow).getByText('Markdown file')).toHaveClass(
      '!text-ds-text-meta'
    );
  });

  it.each([
    ['expired', 'approval_expired', 'approval_expired'],
    ['cancelled', 'tool_terminal_before_dispatch', 'error'],
  ] as const)(
    'shows the closed cause and the recorded %s approval reason in expanded Detailed history',
    (status, reason, terminalReason) => {
      const { container } = render(
        <TimelineModeRenderer
          detailLevel="trajectory"
          runs={composeTimelineRuns([
            {
              ...base,
              kind: 'interaction',
              id: 'approval-receipt',
              eventId: 'approval-receipt',
              eventType: `interaction.${status}`,
              runSequence: 1,
              createdAt: '2026-08-19T00:00:00Z',
              interactionId: 'approval-1',
              interactionType: 'approval',
              prompt: 'Allow this tool?',
              status,
              reason,
              terminalReason,
            },
          ])}
        />
      );
      const row = container.querySelector(
        '[data-trace-category="input-required"]'
      ) as HTMLElement;
      const toggle = within(row).getByRole('button');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      for (const text of [
        i18next.t(`chat.run-terminal-reason-${terminalReason}`),
        `Recorded reason: ${reason}`,
      ]) {
        expect(within(row).getByText(text)).toHaveClass(
          '!text-ds-text-meta',
          'text-ds-ink-muted-default'
        );
      }
      expect(
        within(row).queryByRole('button', { name: 'Approve once' })
      ).toBeNull();
      expect(within(row).queryByText(reason)).toBeNull();
    }
  );

  it('shows a timed-out Run cause and its recorded detail verbatim in Detailed mode', () => {
    const detail = 'persisted_run_deadline_reached: model note "limit hit"';
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns([
          {
            ...base,
            kind: 'run_status',
            id: 'run-timed-out',
            eventId: 'run-timed-out',
            eventType: 'run.deadline_reached',
            runSequence: 1,
            createdAt: '2026-08-19T00:00:00Z',
            status: 'timed_out',
            terminalReason: 'deadline_exceeded',
            terminalDetail: detail,
          },
        ])}
      />
    );
    const view = within(container);
    const status = container.querySelector(
      '[data-detailed-status="timed_out"]'
    ) as HTMLElement;
    expect(status).toHaveClass('text-ds-text-status-error-default-default');
    expect(status.querySelector('svg')).toHaveClass(
      '!text-ds-text-status-error-default-default'
    );
    fireEvent.click(view.getByRole('button'));
    expect(
      view.getByText(i18next.t('chat.run-terminal-reason-deadline_exceeded'))
    ).toBeInTheDocument();
    expect(view.getByText(detail)).toHaveClass('text-ds-ink-muted-default');
  });

  it('names an earlier expiry of a timed-out Run without a Resume hint', () => {
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns([
          {
            ...base,
            kind: 'run_status',
            id: 'run-timed-out',
            eventId: 'run-timed-out',
            eventType: 'run.deadline_reached',
            runSequence: 1,
            createdAt: '2026-08-19T00:00:00Z',
            status: 'timed_out',
            terminalReason: 'approval_expired',
            terminalDetail: 'approval_expired',
          },
        ])}
      />
    );
    const view = within(container);
    fireEvent.click(view.getByRole('button'));
    expect(
      view.getByText(i18next.t('chat.run-terminal-reason-approval_expired'))
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/resume/i);
  });

  it('uses lightly tinted backgrounds with strong text for agent tags', () => {
    const agentNode: ChatProjectionNode = {
      ...base,
      kind: 'activity',
      id: 'agent-status',
      eventId: 'agent-status',
      eventType: 'agent.completed',
      runSequence: 1,
      createdAt: '2026-08-19T00:00:00Z',
      activityType: 'agent',
      phase: 'completed',
      status: 'completed',
      title: 'question_confirm_agent',
    };
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns([agentNode])}
      />
    );
    const agentTag = container.querySelector(
      '[data-trace-category="agent"] [data-trace-tag]'
    );

    expect(agentTag).toHaveClass(
      'bg-ds-category-purple-background-default',
      'text-ds-category-purple-text-strong'
    );
  });

  it('uses the same design-system status color for detailed labels and icons', () => {
    const cases = [
      [
        'completed',
        'text-ds-text-status-completed-default-default',
        '!text-ds-text-status-completed-default-default',
      ],
      [
        'running',
        'text-ds-text-status-running-default-default',
        '!text-ds-text-status-running-default-default',
      ],
      [
        'failed',
        'text-ds-text-status-error-default-default',
        '!text-ds-text-status-error-default-default',
      ],
      [
        'cancelling',
        'text-ds-text-status-cancelled-default-default',
        '!text-ds-text-status-cancelled-default-default',
      ],
      [
        'cancelled',
        'text-ds-text-status-cancelled-default-default',
        '!text-ds-text-status-cancelled-default-default',
      ],
    ] as const;

    cases.forEach(([status, labelTone, iconTone]) => {
      const { container, unmount } = render(
        <TimelineModeRenderer
          detailLevel="trajectory"
          runs={composeTimelineRuns(runStatusNodes(status))}
        />
      );
      const statusLabel = container.querySelector(
        `[data-detailed-status="${status}"]`
      ) as HTMLElement;

      expect(statusLabel).toHaveClass(labelTone);
      expect(statusLabel.querySelector('svg')).toHaveClass(iconTone);
      expect(statusLabel.querySelector('span')).toHaveClass(labelTone);
      unmount();
    });

    const { container } = render(
      <TimelineModeRenderer
        detailLevel="trajectory"
        runs={composeTimelineRuns(interactionNodes('requested'))}
      />
    );
    const inputStatus = container.querySelector(
      '[data-detailed-status="requested"]'
    ) as HTMLElement;

    expect(inputStatus).toHaveClass(
      'text-ds-text-status-pending-default-default'
    );
    expect(inputStatus.querySelector('svg')).toHaveClass(
      '!text-ds-text-status-pending-default-default'
    );
    expect(inputStatus.querySelector('span')).toHaveClass(
      'text-ds-text-status-pending-default-default'
    );
  });

  it('renders event-native Normal with the legacy work-log disclosure', () => {
    const runs = composeTimelineRuns(nodes('running'));
    const { container } = render(
      <TimelineModeRenderer detailLevel="narrative" runs={runs} />
    );

    expect(
      container.querySelector('[data-timeline-mode="narrative"]')
    ).toBeTruthy();
    expect(screen.getByText('Review the event timeline')).toBeInTheDocument();
    expect(screen.getByText('timeline-notes.md')).toHaveClass(
      '!text-ds-text-meta'
    );
    expect(screen.getByText(/Working on tasks for/)).toBeInTheDocument();
    expect(
      container.querySelector('[data-narrative-timeline]')
    ).toBeInTheDocument();

    // Narration is primary text; each call is a row whose detail stays folded
    // until asked for, like the legacy event log.
    expect(
      container.querySelector('[data-narrative-segment-narration]')
    ).toHaveClass('text-ds-ink-default-default');
    expect(screen.queryByText('Developer Agent')).toBeNull();
    expect(container.querySelector('[data-narrative-agent-group]')).toBeNull();
    expect(
      container.querySelector('[data-timeline-call-trigger]')
    ).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(
      container.querySelector('[data-timeline-call-trigger]') as HTMLElement
    );

    const tool = container.querySelector(
      '[data-timeline-call-id="call-1"]'
    ) as HTMLElement;
    const trigger = tool.querySelector(
      '[data-timeline-call-trigger]'
    ) as HTMLElement;
    expect(tool).toHaveAttribute('data-timeline-call-status', 'running');
    expect(tool).toHaveAttribute('data-timeline-call-executor', 'toolkit');
    expect(trigger.querySelectorAll('svg')).toHaveLength(2);
    expect(tool).toHaveAttribute('data-timeline-action-kind', 'inspect');
    expect(
      trigger.querySelector('[data-timeline-action-icon="inspect"]')
    ).toHaveClass('lucide-file-pen');
    expect(within(tool).getByText('Request')).toBeInTheDocument();
    expect(
      within(tool).getByText('src/components/ChatBox/index.tsx')
    ).toBeInTheDocument();
    expect(within(tool).getByText('Response')).toBeInTheDocument();
    expect(
      within(tool).getByText('Waiting for a response.')
    ).toBeInTheDocument();
  });

  it('offers the Run query for Edit and resend with its send time', () => {
    const onEditUserMessage = vi.fn();
    const runs = composeTimelineRuns(nodes('completed'));
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={runs}
        onEditUserMessage={onEditUserMessage}
      />
    );

    expect(container.querySelector('time')).toHaveAttribute(
      'datetime',
      '2026-08-19T00:00:00.000Z'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit and resend' }));
    expect(onEditUserMessage).toHaveBeenCalledWith({
      id: 'user-1',
      content: 'Review the event timeline',
      attaches: [
        expect.objectContaining({
          fileName: 'timeline-notes.md',
          filePath: 'uploads/timeline-notes.md',
        }),
      ],
    });
  });

  it('renders one live authored Step text slot', () => {
    const timelineNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'step',
        id: 'step-started',
        eventId: 'step-started',
        eventType: 'step.started',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:01Z',
        stepId: 'research-step',
        title: 'Research streaming rendering',
        status: 'running',
        phase: 'started',
        source: 'authored',
      },
      {
        ...base,
        kind: 'step',
        id: 'step-completed',
        eventId: 'step-completed',
        eventType: 'step.completed',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:02Z',
        stepId: 'research-step',
        title: 'Research streaming rendering',
        summary: 'Compiled the implementation strategy.',
        status: 'completed',
        phase: 'completed',
        source: 'authored',
      },
      runningRunStatus(3),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(timelineNodes)}
      />
    );
    const text = container.querySelector(
      '[data-narrative-segment-narration]'
    ) as HTMLElement;

    expect(text).toHaveTextContent('Compiled the implementation strategy.');
    expect(text).not.toHaveTextContent('Research streaming rendering');
    expect(
      container.querySelector('[data-narrative-segment-summary]')
    ).toBeNull();
  });

  it('indents a sub-step under its parent step', () => {
    const stepNode = (
      id: string,
      runSequence: number,
      stepId: string,
      title: string,
      parentStepId?: string
    ): ChatProjectionNode => ({
      ...base,
      kind: 'step',
      id,
      eventId: id,
      eventType: 'step.started',
      runSequence,
      createdAt: `2026-08-19T00:00:0${runSequence}Z`,
      stepId,
      title,
      status: 'running',
      phase: 'started',
      source: 'authored',
      parentStepId,
    });
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([
          stepNode('parent-step', 1, 'stp-parent', 'Plan the report'),
          stepNode(
            'child-step',
            2,
            'stp-child',
            'Review visual references',
            'stp-parent'
          ),
          runningRunStatus(3),
        ])}
      />
    );

    const parent = screen.getByText('Plan the report');
    const child = screen.getByText('Review visual references');
    expect(
      parent.closest(
        '[data-narrative-event-motion][data-narrative-parent-step-id]'
      )
    ).toBeNull();
    const nested = child.closest(
      '[data-narrative-event-motion][data-narrative-parent-step-id="stp-parent"]'
    );
    expect(nested).toHaveClass('ms-ds-16', 'border-s', 'border-solid');
    expect(
      container.querySelector('[data-narrative-timeline]')
    ).toContainElement(nested as HTMLElement);
  });

  it('keeps a correlated notice inside the real tool disclosure', () => {
    const timelineNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'activity',
        id: 'report-tool',
        eventId: 'report-tool',
        eventType: 'tool.completed',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:01Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'Draft report',
        input: 'Write report.md',
        output: 'Saved report.md',
        durationMs: 25,
        toolCallId: 'report-call',
        toolkitName: 'File Toolkit',
        methodName: 'write_file',
      },
      {
        ...base,
        kind: 'notice',
        id: 'report-notice',
        eventId: 'report-notice',
        eventType: 'notice.result',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:02Z',
        severity: 'success',
        title: 'Report completed',
        content: 'The markdown report is ready.',
        toolCallId: 'report-call',
      },
      runningRunStatus(3),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(timelineNodes)}
      />
    );

    openNarrativeSegments(container);
    const call = container.querySelector(
      '[data-timeline-call-id="report-call"]'
    ) as HTMLElement;
    fireEvent.click(
      call.querySelector('[data-timeline-call-trigger]') as HTMLElement
    );

    expect(container.querySelector('[data-narrative-notice-id]')).toBeNull();
    const details = call.querySelector(
      '[data-tool-details-scroll]'
    ) as HTMLElement;
    const input = call.querySelector('[data-tool-input]') as HTMLElement;
    const output = call.querySelector('[data-tool-output]') as HTMLElement;
    const description = call.querySelector(
      '[data-tool-description]'
    ) as HTMLElement;
    const content = call.querySelector(
      '[data-timeline-call-content]'
    ) as HTMLElement;
    const indent = call.querySelector('[data-task-log-indent]') as HTMLElement;
    const trigger = call.querySelector(
      '[data-timeline-call-trigger]'
    ) as HTMLElement;

    // The detail is only the request/response box: no repeated title, status,
    // or duration line above it.
    expect(content.children).toHaveLength(1);
    expect(content.firstElementChild).toContainElement(details);
    expect(call).not.toHaveTextContent('Completed in 25 ms');
    expect(description).toHaveTextContent('The markdown report is ready.');
    expect(description).toHaveClass('!text-ds-text-meta');
    expect(content.parentElement).toHaveClass(
      'grid-cols-[auto_minmax(0,1fr)]',
      'gap-x-ds-6'
    );
    expect(indent).toHaveClass('w-ds-icon-main');
    expect(details).toHaveClass(
      'scrollbar-always-visible',
      'max-h-[300px]',
      'overflow-y-auto'
    );
    expect(within(input).getByText('Request')).not.toHaveClass('uppercase');
    expect(within(output).getByText('Response')).not.toHaveClass('uppercase');
    expect(within(input).getByText('Write report.md')).toHaveClass(
      'font-code',
      '!text-ds-text-meta'
    );
    expect(within(output).getByText('Saved report.md')).toHaveClass(
      'font-code',
      '!text-ds-text-meta'
    );
    expect(details.children[0]).toBe(description);
    expect(details.children[1]).toBe(input);
    expect(details.children[2]).toBe(output);
    expect(trigger.children[0]).toHaveAttribute(
      'data-timeline-action-icon',
      'write'
    );
    expect(trigger.children[1]).toHaveClass('!text-ds-text-base');
    expect(trigger.children[2]).toHaveAttribute('data-timeline-call-chevron');
  });

  it('shows a single call as its own row with a hover-only chevron', () => {
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(nodes('running'))}
      />
    );
    const trigger = container.querySelector(
      '[data-timeline-call-trigger]'
    ) as HTMLElement;
    const chevron = trigger.querySelector(
      '[data-timeline-call-chevron]'
    ) as HTMLElement;

    expect(
      container.querySelector('[data-narrative-segment-trigger]')
    ).toBeNull();
    expect(trigger).toHaveTextContent('Reading files');
    expect(trigger).toHaveClass('group', 'gap-ds-6', 'py-ds-2');
    expect(chevron).toHaveClass(
      'opacity-0',
      'group-hover:opacity-100',
      'group-focus-visible:opacity-100'
    );

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(chevron).toHaveClass('rotate-90', 'opacity-100');
  });

  it('counts consecutive repeats on one row and keeps their order inside', () => {
    const calls = [
      normalToolActivity({
        id: 'count-first',
        runSequence: 1,
        status: 'completed',
        title: 'Inspect first file',
      }),
      normalToolActivity({
        id: 'count-second',
        runSequence: 2,
        status: 'completed',
        title: 'Inspect second file',
      }),
      normalToolActivity({
        id: 'count-third',
        runSequence: 3,
        status: 'completed',
        title: 'Inspect third file',
      }),
      runningRunStatus(9),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(calls)}
      />
    );
    const timeline = container.querySelector(
      '[data-narrative-timeline]'
    ) as HTMLElement;
    const groupTrigger = container.querySelector(
      '[data-narrative-segment-trigger]'
    ) as HTMLElement;

    expect(timeline).toHaveClass('gap-ds-stack-related', 'py-ds-8');
    expect(groupTrigger).toHaveAttribute(
      'data-narrative-segment-call-count',
      '3'
    );
    expect(groupTrigger).toHaveTextContent('Read files · 3 events');
    expect(groupTrigger).toHaveClass('group', 'gap-ds-6', 'py-ds-2');
    expect(
      groupTrigger.querySelector('[data-narrative-segment-chevron]')
    ).toHaveClass('opacity-0', 'group-hover:opacity-100');

    fireEvent.click(groupTrigger);

    const children = container.querySelector(
      '[data-narrative-segment-calls]'
    ) as HTMLElement;
    const childTriggers = [
      ...children.querySelectorAll('[data-timeline-call-trigger]'),
    ];
    expect(children).toHaveClass('gap-ds-4', 'pt-ds-4');
    expect(childTriggers.map((trigger) => trigger.textContent?.trim())).toEqual(
      ['Inspect first file', 'Inspect second file', 'Inspect third file']
    );
  });

  it('leads each row with its toolkit icon and falls back to the action icon', () => {
    const calls = [
      normalToolActivity({
        id: 'icon-file',
        runSequence: 1,
        status: 'completed',
        methodName: 'write_file',
      }),
      normalToolActivity({
        id: 'icon-terminal',
        runSequence: 2,
        status: 'completed',
        toolkitName: 'Terminal Toolkit',
        methodName: 'shell_exec',
      }),
      normalToolActivity({
        id: 'icon-memory',
        runSequence: 3,
        status: 'completed',
        toolkitName: 'Memory Toolkit',
        methodName: 'search_project_history',
      }),
      normalToolActivity({
        id: 'icon-todo',
        runSequence: 4,
        status: 'completed',
        toolkitName: 'TodoToolkit',
        methodName: 'todo_write',
      }),
      normalToolActivity({
        id: 'icon-unknown',
        runSequence: 5,
        status: 'completed',
        toolkitName: 'Custom Toolkit',
        methodName: 'google_search',
      }),
      runningRunStatus(9),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(calls)}
      />
    );
    const iconFor = (id: string) =>
      container
        .querySelector(
          `[data-timeline-call-id="${id}"] [data-timeline-call-trigger] > svg`
        )
        ?.getAttribute('class');

    expect(iconFor('icon-file')).toContain('lucide-file-pen');
    expect(iconFor('icon-terminal')).toContain('lucide-terminal');
    expect(iconFor('icon-memory')).toContain('lucide-database');
    expect(iconFor('icon-todo')).toContain('lucide-list-todo');
    expect(iconFor('icon-unknown')).toContain('lucide-search');
    expect(iconFor('icon-file')).toContain('size-ds-icon-md');
  });

  it('renders one live-status disclosure for each explicitly delegated agent', () => {
    const delegatedCall = (
      id: string,
      runSequence: number,
      status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled',
      subagentName: string
    ) =>
      normalToolActivity({
        id,
        runSequence,
        status,
        title: `Delegate to ${subagentName}`,
        toolkitName: 'Agent Toolkit',
        methodName: 'agent_run_subagent',
        subagentInvocation: true,
        subagentType: subagentName.toLowerCase().split(' ')[0],
        subagentName,
        subagentStatus: status,
        subagentAgentId: `${id}-agent`,
        agentProvider: 'gemini_agents',
        agentModel: 'gemini-2.5-pro',
        input: `Brief for ${subagentName}`,
        output: status === 'completed' ? `${subagentName} result` : undefined,
      });
    const timelineNodes = [
      delegatedCall('subagent-created', 1, 'pending', 'Research Agent'),
      normalToolActivity({
        id: 'ordinary-agent-named-tool',
        runSequence: 2,
        status: 'completed',
        title: 'agent_run_subagent health check',
        toolkitName: 'Agent Toolkit',
        methodName: 'agent_run_subagent',
      }),
      delegatedCall('subagent-working', 3, 'running', 'Browser Agent'),
      delegatedCall('subagent-finished', 4, 'completed', 'Document Agent'),
      delegatedCall('subagent-failed', 5, 'failed', 'Reviewer Agent'),
      delegatedCall('subagent-cancelled', 6, 'cancelled', 'Builder Agent'),
      runningRunStatus(9),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(timelineNodes)}
      />
    );
    const rows = [
      ...container.querySelectorAll('[data-narrative-subagent-row]'),
    ] as HTMLElement[];
    const ordinaryCall = container.querySelector(
      '[data-timeline-call-id="ordinary-agent-named-tool"]'
    ) as HTMLElement;

    expect(rows).toHaveLength(5);
    expect(
      rows.map((row) =>
        row
          .querySelector('[data-narrative-subagent-status-label]')
          ?.textContent?.trim()
      )
    ).toEqual(['Created', 'Working on it', 'Finished', 'Failed', 'Cancelled']);
    const triggers = rows.map(
      (row) =>
        row.querySelector('[data-narrative-subagent-trigger]') as HTMLElement
    );
    expect(
      triggers.map((trigger) => trigger.getAttribute('aria-label'))
    ).toEqual([
      'Research Agent · Created',
      'Browser Agent · Working on it',
      'Document Agent · Finished',
      'Reviewer Agent · Failed',
      'Builder Agent · Cancelled',
    ]);
    rows.forEach((row) => {
      const avatar = row.querySelector('[data-agent-avatar]');
      const name = row.querySelector('[data-narrative-subagent-name]');
      const trigger = row.querySelector('[data-narrative-subagent-trigger]');
      expect(row).toHaveClass('flex', 'w-full', 'items-start');
      expect(avatar).toBeInTheDocument();
      expect(avatar).toHaveClass('rounded-sm');
      expect(name).not.toHaveClass('flex-1');
      expect(trigger).toHaveAttribute('aria-expanded');
      expect(trigger).toHaveClass('gap-ds-6', 'py-ds-4');
    });
    expect(
      rows[0]!.querySelector('[data-agent-avatar="gemini"]')
    ).toBeInTheDocument();

    // Classification is explicit: a similarly named ordinary tool remains an
    // ordinary call row, between its projected neighbours.
    expect(ordinaryCall).toHaveTextContent('agent_run_subagent health check');
    expect(
      rows[0]!.compareDocumentPosition(ordinaryCall) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      ordinaryCall.compareDocumentPosition(rows[1]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    const finishedTrigger = rows[2]!.querySelector(
      '[data-narrative-subagent-trigger]'
    ) as HTMLElement;
    expect(finishedTrigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(finishedTrigger);
    expect(finishedTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(rows[2]!).getByText('Brief for Document Agent')
    ).toBeInTheDocument();
    expect(
      within(rows[2]!).getByText('Document Agent result')
    ).toBeInTheDocument();

    const failedTrigger = rows[3]!.querySelector(
      '[data-narrative-subagent-trigger]'
    ) as HTMLElement;
    expect(failedTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(rows[3]!).getByText('No failure details were recorded.')
    ).toBeInTheDocument();

    expect(ordinaryCall).toHaveAttribute(
      'data-timeline-action-kind',
      'generic'
    );
  });

  it('keeps the event subagent identity aligned with the Session summary identity', () => {
    const timelineNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'step',
        id: 'delegated-step',
        eventId: 'delegated-step',
        eventType: 'step.started',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:01Z',
        stepId: 'delegated-step-1',
        title: 'Research personal-training UX patterns',
        status: 'running',
        phase: 'started',
        source: 'authored',
      },
      normalToolActivity({
        id: 'subagent-identity',
        runSequence: 2,
        title: 'Start delegated research',
        toolCallId: 'a',
        stepId: 'delegated-step-1',
        subagentInvocation: true,
        subagentType: 'fitness_researcher',
        subagentName: 'Fitness UX Researcher',
        subagentStatus: 'running',
        subagentAgentId: 'b',
      }),
      runningRunStatus(3),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(timelineNodes)}
      />
    );
    const row = container.querySelector(
      '[data-narrative-subagent-row]'
    ) as HTMLElement;

    expect(
      within(row).getByRole('button', {
        name: 'Fitness UX Researcher · Working on it',
      })
    ).toBeInTheDocument();
    expect(row.querySelector('[data-agent-avatar="subagent-dog"]')).toHaveClass(
      'rounded-sm'
    );
    expect(
      within(row).getByText('Research personal-training UX patterns')
    ).toBeInTheDocument();
  });

  it('does not append a redundant activity row after running timeline content', () => {
    const runningRuns = composeTimelineRuns(nodes('running'));
    const { container, rerender } = render(
      <TimelineModeRenderer detailLevel="narrative" runs={runningRuns} />
    );

    expect(container.querySelector('[data-run-activity-indicator]')).toBeNull();
    expect(screen.queryByText('Eigent is working…')).toBeNull();

    rerender(
      <TimelineModeRenderer detailLevel="trajectory" runs={runningRuns} />
    );
    expect(container.querySelector('[data-run-activity-indicator]')).toBeNull();
    expect(screen.queryByText('Eigent is working…')).toBeNull();
  });

  it('keeps Preparing visible until the narrative work band can render', () => {
    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([runningRunStatus(1)])}
      />
    );

    expect(screen.getByText('Preparing to start tasks')).toBeInTheDocument();
    expect(container.querySelector('[data-narrative-run-work-log]')).toBeNull();

    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([
          normalToolActivity({ id: 'first-work', runSequence: 2 }),
          runningRunStatus(3),
        ])}
      />
    );

    expect(screen.queryByText('Preparing to start tasks')).toBeNull();
    expect(
      container.querySelector('[data-narrative-run-work-log]')
    ).toBeInTheDocument();
    const workLog = container.querySelector(
      '[data-narrative-run-work-log]'
    ) as HTMLElement;
    const trigger = workLog.querySelector(
      'button[aria-expanded]'
    ) as HTMLElement;
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger.querySelector('svg')).toHaveClass(
      'opacity-0',
      'group-hover:opacity-100'
    );
    fireEvent.click(trigger);
    expect(trigger.querySelector('svg')).not.toHaveClass('opacity-0');
  });

  it('keeps Preparing visible while the Workforce planner streams its draft', () => {
    render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([
          {
            ...base,
            kind: 'activity',
            id: 'planner-draft',
            eventId: 'planner-draft',
            runSequence: 1,
            legacyStep: 'decompose_text',
            activityType: 'work_log',
            title: 'I will split it.\n\n<tasks>\n<task>Write the list',
            status: 'running',
          },
          runningRunStatus(2),
        ])}
      />
    );

    expect(screen.getByText('Preparing to start tasks')).toBeInTheDocument();
    expect(screen.queryByText(/I will split it|<task>/)).toBeNull();
  });

  it('highlights only the latest running tool and hands off when it completes', () => {
    const firstTool = normalToolActivity({
      id: 'concurrent-read-start',
      runSequence: 1,
      methodName: 'read_file',
      title: 'Read the repository index',
      toolCallId: 'concurrent-read',
    });
    const secondTool = normalToolActivity({
      id: 'concurrent-write-start',
      runSequence: 2,
      methodName: 'write_file',
      title: 'Write the audit notes',
      toolCallId: 'concurrent-write',
    });
    const activeNodes = [firstTool, secondTool, runningRunStatus(9)];
    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(activeNodes)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    openNarrativeSegments(container);

    const first = container.querySelector(
      '[data-timeline-call-id="concurrent-read"]'
    ) as HTMLElement;
    const second = container.querySelector(
      '[data-timeline-call-id="concurrent-write"]'
    ) as HTMLElement;

    expect(first).toHaveAttribute('data-timeline-call-status', 'running');
    expect(second).toHaveAttribute('data-timeline-call-status', 'running');
    expect(first).not.toHaveAttribute('data-timeline-call-highlighted');
    expect(second).toHaveAttribute('data-timeline-call-highlighted', 'true');
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(1);
    // A running row with no request yet has nothing to reveal, so it stays a
    // plain line that only shimmers instead of opening an empty detail.
    for (const row of [first, second]) {
      expect(row.querySelector('[data-timeline-call-trigger]')).toBeNull();
      expect(row.querySelector('[data-timeline-call-line]')).not.toBeNull();
      expect(row.querySelector('button')).toBeNull();
    }

    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([
          firstTool,
          secondTool,
          normalToolActivity({
            id: 'concurrent-write-complete',
            runSequence: 3,
            status: 'completed',
            methodName: 'write_file',
            title: 'Write the audit notes',
            toolCallId: 'concurrent-write',
          }),
          runningRunStatus(9),
        ])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    const updatedFirst = container.querySelector(
      '[data-timeline-call-id="concurrent-read"]'
    ) as HTMLElement;
    const updatedSecond = container.querySelector(
      '[data-timeline-call-id="concurrent-write"]'
    ) as HTMLElement;
    expect(updatedFirst).toHaveAttribute(
      'data-timeline-call-highlighted',
      'true'
    );
    expect(updatedSecond).not.toHaveAttribute('data-timeline-call-highlighted');
    expect(updatedSecond).toHaveAttribute(
      'data-timeline-call-status',
      'completed'
    );
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(1);
  });

  it('renders running reasoning activity in the default text color without shimmer', () => {
    const reasoningNode: ChatProjectionNode = {
      ...base,
      kind: 'activity',
      id: 'readme-reasoning',
      eventId: 'readme-reasoning',
      eventType: 'work_log.progress',
      runSequence: 1,
      createdAt: '2026-08-19T00:00:00Z',
      activityType: 'work_log',
      phase: 'progress',
      status: 'running',
      title: 'Searching for README files in the project',
    };
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([reasoningNode, runningRunStatus(9)])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    const reasoning = screen.getByText(
      'Searching for README files in the project'
    );
    expect(reasoning).toHaveClass('text-ds-ink-default-default');
    expect(reasoning).not.toHaveClass(
      'text-ds-ink-subtle-default',
      'shiny-text'
    );
    expect(container.querySelector('.shiny-text')).toBeNull();
  });

  it('moves the only repeated-tool shimmer from the closed group to the latest child', () => {
    const repeatedTools = [
      normalToolActivity({
        id: 'repeat-one',
        runSequence: 1,
        title: 'Search the first README',
        toolCallId: 'repeat-one',
      }),
      normalToolActivity({
        id: 'repeat-two',
        runSequence: 2,
        title: 'Search the second README',
        toolCallId: 'repeat-two',
      }),
      runningRunStatus(9),
    ];
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(repeatedTools)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    // Two identical consecutive calls form one segment. While it is folded the
    // shimmer sits on the segment label; opening it hands the shimmer to the
    // call that actually owns it, so exactly one indicator shows either way.
    const segmentTrigger = container.querySelector(
      '[data-narrative-segment-trigger]'
    ) as HTMLElement;
    expect(segmentTrigger.querySelector('.shiny-text')).toBeInTheDocument();
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(1);

    fireEvent.click(segmentTrigger);

    const latest = container.querySelector(
      '[data-timeline-call-id="repeat-two"]'
    ) as HTMLElement;
    expect(segmentTrigger.querySelector('.shiny-text')).toBeNull();
    expect(latest).toHaveAttribute('data-timeline-call-highlighted', 'true');
    expect(latest.querySelector('.shiny-text')).toBeInTheDocument();
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(1);
  });

  it('animates the work-log lifecycle when the first live event arrives', () => {
    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([runningRunStatus(9)])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );
    expect(container.querySelector('[data-narrative-run-motion]')).toBeNull();

    const liveRuns = composeTimelineRuns([
      normalToolActivity({ id: 'first-live-event', runSequence: 1 }),
      runningRunStatus(9),
    ]);
    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={liveRuns}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    const workLogMotion = container.querySelector(
      '[data-narrative-run-motion="standard"]'
    ) as HTMLElement;
    expect(workLogMotion).toHaveAttribute('data-narrative-run-work-log');
    expect(workLogMotion).toHaveAttribute(
      'data-narrative-run-motion-id',
      liveRuns[0]!.id
    );
    expect(workLogMotion).toHaveStyle({ opacity: '0' });
    expect(workLogMotion.style.transform).toBe('');
    expect(
      workLogMotion.querySelector('[data-timeline-call-id="first-live-event"]')
    ).toBeInTheDocument();
    expect(
      workLogMotion.querySelector('[data-narrative-event-motion]')
    ).toBeInTheDocument();
  });

  it('marks event entries as reduced when reduced motion is requested', () => {
    motionPreference.reduced = true;
    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([
          normalToolActivity({ id: 'reduced-motion', runSequence: 1 }),
          runningRunStatus(9),
        ])}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    expect(
      container.querySelector('[data-narrative-run-motion="reduced"]')
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-narrative-run-motion="standard"]')
    ).toBeNull();
  });

  it('renders tool calls as status-free accordions and colors failures as errors', () => {
    const toolNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'activity',
        id: 'success-tool',
        eventId: 'success-tool',
        eventType: 'tool.completed',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:00Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'Success Toolkit · Read',
        output: 'Safe response value',
        toolCallId: 'success-tool',
        toolkitName: 'Success Toolkit',
        methodName: 'Read',
      },
      {
        ...base,
        kind: 'activity',
        id: 'failed-tool',
        eventId: 'failed-tool',
        eventType: 'tool.failed',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:01Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'failed',
        title: 'Failure Toolkit · Write',
        toolCallId: 'failed-tool',
        toolkitName: 'Failure Toolkit',
        methodName: 'Write',
      },
      {
        ...base,
        kind: 'activity',
        id: 'timed-out-tool',
        eventId: 'timed-out-tool',
        eventType: 'tool.timed_out',
        runSequence: 3,
        createdAt: '2026-08-19T00:00:02Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'timed_out',
        title: 'Timeout Toolkit · Fetch',
        toolCallId: 'timed-out-tool',
        toolkitName: 'Timeout Toolkit',
        methodName: 'Fetch',
      },
      {
        ...base,
        kind: 'activity',
        id: 'unknown-tool',
        eventId: 'unknown-tool',
        eventType: 'tool.outcome_unknown',
        runSequence: 4,
        createdAt: '2026-08-19T00:00:03Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'outcome_unknown',
        title: 'Unknown Toolkit · Execute',
        toolCallId: 'unknown-tool',
        toolkitName: 'Unknown Toolkit',
        methodName: 'Execute',
      },
      {
        ...base,
        kind: 'run_status',
        id: 'tool-status-run',
        eventId: 'tool-status-run',
        eventType: 'run.running',
        runSequence: 5,
        createdAt: '2026-08-19T00:00:04Z',
        status: 'running',
      },
    ];

    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(toolNodes)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    openNarrativeSegments(container);

    const success = container.querySelector(
      '[data-timeline-call-id="success-tool"]'
    ) as HTMLElement;
    const successTrigger = success.querySelector(
      '[data-timeline-call-trigger]'
    ) as HTMLElement;
    expect(successTrigger).not.toHaveClass(
      'text-ds-text-status-error-default-default'
    );
    expect(successTrigger.querySelectorAll('svg')).toHaveLength(2);
    fireEvent.click(successTrigger);
    expect(within(success).queryByText('Request')).not.toBeInTheDocument();
    expect(
      within(success).queryByText('No request was recorded for this event.')
    ).not.toBeInTheDocument();
    expect(within(success).getByText('Response')).toBeInTheDocument();
    expect(
      within(success).getByText('Safe response value')
    ).toBeInTheDocument();

    for (const status of ['failed', 'timed_out', 'outcome_unknown']) {
      const tool = container.querySelector(
        '[data-timeline-call-status="' + status + '"]'
      ) as HTMLElement;
      const line = tool.querySelector(
        '[data-timeline-call-line]'
      ) as HTMLElement;
      expect(line).toHaveClass('text-ds-text-status-error-default-default');
      expect(line.querySelectorAll('svg')).toHaveLength(1);
      expect(tool.querySelector('[data-timeline-call-trigger]')).toBeNull();
    }
  });

  it('renders single-agent Normal as one flat chronological event list', () => {
    const chronologicalNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'plan',
        id: 'plan-1',
        eventId: 'plan-1',
        eventType: 'plan.created',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:00Z',
        status: 'active',
        title: 'Plan',
        tasks: [],
      },
      {
        ...base,
        kind: 'message',
        id: 'reasoning-before',
        eventId: 'reasoning-before',
        eventType: 'message.completed',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:01Z',
        role: 'assistant',
        purpose: 'narration',
        status: 'complete',
        content: 'I will search two indexes first.',
        agentName: 'single_agent',
      },
      ...['first', 'second'].map((suffix, index): ChatProjectionNode => ({
        ...base,
        kind: 'activity',
        id: `search-${suffix}`,
        eventId: `search-${suffix}`,
        eventType: 'tool.completed',
        runSequence: index + 3,
        createdAt: `2026-08-19T00:00:0${index + 2}Z`,
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'WebFetchToolkit · Search',
        toolCallId: `search-${suffix}`,
        toolkitName: 'WebFetchToolkit',
        methodName: 'Search',
      })),
      {
        ...base,
        kind: 'message',
        id: 'reasoning-between',
        eventId: 'reasoning-between',
        eventType: 'message.completed',
        runSequence: 5,
        createdAt: '2026-08-19T00:00:04Z',
        role: 'assistant',
        purpose: 'narration',
        status: 'complete',
        content: 'The first indexes disagree, so I need your input.',
      },
      {
        ...base,
        kind: 'interaction',
        id: 'permission-request',
        eventId: 'permission-request',
        eventType: 'approval.requested',
        runSequence: 6,
        createdAt: '2026-08-19T00:00:05Z',
        interactionId: 'approval:search-third',
        interactionType: 'approval',
        status: 'requested',
        prompt: 'Allow another search?',
      },
      {
        ...base,
        kind: 'activity',
        id: 'search-third',
        eventId: 'search-third',
        eventType: 'tool.completed',
        runSequence: 7,
        createdAt: '2026-08-19T00:00:06Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'WebFetchToolkit · Search',
        toolCallId: 'search-third',
        toolkitName: 'WebFetchToolkit',
        methodName: 'Search',
      },
      {
        ...base,
        kind: 'activity',
        id: 'system-event',
        eventId: 'system-event',
        eventType: 'agent.completed',
        runSequence: 8,
        createdAt: '2026-08-19T00:00:07Z',
        activityType: 'agent',
        phase: 'completed',
        status: 'completed',
        title: 'Agent finished',
      },
    ];

    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(chronologicalNodes)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    expect(
      container.querySelector('[data-narrative-timeline]')
    ).toBeInTheDocument();

    // Reasoning, then the interrupt it triggered, then the work that followed.
    // Narrative keeps source order; it only changes how each item is drawn.
    const reasoning = screen.getByText(
      'The first indexes disagree, so I need your input.'
    );
    const permission = container.querySelector(
      '[data-timeline-call-executor="human"]'
    ) as HTMLElement;
    const thirdTool = container.querySelector(
      '[data-timeline-call-id="search-third"]'
    ) as HTMLElement;

    expect(permission).toBeInTheDocument();
    expect(
      reasoning.compareDocumentPosition(permission) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      permission.compareDocumentPosition(thirdTool) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // Agent lifecycle frames supply identity metadata, never timeline rows.
    expect(screen.queryByText('Agent finished')).toBeNull();
  });

  it('nests each workforce agent in its own accordion', () => {
    const workforceNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'message',
        id: 'alpha-narration',
        eventId: 'alpha-narration',
        eventType: 'message.completed',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:01Z',
        role: 'assistant',
        purpose: 'narration',
        status: 'complete',
        content: 'Alpha will search first.',
        agentId: 'alpha',
        agentName: 'Alpha Agent',
      },
      {
        ...base,
        kind: 'activity',
        id: 'alpha-search',
        eventId: 'alpha-search',
        eventType: 'tool.completed',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:02Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'WebFetchToolkit · Search',
        toolCallId: 'alpha-search',
        toolkitName: 'WebFetchToolkit',
        methodName: 'Search',
        agentId: 'alpha',
        agentName: 'Alpha Agent',
      },
      {
        ...base,
        kind: 'message',
        id: 'beta-narration',
        eventId: 'beta-narration',
        eventType: 'message.completed',
        runSequence: 3,
        createdAt: '2026-08-19T00:00:03Z',
        role: 'assistant',
        purpose: 'narration',
        status: 'complete',
        content: 'Beta will write the notes.',
        agentId: 'beta',
        agentName: 'Beta Agent',
      },
      {
        ...base,
        kind: 'run_status',
        id: 'run-running',
        eventId: 'run-running',
        eventType: 'run.running',
        runSequence: 4,
        createdAt: '2026-08-19T00:00:04Z',
        status: 'running',
      },
    ];

    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(workforceNodes)}
        sessionMode={SessionMode.WORKFORCE}
      />
    );

    const groups = [
      ...container.querySelectorAll('[data-narrative-agent-group]'),
    ].map((element) => element.getAttribute('data-narrative-agent-group'));
    expect(groups).toEqual(['Alpha Agent', 'Beta Agent']);
    expect(
      screen.queryByText('Alpha will search first.')
    ).not.toBeInTheDocument();
    expect(screen.getByText('Beta will write the notes.')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Alpha Agent' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.getByRole('button', { name: 'Beta Agent' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        paused
        runs={composeTimelineRuns(workforceNodes)}
        sessionMode={SessionMode.WORKFORCE}
      />
    );
    expect(screen.getByRole('button', { name: 'Alpha Agent' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.getByRole('button', { name: 'Beta Agent' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(workforceNodes)}
        sessionMode={SessionMode.WORKFORCE}
      />
    );
    expect(screen.getByRole('button', { name: 'Alpha Agent' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Alpha Agent' }));
    expect(screen.getByText('Alpha will search first.')).toBeInTheDocument();
  });

  it.each(['completed', 'failed', 'cancelled', 'interrupted'] as const)(
    'shows terminal %s Run artifacts without a final assistant response',
    (status) => {
      const artifact = nodes('completed').find(
        (node) => node.kind === 'artifact'
      )!;
      const terminalStatus: ChatProjectionNode = {
        ...base,
        kind: 'run_status',
        id: `run-${status}`,
        eventId: `run-${status}`,
        eventType: `run.${status}`,
        runSequence: 6,
        createdAt: '2026-08-19T00:00:05Z',
        status,
      };

      render(
        <TimelineModeRenderer
          detailLevel="narrative"
          runs={composeTimelineRuns([artifact, terminalStatus])}
        />
      );

      expect(screen.getByText('Edited 1 file')).toBeInTheDocument();
    }
  );

  it('keeps approvals at their chronological position after a repeated event group', () => {
    const approvalNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'activity',
        id: 'mcp-call-1-start',
        eventId: 'mcp-call-1-start',
        eventType: 'tool.started',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:00Z',
        activityType: 'tool',
        phase: 'started',
        status: 'running',
        title: 'MCPToolkit · Execute_action one',
        toolCallId: 'mcp-call-1',
        toolkitName: 'MCPToolkit',
        methodName: 'Execute_action',
      },
      {
        ...base,
        kind: 'activity',
        id: 'mcp-call-2-start',
        eventId: 'mcp-call-2-start',
        eventType: 'tool.started',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:01Z',
        activityType: 'tool',
        phase: 'started',
        status: 'running',
        title: 'MCPToolkit · Execute_action two',
        toolCallId: 'mcp-call-2',
        toolkitName: 'MCPToolkit',
        methodName: 'Execute_action',
      },
      {
        ...base,
        kind: 'interaction',
        id: 'approval-call-1',
        eventId: 'approval-call-1',
        eventType: 'approval.decided',
        runSequence: 3,
        createdAt: '2026-08-19T00:00:02Z',
        interactionId: 'approval:mcp-call-1',
        interactionType: 'approval',
        status: 'responded',
        prompt: 'Allow the first MCP action?',
        response: 'approved',
      },
      {
        ...base,
        kind: 'interaction',
        id: 'approval-call-2',
        eventId: 'approval-call-2',
        eventType: 'approval.decided',
        runSequence: 4,
        createdAt: '2026-08-19T00:00:03Z',
        interactionId: 'approval:mcp-call-2',
        interactionType: 'approval',
        status: 'responded',
        prompt: 'Allow the second MCP action?',
        response: 'rejected',
      },
      {
        ...base,
        kind: 'activity',
        id: 'mcp-call-1-end',
        eventId: 'mcp-call-1-end',
        eventType: 'tool.completed',
        runSequence: 5,
        createdAt: '2026-08-19T00:00:04Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'MCPToolkit · Execute_action one',
        toolCallId: 'mcp-call-1',
        toolkitName: 'MCPToolkit',
        methodName: 'Execute_action',
      },
      {
        ...base,
        kind: 'activity',
        id: 'mcp-call-2-end',
        eventId: 'mcp-call-2-end',
        eventType: 'tool.completed',
        runSequence: 6,
        createdAt: '2026-08-19T00:00:05Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'MCPToolkit · Execute_action two',
        toolCallId: 'mcp-call-2',
        toolkitName: 'MCPToolkit',
        methodName: 'Execute_action',
      },
      {
        ...base,
        kind: 'run_status',
        id: 'approval-run-running',
        eventId: 'approval-run-running',
        eventType: 'run.running',
        runSequence: 7,
        createdAt: '2026-08-19T00:00:06Z',
        status: 'running',
      },
    ];

    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(approvalNodes)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );

    const toolSegment = container.querySelector(
      '[data-narrative-repeated-calls]'
    ) as HTMLElement;
    const receipts = container.querySelectorAll(
      '[data-timeline-call-executor="human"]'
    );

    // Both decisions are recorded like tool calls, with the human as the
    // executor, and neither is counted into the repeated row before them.
    expect(toolSegment).toHaveTextContent('2 events');
    expect(receipts).toHaveLength(2);
    expect(
      within(receipts[0] as HTMLElement).getByText('You · Allowed')
    ).toBeInTheDocument();
    expect(
      within(receipts[1] as HTMLElement).getByText('You · Rejected')
    ).toBeInTheDocument();
    expect(
      toolSegment.compareDocumentPosition(receipts[0]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      receipts[0]!.compareDocumentPosition(receipts[1]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    openNarrativeSegments(container);
    expect(
      container.querySelector('[data-timeline-call-id="mcp-call-1"]')
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-timeline-call-id="mcp-call-2"]')
    ).toBeInTheDocument();
  });

  it('keeps a human question after its triggering tool in the same agent block', () => {
    const humanToolNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'activity',
        id: 'human-tool-start',
        eventId: 'human-tool-start',
        eventType: 'legacy.activate_toolkit',
        legacyStep: 'activate_toolkit',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:00Z',
        activityType: 'tool',
        phase: 'started',
        status: 'running',
        title: 'Human Toolkit · Ask human via gui',
        input: 'Which mesh should be the reference?',
        agentName: 'single_agent',
        taskId: 'task-1',
        toolkitName: 'Human Toolkit',
        methodName: 'Ask human via gui',
      },
      {
        ...base,
        kind: 'interaction',
        id: 'mesh-choice',
        eventId: 'mesh-choice',
        eventType: 'interaction.resolved',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:01Z',
        interactionId: 'mesh-choice',
        interactionType: 'question',
        status: 'responded',
        prompt: 'Which mesh should be the reference?',
        response: 'Use the right hemisphere',
      },
      {
        ...base,
        kind: 'activity',
        id: 'human-tool-end',
        eventId: 'human-tool-end',
        eventType: 'legacy.deactivate_toolkit',
        legacyStep: 'deactivate_toolkit',
        runSequence: 3,
        createdAt: '2026-08-19T00:00:02Z',
        activityType: 'tool',
        phase: 'completed',
        status: 'completed',
        title: 'Human Toolkit · Ask human via gui',
        output: 'Use the right hemisphere',
        agentName: 'single_agent',
        taskId: 'task-1',
        toolkitName: 'Human Toolkit',
        methodName: 'Ask human via gui',
      },
      {
        ...base,
        kind: 'run_status',
        id: 'human-run-running',
        eventId: 'human-run-running',
        eventType: 'run.running',
        runSequence: 4,
        createdAt: '2026-08-19T00:00:03Z',
        status: 'running',
      },
    ];

    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(humanToolNodes)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );
    const timeline = container.querySelector(
      '[data-narrative-timeline]'
    ) as HTMLElement;
    const tool = timeline.querySelector(
      '[data-timeline-call-executor="toolkit"]'
    ) as HTMLElement;
    const receipt = timeline.querySelector(
      '[data-timeline-call-executor="human"]'
    ) as HTMLElement;

    expect(tool).toBeInTheDocument();
    expect(receipt).toBeInTheDocument();
    expect(within(receipt).getByText('You · Answered')).toBeInTheDocument();

    // The answer is the response half of a human-executed call, so it reads
    // through the same Request/Response disclosure a tool call uses.
    fireEvent.click(
      receipt.querySelector('[data-timeline-call-trigger]') as HTMLElement
    );
    expect(within(receipt).getByText('Question')).toBeInTheDocument();
    expect(within(receipt).getByText('Answer')).toBeInTheDocument();
    expect(
      within(receipt).getByText('Use the right hemisphere')
    ).toBeInTheDocument();
    expect(
      tool.compareDocumentPosition(receipt) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('credits the command line, not the user, for decisions sent from eigent', () => {
    const cliDecisionNodes: ChatProjectionNode[] = [
      {
        ...base,
        kind: 'interaction',
        id: 'cli-answer',
        eventId: 'cli-answer',
        eventType: 'interaction.resolved',
        runSequence: 1,
        createdAt: '2026-08-19T00:00:00Z',
        interactionId: 'cli-answer',
        interactionType: 'question',
        status: 'responded',
        prompt: 'Which folder should I use?',
        response: 'Use the docs folder',
        decidedBy: 'cli',
      },
      {
        ...base,
        kind: 'interaction',
        id: 'cli-approval',
        eventId: 'cli-approval',
        eventType: 'approval.decided',
        runSequence: 2,
        createdAt: '2026-08-19T00:00:01Z',
        interactionId: 'approval:cli-write',
        interactionType: 'approval',
        status: 'responded',
        prompt: 'Allow write_to_file?',
        response: 'approved',
        decidedBy: 'cli',
      },
      {
        ...base,
        kind: 'interaction',
        id: 'app-approval',
        eventId: 'app-approval',
        eventType: 'approval.decided',
        runSequence: 3,
        createdAt: '2026-08-19T00:00:02Z',
        interactionId: 'approval:app-write',
        interactionType: 'approval',
        status: 'responded',
        prompt: 'Allow write_to_file again?',
        response: 'rejected',
        decidedBy: 'user',
      },
    ];

    const { container } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(cliDecisionNodes)}
        sessionMode={SessionMode.SINGLE_AGENT}
      />
    );
    const receipts = container.querySelectorAll(
      '[data-timeline-call-executor="human"]'
    );

    expect(receipts).toHaveLength(3);
    expect(
      within(receipts[0] as HTMLElement).getByText('Command line · Answered')
    ).toBeInTheDocument();
    expect(
      within(receipts[1] as HTMLElement).getByText('Command line · Allowed')
    ).toBeInTheDocument();
    expect(
      within(receipts[2] as HTMLElement).getByText('You · Rejected')
    ).toBeInTheDocument();
    expect(container).not.toHaveTextContent('You · Answered');
    expect(container).not.toHaveTextContent('You · Allowed');
  });

  it('advances elapsed time from the authoritative attempt anchor', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-19T00:00:10Z'));
    const composed = composeTimelineRuns(nodes('running'))[0]!;
    const run = reconcileTimelineRun(composed, {
      runId: 'run-1',
      status: 'running',
      lastSequence: 3,
      runVersion: 1,
      updatedAt: '2026-08-19T00:00:05Z',
      totalAttemptElapsedMs: 3_000,
    });

    render(<TimelineModeRenderer detailLevel="narrative" runs={[run]} />);
    const workLogTrigger = screen.getByRole('button', {
      name: 'Working on tasks for 8s',
    });
    expect(workLogTrigger).not.toHaveTextContent('<elapsed>');
    expect(workLogTrigger).not.toHaveTextContent('{{time}}');
    expect(screen.getByText('8s')).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.getByText('10s')).toBeInTheDocument();
  });

  it.each([
    [false, 'failed', 'Failed after 10m 00s'],
    [true, 'interrupted', 'Interrupted after 10m 00s'],
  ] as const)(
    'freezes legacy error history without END (retryable: %s)',
    (retryable, expectedStatus, summary) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-15T00:00:00Z'));
      const projectId = 'legacy-error-history';
      const runId = 'legacy-error-run';
      const startedAt = Date.parse('2026-08-18T00:00:00Z') / 1000;
      releaseProjectEventStore(projectId);
      const store = getProjectEventStore(projectId, {
        scheduleFlush: () => () => {},
      });
      const history = [
        {
          step: 'confirmed',
          data: { question: 'Build a satellite model' },
          timestamp: startedAt,
        },
        {
          step: 'ask',
          data: { question: 'Allow the shell operation?', agent_name: 'Agent' },
          timestamp: startedAt + 1,
        },
        {
          step: 'activate_toolkit',
          data: {
            agent_name: 'Agent',
            toolkit_name: 'terminal',
            method_name: 'shell_exec',
            message: 'Build the model',
          },
          timestamp: startedAt + 2,
        },
        {
          step: 'error',
          data: { message: 'The model build failed.', retryable },
          timestamp: startedAt + 600,
        },
        {
          step: 'deactivate_agent',
          data: { agent_name: 'Agent' },
          timestamp: startedAt + 660,
        },
      ];

      try {
        for (const [index, event] of history.entries()) {
          expect(
            enqueueChatEventProjection(
              {
                raw: { id: 26_870 + index, task_id: runId, ...event },
                projectId,
                runId,
                sequence: index + 1,
                sourceId: 'cloud-error-playback',
                transport: 'legacy_chat',
                historical: true,
              },
              true,
              true
            )
          ).toBe('accepted');
          store.flushAll();
        }
        const snapshot = store.getSnapshot();
        const runs = reconcileTimelineRuns(
          composeTimelineRuns(
            presentChatSemanticEntities(
              selectRenderableChatNodes(snapshot.chat)
            )
          ),
          snapshot.view.runs
        );
        const { container } = render(
          <TimelineModeRenderer detailLevel="narrative" runs={runs} />
        );

        expect(runs).toHaveLength(1);
        expect(runs[0].status).toBe(expectedStatus);
        expect(runs[0].timestamps.durationMs).toBe(600_000);
        expect(runs[0].timestamps.elapsedAnchor?.anchoredAt).toBeNull();
        const trigger = screen.getByRole('button', { name: summary });
        fireEvent.click(trigger);
        expect(container.querySelectorAll('.shiny-text')).toHaveLength(0);
        expect(
          screen.queryByText(/Working on tasks for/)
        ).not.toBeInTheDocument();

        act(() => vi.advanceTimersByTime(60_000));
        expect(screen.getByRole('button', { name: summary })).toBe(trigger);
        expect(container.querySelectorAll('.shiny-text')).toHaveLength(0);
      } finally {
        releaseProjectEventStore(projectId);
      }
    }
  );

  it('renders the completed work-log duration without translation markup', () => {
    render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(nodes('completed'))}
      />
    );

    const workLogTrigger = screen.getByRole('button', {
      name: 'Worked for 5s',
    });
    expect(workLogTrigger).not.toHaveTextContent('<elapsed>');
    expect(workLogTrigger).not.toHaveTextContent('{{time}}');
  });

  it('folds the work log on completion until the user opens it', () => {
    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(nodes('running'))}
      />
    );
    const trigger = container.querySelector(
      '[data-narrative-run-work-log] button[aria-expanded]'
    ) as HTMLButtonElement;
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(nodes('completed'))}
      />
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      container.querySelector('[data-narrative-timeline]')
    ).toBeInTheDocument();
    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(nodes('completed'))}
      />
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps a user-opened work log open across the terminal receipt', () => {
    const running = composeTimelineRuns(nodes('running'));
    const { container, rerender } = render(
      <TimelineModeRenderer detailLevel="narrative" runs={running} />
    );
    const trigger = container.querySelector(
      '[data-narrative-run-work-log] button[aria-expanded]'
    ) as HTMLButtonElement;
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(nodes('completed'))}
      />
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps the error that ended a Run in view when its work log folds', async () => {
    const notice = (id: string, runSequence: number, purpose?: 'progress') =>
      ({
        ...base,
        kind: 'notice',
        id,
        eventId: id,
        eventType: purpose ? 'notice.created' : 'legacy.error',
        runSequence,
        createdAt: '2026-08-19T00:00:04Z',
        severity: 'error',
        content: 'Error code: 400 - the model refused the request',
        purpose,
      }) satisfies ChatProjectionNode;
    // The agent's own notice is a step of the work, even after the failure.
    const events: ChatProjectionNode[] = [
      ...nodes('running'),
      notice('model-error', 4),
      notice('agent-notice', 5, 'progress'),
    ];
    const { container, rerender } = render(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns(events)}
      />
    );
    expect(container.querySelector('[data-narrative-run-failure]')).toBeNull();
    expect(container.querySelectorAll('[data-task-error]')).toHaveLength(2);

    rerender(
      <TimelineModeRenderer
        detailLevel="narrative"
        runs={composeTimelineRuns([
          ...events,
          { ...runStatusNodes('failed')[0], runSequence: 6 },
        ])}
      />
    );
    const trigger = screen.getByRole('button', { name: /Failed after/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const failure = container.querySelector('[data-narrative-run-failure]');
    expect(failure).toHaveTextContent(
      'This model couldn’t accept the request.'
    );
    expect(
      failure?.closest('[data-narrative-run-work-log]')
    ).not.toBeInTheDocument();

    // Opening the log shows the work, not a second copy of the error.
    fireEvent.click(trigger);
    const log = container.querySelector('[data-narrative-timeline]');
    expect(log).toHaveTextContent('I will inspect the implementation.');
    await waitFor(() =>
      expect(log?.querySelectorAll('[data-task-error]')).toHaveLength(1)
    );
  });

  it('shows canonical duration even when an older Task has no work-log items yet', () => {
    const composed = composeTimelineRuns(
      nodes('completed').filter(
        (node) =>
          node.kind === 'message' &&
          (node.role === 'user' || node.purpose === 'final')
      )
    )[0]!;
    const run = reconcileTimelineRun(composed, {
      runId: 'run-1',
      status: 'completed',
      lastSequence: 6,
      runVersion: 6,
      updatedAt: '2026-08-20T00:00:00Z',
      totalAttemptElapsedMs: 108_200,
    });
    render(<TimelineModeRenderer detailLevel="narrative" runs={[run]} />);
    expect(screen.getByText('1m 48s')).toBeInTheDocument();
    expect(
      screen.getByText('1m 48s').closest('[data-narrative-run-summary]')
    ).toHaveTextContent('Worked for');
    expect(
      screen.queryByRole('button', { name: 'Worked for 1m 48s' })
    ).not.toBeInTheDocument();
  });

  it('holds elapsed time and the shimmer while the user has taken control', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-19T00:00:10Z'));
    const composed = composeTimelineRuns(nodes('running'))[0]!;
    const run = reconcileTimelineRun(composed, {
      runId: 'run-1',
      status: 'running',
      lastSequence: 3,
      runVersion: 1,
      updatedAt: '2026-08-19T00:00:05Z',
      totalAttemptElapsedMs: 3_000,
    });

    const { container, rerender } = render(
      <TimelineModeRenderer detailLevel="narrative" runs={[run]} />
    );
    expect(screen.getByText('8s')).toBeInTheDocument();
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(1);

    // Pause: the timer freezes and the running shimmer stops.
    rerender(
      <TimelineModeRenderer detailLevel="narrative" paused runs={[run]} />
    );
    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.getByText('8s')).toBeInTheDocument();
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(0);
    expect(screen.getByText(/Paused after/)).toBeInTheDocument();
    // A pause is not an ending, so the work log stays open.
    expect(
      container.querySelector('[data-narrative-timeline]')
    ).toBeInTheDocument();

    // Resume: counting continues from where it stopped, not from wall clock.
    rerender(<TimelineModeRenderer detailLevel="narrative" runs={[run]} />);
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.getByText('10s')).toBeInTheDocument();
    expect(container.querySelectorAll('.shiny-text')).toHaveLength(1);
    expect(screen.getByText(/Working on tasks for/)).toBeInTheDocument();

    const stopped = {
      ...run,
      status: 'cancelled' as const,
      timestamps: { ...run.timestamps, durationMs: 15_000 },
    };
    rerender(<TimelineModeRenderer detailLevel="narrative" runs={[stopped]} />);
    expect(screen.getByText(/Stopped after/)).toBeInTheDocument();
    expect(screen.getByText('10s')).toBeInTheDocument();
  });

  it('does not subtract another Task pause from an already completed Run', () => {
    vi.useFakeTimers();
    const run = composeTimelineRuns(nodes('completed'))[0]!;
    run.timestamps.durationMs = 20_000;
    const { result, rerender } = renderHook(
      ({ paused }) => useRunElapsedMs(run, paused),
      { initialProps: { paused: false } }
    );
    rerender({ paused: true });
    act(() => vi.advanceTimersByTime(5_000));
    rerender({ paused: false });
    expect(result.current).toBe(20_000);
  });
});

it.each(['narrative', 'trajectory'] as const)(
  'keeps quota presentation safe after event replay and remount in %s',
  (detailLevel) => {
    const projectId = 'quota-presentation-replay';
    const runId = 'quota-run';
    const raw = {
      id: 981,
      task_id: runId,
      step: 'error',
      timestamp: 1787000000,
      data: {
        message: JSON.stringify({
          detail: { code: 'trial_daily_exhausted', secret: 'synthetic-secret' },
        }),
        request_id: 'diagnostic-request',
      },
    };
    for (const historical of [false, true]) {
      releaseProjectEventStore(projectId);
      const store = getProjectEventStore(projectId, {
        scheduleFlush: () => () => {},
      });
      expect(
        enqueueChatEventProjection(
          {
            raw,
            projectId,
            runId,
            sequence: 1,
            sourceId: 'quota-fixture',
            transport: 'legacy_chat',
            historical,
          },
          true,
          true
        )
      ).toBe('accepted');
      store.flushAll();
      const snapshot = store.getSnapshot();
      const nodes = selectRenderableChatNodes(snapshot.chat);
      expect(JSON.stringify(nodes)).toContain('synthetic-secret');
      const runs = reconcileTimelineRuns(
        composeTimelineRuns(presentChatSemanticEntities(nodes)),
        snapshot.view.runs
      );
      const view = render(
        <TimelineModeRenderer detailLevel={detailLevel} runs={runs} />
      );
      expect(view.container.textContent).not.toContain('synthetic-secret');
      expect(view.container.textContent).not.toContain('trial_daily_exhausted');
      const disclosure = screen.queryByRole('button', { name: /Failed after/ });
      if (disclosure) fireEvent.click(disclosure);
      expect(view.container.textContent).toContain(
        'You’ve used today’s trial credits.'
      );
      expect(view.container.textContent).not.toContain('diagnostic-request');
      view.unmount();
    }
    releaseProjectEventStore(projectId);
  }
);
