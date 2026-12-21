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
  isGeneratedAutomationSessionName,
  renameAutomationSessionIfUnchanged,
  renameGeneratedAutomationSessions,
  resetAutomationSessionRenameSupport,
  type AutomationSessionRenameRequest,
  type AutomationSessionRenameResult,
} from '@/lib/automationSessionName';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { proxyFetchPutMock } = vi.hoisted(() => ({
  proxyFetchPutMock: vi.fn(),
}));

vi.mock('@/api/http', () => ({ proxyFetchPut: proxyFetchPutMock }));

type Named = { name: string; metadata?: Record<string, unknown> };

/** One device's copy of its Sessions: the runtime store and the Space list. */
function makeDevice(names: Record<string, string>) {
  const projects = new Map<string, Named>(
    Object.entries(names).map(([id, name]) => [id, { name }])
  );
  const metas = new Map<string, Named>(
    Object.entries(names).map(([id, name]) => [id, { name }])
  );
  const update =
    (map: Map<string, Named>) =>
    (id: string, updates: Partial<Named>): void => {
      const current = map.get(id);
      if (current) map.set(id, { ...current, ...updates });
    };
  return {
    projects,
    metas,
    name: (id: string) => metas.get(id)?.name,
    stores: {
      projectStore: {
        getProjectById: vi.fn((id: string) =>
          projects.has(id) ? ({ id, ...projects.get(id)! } as never) : null
        ),
        updateProject: vi.fn(update(projects)),
      },
      spaceStore: {
        getProjectMeta: vi.fn((id: string) =>
          metas.has(id) ? ({ id, ...metas.get(id)! } as never) : null
        ),
        updateProjectMeta: vi.fn(update(metas)),
      },
    },
  };
}

/**
 * The server's saved Session names and Automations. `renameIfUnchanged`
 * checks and writes at once, as the endpoint does under its row locks;
 * `rename` is the plain rename another device sends.
 */
function makeServer(
  sessions: Record<string, string>,
  automations: { id: number; name: string; project_id: string }[]
) {
  const names = new Map(Object.entries(sessions));
  const requests: AutomationSessionRenameRequest[] = [];
  return {
    names,
    requests,
    rename: (projectId: string, name: string) => names.set(projectId, name),
    renameIfUnchanged: vi.fn(
      async (
        request: AutomationSessionRenameRequest
      ): Promise<AutomationSessionRenameResult> => {
        requests.push(request);
        const current = names.get(request.projectId) ?? null;
        const automation = automations.find(
          (item) => item.id === request.triggerId
        );
        if (
          current !== request.expectedName ||
          automation?.project_id !== request.projectId ||
          automation.name !== request.newName
        ) {
          return { status: 'conflict', name: current };
        }
        names.set(request.projectId, automation.name);
        return { status: 'renamed', name: automation.name };
      }
    ),
  };
}

const daily = { id: 1, name: 'Daily', project_id: 'session-1' };

beforeEach(() => {
  resetAutomationSessionRenameSupport();
  proxyFetchPutMock.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isGeneratedAutomationSessionName', () => {
  it('matches the generated name in every former app language', () => {
    for (const name of [
      'Automation: Daily',
      'الأتمتة: Daily',
      'Automatisierung: Daily',
      'Automatización: Daily',
      'Automatisation : Daily',
      'Automatizzazione: Daily',
      'オートメーション：Daily',
      '자동화: Daily',
      'Автоматизация: Daily',
      '自动化：Daily',
      '自動化：Daily',
    ]) {
      expect(isGeneratedAutomationSessionName(name, 'Daily')).toBe(true);
    }
  });

  it('does not match an edited name or another Automation', () => {
    expect(isGeneratedAutomationSessionName('Daily notes', 'Daily')).toBe(
      false
    );
    expect(
      isGeneratedAutomationSessionName('Automation: Weekly', 'Daily')
    ).toBe(false);
    expect(isGeneratedAutomationSessionName('Daily', 'Daily')).toBe(false);
    expect(isGeneratedAutomationSessionName('', 'Daily')).toBe(false);
  });

  it('reads dollar signs in the Automation name as written', () => {
    // The old translation put the name in as written, "$$" included.
    expect(
      isGeneratedAutomationSessionName('Automation: Costs $$', 'Costs $$')
    ).toBe(true);
    expect(
      isGeneratedAutomationSessionName('Automation: Costs $', 'Costs $$')
    ).toBe(false);
    expect(
      isGeneratedAutomationSessionName('Automation: A $& B', 'A $& B')
    ).toBe(true);
    expect(
      isGeneratedAutomationSessionName('Automation: A {{name}} B', 'A $& B')
    ).toBe(false);
  });
});

describe('renameGeneratedAutomationSessions', () => {
  it.each([
    { code: 11, text: 'Authentication required' },
    { code: 11, name: 'Daily' },
    { name: '   ' },
    { name: null },
  ])(
    'keeps both local names until the server confirms a saved name (%j)',
    async (response) => {
      const device = makeDevice({ 'session-1': 'Automation: Daily' });
      proxyFetchPutMock.mockResolvedValueOnce(response);

      await expect(
        renameGeneratedAutomationSessions([daily], device.stores)
      ).resolves.toEqual([]);
      expect(device.stores.projectStore.updateProject).not.toHaveBeenCalled();
      expect(device.stores.spaceStore.updateProjectMeta).not.toHaveBeenCalled();

      proxyFetchPutMock.mockResolvedValueOnce({ name: 'Daily' });
      await expect(
        renameGeneratedAutomationSessions([daily], device.stores)
      ).resolves.toEqual(['session-1']);
      expect(device.name('session-1')).toBe('Daily');
    }
  );

  it('renames a linked Session that still has the generated name, here and on the server', async () => {
    const device = makeDevice({ 'session-1': 'Automation: Daily' });
    const server = makeServer({ 'session-1': 'Automation: Daily' }, [daily]);

    const renamed = await renameGeneratedAutomationSessions(
      [daily],
      device.stores,
      server.renameIfUnchanged
    );

    expect(renamed).toEqual(['session-1']);
    expect(server.requests).toEqual([
      {
        projectId: 'session-1',
        expectedName: 'Automation: Daily',
        newName: 'Daily',
        triggerId: 1,
      },
    ]);
    expect(server.names.get('session-1')).toBe('Daily');
    expect(device.projects.get('session-1')).toEqual({
      name: 'Daily',
      metadata: { nameSource: 'manual' },
    });
    expect(device.name('session-1')).toBe('Daily');
  });

  it('keeps a name another device saved, and takes it here', async () => {
    // Device A still has the generated name cached; device B renamed it.
    const deviceA = makeDevice({ 'session-1': 'Automation: Daily' });
    const server = makeServer({ 'session-1': 'Automation: Daily' }, [daily]);
    server.rename('session-1', 'Finance digest');

    const renamed = await renameGeneratedAutomationSessions(
      [daily],
      deviceA.stores,
      server.renameIfUnchanged
    );

    expect(renamed).toEqual([]);
    expect(server.names.get('session-1')).toBe('Finance digest');
    expect(deviceA.name('session-1')).toBe('Finance digest');
    expect(deviceA.projects.get('session-1')?.name).toBe('Finance digest');
    expect(deviceA.projects.get('session-1')?.metadata).toBeUndefined();
  });

  it('keeps a name another device saves between the check here and the write', async () => {
    const deviceA = makeDevice({ 'session-1': 'Automation: Daily' });
    const server = makeServer({ 'session-1': 'Automation: Daily' }, [daily]);
    // Device B's rename reaches the server while A's request is on its way.
    const raced = vi.fn(async (request: AutomationSessionRenameRequest) => {
      server.rename('session-1', 'Finance digest');
      return server.renameIfUnchanged(request);
    });

    await renameGeneratedAutomationSessions([daily], deviceA.stores, raced);

    expect(raced).toHaveBeenCalledTimes(1);
    expect(server.names.get('session-1')).toBe('Finance digest');
    expect(deviceA.name('session-1')).toBe('Finance digest');
  });

  it('keeps a rename made here while the request was on its way', async () => {
    const device = makeDevice({ 'session-1': 'Automation: Daily' });
    const server = makeServer({ 'session-1': 'Automation: Daily' }, [daily]);
    const raced = vi.fn(async (request: AutomationSessionRenameRequest) => {
      const result = await server.renameIfUnchanged(request);
      device.projects.set('session-1', { name: 'My digest' });
      device.metas.set('session-1', { name: 'My digest' });
      return result;
    });

    await renameGeneratedAutomationSessions([daily], device.stores, raced);

    expect(device.name('session-1')).toBe('My digest');
    expect(device.projects.get('session-1')?.name).toBe('My digest');
  });

  it('keeps a name the person edited and skips unlinked Automations', async () => {
    const device = makeDevice({
      'session-1': 'My inbox digest',
      'session-2': 'Automation: Weekly report',
    });
    const server = makeServer({}, []);

    const renamed = await renameGeneratedAutomationSessions(
      [
        { id: 1, name: 'Daily inbox summary', project_id: 'session-1' },
        { id: 2, name: 'Weekly report', project_id: undefined },
      ],
      device.stores,
      server.renameIfUnchanged
    );

    expect(renamed).toEqual([]);
    expect(server.renameIfUnchanged).not.toHaveBeenCalled();
  });

  it('does nothing the second time', async () => {
    const device = makeDevice({ 'session-1': 'Automation: Daily' });
    const server = makeServer({ 'session-1': 'Automation: Daily' }, [daily]);

    await renameGeneratedAutomationSessions(
      [daily],
      device.stores,
      server.renameIfUnchanged
    );
    const second = await renameGeneratedAutomationSessions(
      [daily],
      device.stores,
      server.renameIfUnchanged
    );

    expect(second).toEqual([]);
    expect(server.renameIfUnchanged).toHaveBeenCalledTimes(1);
  });

  it('writes nothing while the server cannot rename on that condition', async () => {
    const device = makeDevice({
      'session-1': 'Automation: A',
      'session-2': 'Automation: B',
    });
    const unsupported = vi.fn(
      async (): Promise<AutomationSessionRenameResult> => ({
        status: 'unsupported',
      })
    );
    const automations = [
      { id: 1, name: 'A', project_id: 'session-1' },
      { id: 2, name: 'B', project_id: 'session-2' },
    ];

    await renameGeneratedAutomationSessions(
      automations,
      device.stores,
      unsupported
    );
    await renameGeneratedAutomationSessions(
      automations,
      device.stores,
      unsupported
    );

    expect(unsupported).toHaveBeenCalledTimes(1);
    expect(device.name('session-1')).toBe('Automation: A');
    expect(device.name('session-2')).toBe('Automation: B');
    expect(device.stores.projectStore.updateProject).not.toHaveBeenCalled();
    expect(device.stores.spaceStore.updateProjectMeta).not.toHaveBeenCalled();
  });

  it('keeps going when one rename fails', async () => {
    const device = makeDevice({
      'session-1': 'Automation: A',
      'session-2': 'Automation: B',
    });
    const automations = [
      { id: 1, name: 'A', project_id: 'session-1' },
      { id: 2, name: 'B', project_id: 'session-2' },
    ];
    const server = makeServer(
      { 'session-1': 'Automation: A', 'session-2': 'Automation: B' },
      automations
    );
    const flaky = vi.fn(async (request: AutomationSessionRenameRequest) => {
      if (request.projectId === 'session-1') throw new Error('offline');
      return server.renameIfUnchanged(request);
    });

    const renamed = await renameGeneratedAutomationSessions(
      automations,
      device.stores,
      flaky
    );

    expect(renamed).toEqual(['session-2']);
    expect(device.name('session-1')).toBe('Automation: A');
    expect(server.names.get('session-1')).toBe('Automation: A');
  });
});

describe('renameAutomationSessionIfUnchanged', () => {
  const request = {
    projectId: 'session-1',
    expectedName: 'Automation: Costs $$ & more',
    newName: 'Costs $$ & more',
    triggerId: 7,
  };

  function httpError(status: number, detail?: unknown) {
    return Object.assign(new Error(`HTTP ${status}`), {
      status,
      response: { status, data: { detail } },
    });
  }

  it('sends the expected name, the new name and the Automation', async () => {
    proxyFetchPutMock.mockResolvedValue({ name: 'Costs $$ & more' });

    await expect(renameAutomationSessionIfUnchanged(request)).resolves.toEqual({
      status: 'renamed',
      name: 'Costs $$ & more',
    });

    const url = new URL(
      proxyFetchPutMock.mock.calls[0][0] as string,
      'http://server.test'
    );
    expect(url.pathname).toBe('/api/v1/chat/project/session-1/name/automation');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      expected_name: 'Automation: Costs $$ & more',
      new_name: 'Costs $$ & more',
      trigger_id: '7',
    });
  });

  it('reports the newer name when the server refuses', async () => {
    proxyFetchPutMock.mockRejectedValue(
      httpError(409, { code: 'name_changed', name: 'Finance digest' })
    );

    await expect(renameAutomationSessionIfUnchanged(request)).resolves.toEqual({
      status: 'conflict',
      name: 'Finance digest',
    });
  });

  it.each([404, 405])(
    'treats %s as a server without the conditional rename',
    async (status) => {
      proxyFetchPutMock.mockRejectedValue(httpError(status, 'Not Found'));

      await expect(
        renameAutomationSessionIfUnchanged(request)
      ).resolves.toEqual({ status: 'unsupported' });
    }
  );

  it('passes other failures on', async () => {
    proxyFetchPutMock.mockRejectedValue(httpError(500));

    await expect(renameAutomationSessionIfUnchanged(request)).rejects.toThrow(
      'HTTP 500'
    );
  });
});
