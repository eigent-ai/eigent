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
// Licensed under the Apache License, Version 2.0 (the "License");

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  bindWorkspace: vi.fn(),
  createProject: vi.fn(),
  createSpace: vi.fn(),
  deleteSpace: vi.fn(),
  fetchCapabilities: vi.fn(),
  setActiveSpace: vi.fn(),
  unbindWorkspace: vi.fn(),
  updateSpace: vi.fn(),
}));

vi.mock('@/store/spaceStore', () => {
  const placeholder = {
    id: 'empty-space',
    name: 'Untitled Space',
    sourceType: 'blank',
    rootPath: null,
    rootFingerprint: null,
    status: 'active',
    schemaVersion: 2,
    createdAt: 1,
    updatedAt: 1,
    metadata: {
      createdFrom: 'initial_hydrate',
      autoCreatedPlaceholder: true,
    },
  };
  const state = {
    spaces: { 'empty-space': placeholder },
    projectsBySpaceId: { 'empty-space': {} },
    createSpaceOnServer: mocks.createSpace,
    updateSpaceOnServer: mocks.updateSpace,
    deleteSpaceOnServer: mocks.deleteSpace,
    setActiveSpace: mocks.setActiveSpace,
  };
  return {
    isDisposableBlankSpace: (space: typeof placeholder | null) =>
      Boolean(
        space &&
        space.name === 'Untitled Space' &&
        space.sourceType === 'blank' &&
        space.metadata.autoCreatedPlaceholder
      ),
    useSpaceStore: { getState: () => state },
  };
});

vi.mock('@/service/workspaceApi', () => ({
  bindWorkspaceToSpace: mocks.bindWorkspace,
  fetchWorkspaceCapabilities: mocks.fetchCapabilities,
  unbindWorkspaceFromBrain: mocks.unbindWorkspace,
}));

vi.mock('@/lib/spaceProject', () => ({
  createSyncedProjectInSpace: mocks.createProject,
}));

import {
  createSpaceFromFolderPicker,
  getFolderSpaceErrorMessage,
} from '@/lib/createSpaceFromFolder';
import { useSpaceHomeStore } from '@/lib/spaceHome';

const conflict = (code: string) => ({
  status: 409,
  response: { data: { detail: { code } } },
});

describe('createSpaceFromFolderPicker', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.fetchCapabilities.mockResolvedValue({ binding_enabled: true });
    mocks.bindWorkspace.mockResolvedValue(undefined);
    mocks.updateSpace.mockResolvedValue(undefined);
    mocks.deleteSpace.mockResolvedValue(undefined);
    mocks.createProject.mockResolvedValue({ spaceId: 'empty-space' });
  });

  const selectFolder = () =>
    createSpaceFromFolderPicker({
      host: {
        electronAPI: {
          selectFile: vi.fn().mockResolvedValue({
            success: true,
            files: [{ filePath: '/Users/test/project-folder' }],
          }),
        },
      } as never,
      email: 'owner@example.com',
      userId: 'user-1',
      activeSpaceId: 'empty-space',
      projectStore: {} as never,
      createdFrom: 'space_detail_empty_state',
    });

  it('converts the selected Untitled Space instead of creating a new Space', async () => {
    const result = await selectFolder();

    expect(result).toBe('empty-space');
    expect(mocks.createSpace).not.toHaveBeenCalled();
    expect(mocks.bindWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        space_id: 'empty-space',
        path: '/Users/test/project-folder',
      })
    );
    expect(mocks.updateSpace).toHaveBeenCalledWith(
      'empty-space',
      expect.objectContaining({
        name: 'project-folder',
        sourceType: 'folder',
        rootPath: '/Users/test/project-folder',
      })
    );
    expect(mocks.createProject).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: 'empty-space' })
    );
    expect(mocks.deleteSpace).not.toHaveBeenCalled();
    expect(mocks.setActiveSpace).toHaveBeenCalledWith('empty-space');
  });

  it('records this computer on the converted Space', async () => {
    const device = { id: 'desk_mac', name: 'Studio iMac', platform: 'darwin' };
    useSpaceHomeStore.setState({ device });
    try {
      await selectFolder();
    } finally {
      useSpaceHomeStore.setState({ device: null });
    }

    expect(mocks.updateSpace).toHaveBeenCalledWith(
      'empty-space',
      expect.objectContaining({
        metadata: expect.objectContaining({ homeDevice: device }),
      })
    );
  });

  it('creates a new Space when Untitled Space already has a scratch folder', async () => {
    mocks.bindWorkspace.mockRejectedValueOnce(
      conflict('workspace_already_bound')
    );
    mocks.createSpace.mockResolvedValue('new-space');
    mocks.createProject.mockResolvedValue({ spaceId: 'new-space' });

    await expect(selectFolder()).resolves.toBe('new-space');

    expect(mocks.bindWorkspace).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ space_id: 'empty-space' })
    );
    expect(mocks.bindWorkspace).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        space_id: 'new-space',
        path: '/Users/test/project-folder',
      })
    );
    expect(mocks.updateSpace).not.toHaveBeenCalled();
    expect(mocks.unbindWorkspace).not.toHaveBeenCalled();
    expect(mocks.setActiveSpace).toHaveBeenCalledWith('new-space');
    expect(mocks.deleteSpace).toHaveBeenCalledTimes(1);
    expect(mocks.deleteSpace).toHaveBeenCalledWith('empty-space');
  });

  it('preserves the placeholder if the fresh Space cannot bind the folder', async () => {
    const duplicate = conflict('folder_already_bound_to_other_space');
    mocks.bindWorkspace
      .mockRejectedValueOnce(conflict('workspace_already_bound'))
      .mockRejectedValueOnce(duplicate);
    mocks.createSpace.mockResolvedValue('new-space');

    await expect(selectFolder()).rejects.toBe(duplicate);

    expect(mocks.deleteSpace).toHaveBeenCalledTimes(1);
    expect(mocks.deleteSpace).toHaveBeenCalledWith('new-space');
    expect(mocks.unbindWorkspace).not.toHaveBeenCalled();
    expect(mocks.setActiveSpace).not.toHaveBeenCalled();
  });
});

describe('getFolderSpaceErrorMessage', () => {
  const t = ((key: string) => key) as unknown as Parameters<
    typeof getFolderSpaceErrorMessage
  >[1];
  const refusal = (reason: string) => ({
    status: 403,
    response: { data: { detail: { code: 'invalid_workspace_path', reason } } },
  });

  it('reports only actual duplicate folder conflicts as already in use', () => {
    expect(
      getFolderSpaceErrorMessage(
        conflict('folder_already_bound_to_other_space'),
        t
      )
    ).toBe('layout.workspace-folder-already-bound');
    expect(
      getFolderSpaceErrorMessage(
        {
          status: 409,
          response: {
            data: { detail: 'Folder is already bound to another Space' },
          },
        },
        t
      )
    ).toBe('layout.workspace-folder-already-bound');
    expect(
      getFolderSpaceErrorMessage(conflict('workspace_already_bound'), t)
    ).toBe('layout.workspace-folder-space-create-failed');
    expect(
      getFolderSpaceErrorMessage(
        conflict('workspace_version_history_init_failed'),
        t
      )
    ).toBe('layout.workspace-folder-space-create-failed');
  });

  it.each([
    'filesystem_root_forbidden',
    'home_root_forbidden',
    'system_path_forbidden',
    'other_user_home_forbidden',
    'sensitive_path_forbidden',
  ])('explains that %s is a protected folder', (reason) => {
    expect(getFolderSpaceErrorMessage(refusal(reason), t)).toBe(
      'layout.workspace-folder-protected'
    );
  });

  it("explains that Eigent's own data folder can't be a Space", () => {
    expect(
      getFolderSpaceErrorMessage(refusal('app_data_path_forbidden'), t)
    ).toBe('layout.workspace-folder-app-data');
  });

  it('keeps the generic message for other path refusals', () => {
    expect(
      getFolderSpaceErrorMessage(refusal('filesystem_capability_denied'), t)
    ).toBe('layout.workspace-folder-unavailable');
  });
});
