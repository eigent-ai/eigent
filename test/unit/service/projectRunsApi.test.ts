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

import { fetchGet, fetchPost } from '@/api/http';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import {
  ACTIVE_DURABLE_RUN_STATUSES,
  cancelProjectRun,
  fetchActiveProjectRuns,
  fetchProjectRuns,
  fetchRunAttention,
  getResolvedRunModels,
  parseResolvedRunModel,
  projectResolvedRunModels,
  resetResolvedRunModelsForTest,
  subscribeResolvedRunModels,
} from '@/service/projectRunsApi';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/http', () => ({ fetchGet: vi.fn(), fetchPost: vi.fn() }));

const fetchGetMock = vi.mocked(fetchGet);
const fetchPostMock = vi.mocked(fetchPost);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe('project Runs API', () => {
  beforeEach(() => {
    fetchGetMock.mockReset();
    fetchPostMock.mockReset();
  });

  it('shares concurrent reads and clears the request after it settles', async () => {
    const firstResponse = deferred<{ project_id: string; runs: never[] }>();
    fetchGetMock.mockReturnValueOnce(firstResponse.promise);

    const legacyProjection = fetchProjectRuns('project-1', 100);
    const eventProjection = fetchProjectRuns('project-1', 100);

    expect(fetchGetMock).toHaveBeenCalledTimes(1);
    expect(fetchGetMock).toHaveBeenCalledWith(
      '/runs',
      {
        project_id: 'project-1',
        limit: 100,
      },
      undefined,
      { signal: expect.any(AbortSignal) }
    );

    const payload = { project_id: 'project-1', runs: [] as never[] };
    firstResponse.resolve(payload);
    await expect(legacyProjection).resolves.toBe(payload);
    await expect(eventProjection).resolves.toBe(payload);

    fetchGetMock.mockResolvedValueOnce(payload);
    await fetchProjectRuns('project-1', 100);
    expect(fetchGetMock).toHaveBeenCalledTimes(2);
  });

  it('lets one caller abort without cancelling the shared request', async () => {
    const response = deferred<{ project_id: string; runs: never[] }>();
    fetchGetMock.mockReturnValueOnce(response.promise);
    const controller = new AbortController();

    const cancelled = fetchProjectRuns('project-abort', 100, controller.signal);
    const remaining = fetchProjectRuns('project-abort', 100);
    controller.abort();

    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchGetMock.mock.calls[0]?.[3]?.signal.aborted).toBe(false);
    const payload = { project_id: 'project-abort', runs: [] as never[] };
    response.resolve(payload);
    await expect(remaining).resolves.toBe(payload);
    expect(fetchGetMock).toHaveBeenCalledTimes(1);
  });

  it('aborts an orphaned shared read and lets the next Space start fresh', async () => {
    const abandonedResponse = deferred<{
      project_id: string;
      runs: never[];
    }>();
    fetchGetMock.mockReturnValueOnce(abandonedResponse.promise);
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = fetchProjectRuns(
      'project-abandoned',
      100,
      firstController.signal
    );
    const second = fetchProjectRuns(
      'project-abandoned',
      100,
      secondController.signal
    );
    const sharedSignal = fetchGetMock.mock.calls[0]?.[3]?.signal;

    firstController.abort();
    secondController.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(sharedSignal?.aborted).toBe(true);

    const payload = { project_id: 'project-abandoned', runs: [] as never[] };
    fetchGetMock.mockResolvedValueOnce(payload);
    await expect(fetchProjectRuns('project-abandoned', 100)).resolves.toBe(
      payload
    );
    expect(fetchGetMock).toHaveBeenCalledTimes(2);
  });

  it('asks the canonical registry only for active Run states', async () => {
    const controller = new AbortController();
    const payload = { project_id: 'project-1', runs: [] as never[] };
    fetchGetMock.mockResolvedValueOnce(payload);

    await expect(
      fetchActiveProjectRuns('project-1', controller.signal)
    ).resolves.toBe(payload);

    expect(fetchGetMock).toHaveBeenCalledWith(
      '/runs',
      {
        project_id: 'project-1',
        status: ACTIVE_DURABLE_RUN_STATUSES,
        limit: 1,
      },
      undefined,
      { signal: controller.signal }
    );
  });

  it('cancels the exact encoded Run with the caller-owned request id', async () => {
    fetchPostMock.mockResolvedValue({
      run_id: 'run/with scope',
      status: 'cancelled',
    });

    await cancelProjectRun(
      'run/with scope',
      'cancel:run-1:stable',
      'explicit_stop_from_event_native_chatbox'
    );

    expect(fetchPostMock).toHaveBeenCalledWith(
      '/runs/run%2Fwith%20scope/cancel',
      {
        request_id: 'cancel:run-1:stable',
        reason: 'explicit_stop_from_event_native_chatbox',
      },
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });
});

describe('resolved Run models', () => {
  beforeEach(() => {
    fetchGetMock.mockReset();
    resetResolvedRunModelsForTest();
  });

  it.each([
    [undefined],
    [null],
    ['openai/gpt-4.1'],
    [{}],
    [{ platform: 'openai' }],
    [{ type: 'gpt-4.1' }],
    [{ platform: '', type: 'gpt-4.1' }],
    [{ platform: 'openai', type: '  ' }],
    [{ platform: 'openai', type: 41 }],
  ])('treats a malformed model %j as unknown', (value) => {
    expect(parseResolvedRunModel(value)).toBeNull();
  });

  it('keeps only the model identity fields', () => {
    expect(
      parseResolvedRunModel({
        platform: 'openai',
        type: 'gpt-4.1',
        api_key: 'not-forwarded',
      })
    ).toEqual({ platform: 'openai', type: 'gpt-4.1' });
  });

  it('maps only Runs owned by the requested Project', () => {
    expect(
      projectResolvedRunModels('project-1', {
        project_id: 'project-1',
        runs: [
          {
            run_id: 'run-1',
            project_id: 'project-1',
            resolved_model: { platform: 'openai', type: 'gpt-4.1' },
          },
          { run_id: 'run-2', project_id: 'project-1', resolved_model: null },
          { run_id: 'run-3', project_id: 'project-1' },
          {
            run_id: 'run-other',
            project_id: 'project-2',
            resolved_model: { platform: 'openai', type: 'gpt-4.1' },
          },
          { project_id: 'project-1', resolved_model: null },
        ],
      })
    ).toEqual({
      'run-1': { platform: 'openai', type: 'gpt-4.1' },
      'run-2': null,
      'run-3': null,
    });
    expect(
      projectResolvedRunModels('project-1', {
        project_id: 'project-2',
        runs: [{ run_id: 'run-1', project_id: 'project-1' }],
      })
    ).toEqual({});
  });

  it('records models from existing Run-list reads and merges bounded reads', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeResolvedRunModels('project-1', listener);
    fetchGetMock.mockResolvedValueOnce({
      project_id: 'project-1',
      runs: [
        {
          run_id: 'run-1',
          project_id: 'project-1',
          resolved_model: { platform: 'openai', type: 'gpt-4.1' },
        },
        { run_id: 'run-2', project_id: 'project-1', resolved_model: null },
      ],
    });
    await fetchProjectRuns('project-1', 100);
    expect(getResolvedRunModels('project-1')).toEqual({
      'run-1': { platform: 'openai', type: 'gpt-4.1' },
      'run-2': null,
    });
    expect(listener).toHaveBeenCalledTimes(1);

    // The newest Run's model arrives once its attempt has been bound.
    fetchGetMock.mockResolvedValueOnce({
      project_id: 'project-1',
      runs: [
        {
          run_id: 'run-2',
          project_id: 'project-1',
          resolved_model: { platform: 'anthropic', type: 'claude-sonnet-4' },
        },
      ],
    });
    await fetchProjectRuns('project-1', 1);
    expect(getResolvedRunModels('project-1')).toEqual({
      'run-1': { platform: 'openai', type: 'gpt-4.1' },
      'run-2': { platform: 'anthropic', type: 'claude-sonnet-4' },
    });
    expect(listener).toHaveBeenCalledTimes(2);

    // An identical read does not wake subscribers.
    fetchGetMock.mockResolvedValueOnce({
      project_id: 'project-1',
      runs: [
        {
          run_id: 'run-2',
          project_id: 'project-1',
          resolved_model: { platform: 'anthropic', type: 'claude-sonnet-4' },
        },
      ],
    });
    await fetchProjectRuns('project-1', 1);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getResolvedRunModels('project-2')).toEqual({});
    unsubscribe();
  });

  it('adds the Sessions that wait on a connected Eigent, without waiting for it', async () => {
    const run = (project_id: string) => [{ project_id, state: 'waiting' }];
    const office = deferred<unknown>();
    fetchGetMock.mockImplementation((_path, _data, _headers, options) =>
      options?.connectionId === 'office'
        ? office.promise
        : Promise.resolve(run('p-here'))
    );
    useSpaceHomeStore.setState({
      brains: { brain_office: { connectionId: 'office', name: 'Office' } },
    });
    const projects = async () =>
      (await fetchRunAttention()).map((item) => item.projectId);

    expect(await projects()).toEqual(['p-here']);
    office.resolve(run('p-there'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(await projects()).toEqual(['p-here', 'p-there']);

    // Taken out of the connections: its last answer goes too.
    useSpaceHomeStore.setState({ brains: {} });
    expect(await projects()).toEqual(['p-here']);
  });
});
