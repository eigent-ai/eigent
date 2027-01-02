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

import type { SSETransportOptions } from '@/api/http';
import {
  registerBrainConnection,
  resetBrainConnections,
} from '@/lib/connections/registry';
import { runProjectionStore } from '@/lib/runEvents/projectionStore';
import {
  RUN_STREAM_IDLE_TIMEOUT_MS,
  RunEventIngressRegistry,
} from '@/lib/runEvents/registry';
import { setBrainRequestRouter } from '@/store/connectionStore';
import { resetProjectEventStoresForTests } from '@/store/projectEventStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchGetMock, sseTransportMock } = vi.hoisted(() => ({
  fetchGetMock: vi.fn(),
  sseTransportMock: vi.fn(),
}));
vi.mock('@/api/http', () => ({
  fetchGet: fetchGetMock,
  sseTransport: sseTransportMock,
}));

const projectId = 'project-resume';
const runId = 'run-resume';

function runEvent(sequence: number, eventType = 'tool.completed') {
  return {
    id: String(sequence),
    event: 'run_event',
    data: JSON.stringify({
      schema_version: 1,
      event_id: `${runId}:${sequence}`,
      project_id: projectId,
      run_id: runId,
      sequence,
      run_sequence: sequence,
      run_version: sequence,
      event_type: eventType,
      payload: {},
      created_at: 1_767_000_000 + sequence,
    }),
  };
}

const marker = (event: string, afterSequence: number) => ({
  id: '',
  event,
  data: JSON.stringify({ run_id: runId, after_sequence: afterSequence }),
});

const openResponse = () =>
  new Response('', { headers: { 'content-type': 'text/event-stream' } });

/** One connection of the stream, as the transport saw it. */
type Opened = SSETransportOptions & { close: () => void };

describe('Run event stream after a break', () => {
  let registry: RunEventIngressRegistry;
  let streams: Opened[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    resetProjectEventStoresForTests();
    runProjectionStore.clear();
    resetBrainConnections();
    setBrainRequestRouter(null);
    registry = new RunEventIngressRegistry();
    streams = [];
    // The Run is still running whenever its status is read.
    fetchGetMock.mockResolvedValue({
      project_id: projectId,
      run_id: runId,
      status: 'running',
      version: 1,
    });
    sseTransportMock.mockImplementation((options: SSETransportOptions) => {
      return new Promise<void>((resolve) => {
        streams.push({ ...options, close: resolve });
        options.signal?.addEventListener('abort', () => resolve(), {
          once: true,
        });
      });
    });
  });

  afterEach(() => {
    registry.clear();
    resetBrainConnections();
    setBrainRequestRouter(null);
    resetProjectEventStoresForTests();
    vi.useRealTimers();
  });

  async function deliver(stream: Opened, ...sequences: number[]) {
    await stream.onopen?.(openResponse());
    await stream.onmessage(marker('replay_caught_up', 0));
    for (const sequence of sequences)
      await stream.onmessage(runEvent(sequence));
  }

  it('opens again after the last sequence when the response is cut mid-Task', async () => {
    registry.ensureLocal(projectId, runId);
    expect(streams).toHaveLength(1);
    expect(streams[0].url).toBe(`/runs/${runId}/stream?after_sequence=0`);
    await deliver(streams[0], 1, 2, 3);

    // Something between the app and Brain ends the response; no error, and
    // Brain did not say that the Task stopped.
    streams[0].close();
    await vi.advanceTimersByTimeAsync(600);

    expect(streams).toHaveLength(2);
    expect(streams[1].url).toBe(`/runs/${runId}/stream?after_sequence=3`);
    expect(registry.has(runId)).toBe(true);

    // And again, from wherever the second connection got to.
    await deliver(streams[1], 4);
    streams[1].close();
    await vi.advanceTimersByTimeAsync(600);
    expect(streams[2].url).toBe(`/runs/${runId}/stream?after_sequence=4`);
  });

  it('opens again when this client fell behind', async () => {
    registry.ensureLocal(projectId, runId);
    await deliver(streams[0], 1, 2);
    await streams[0].onmessage(marker('replay_required', 2));

    streams[0].close();
    await vi.advanceTimersByTimeAsync(600);

    expect(streams).toHaveLength(2);
    expect(streams[1].url).toBe(`/runs/${runId}/stream?after_sequence=2`);
  });

  it('opens again after a silence longer than three heartbeats', async () => {
    registry.ensureLocal(projectId, runId);
    await deliver(streams[0], 1);

    // Heartbeats keep the connection: nothing happens while they arrive.
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      await streams[0].onmessage(marker('heartbeat', 1));
    }
    expect(streams).toHaveLength(1);
    expect(streams[0].signal?.aborted).toBe(false);

    // Then nothing at all, not even a heartbeat.
    await vi.advanceTimersByTimeAsync(RUN_STREAM_IDLE_TIMEOUT_MS + 600);

    expect(streams[0].signal?.aborted).toBe(true);
    expect(streams).toHaveLength(2);
    expect(streams[1].url).toBe(`/runs/${runId}/stream?after_sequence=1`);
  });

  it.each(['runtime_detached', 'runtime_error'])(
    'does not reopen after %s: nothing runs the Task on that Brain',
    async (event) => {
      registry.ensureLocal(projectId, runId);
      await deliver(streams[0], 1);
      await streams[0].onmessage(marker(event, 1));

      streams[0].close();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(streams).toHaveLength(1);
      expect(registry.has(runId)).toBe(false);
    }
  );

  it('does not reopen a response that never carried a frame', async () => {
    registry.ensureLocal(projectId, runId);

    streams[0].close();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(streams).toHaveLength(1);
  });

  it('does not reopen once it was disconnected', async () => {
    registry.ensureLocal(projectId, runId);
    await deliver(streams[0], 1);

    registry.disconnect(runId);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(streams).toHaveLength(1);
  });

  it('lets the transport retry an error and counts failures anew after progress', async () => {
    registry.ensureLocal(projectId, runId);
    const error = new TypeError('NetworkError');

    expect(streams[0].onerror?.(error)).toBe(500);
    expect(streams[0].onerror?.(error)).toBe(1000);
    // The connection came back and delivered events.
    await deliver(streams[0], 1, 2);
    expect(streams[0].onerror?.(error)).toBe(500);
    // Still the same connection: the transport sends the last event id.
    expect(streams).toHaveLength(1);
  });

  it('stays on the connection it was opened on', async () => {
    registerBrainConnection({
      id: 'office',
      endpoint: 'https://office.example',
      getAccessToken: () => 'office-token',
    });
    setBrainRequestRouter(() => 'office');
    registry.ensureLocal(projectId, runId);
    await deliver(streams[0], 1);

    // The Space moves to the Brain inside the app; this Task stays there.
    setBrainRequestRouter(null);
    streams[0].close();
    await vi.advanceTimersByTimeAsync(600);

    expect(streams.map((stream) => stream.connectionId)).toEqual([
      'office',
      'office',
    ]);
  });
});
