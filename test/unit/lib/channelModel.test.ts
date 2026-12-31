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

import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchChannels: vi.fn(),
  changeChannelModel: vi.fn(),
  forgetChannelModel: vi.fn(),
}));
const proxyFetchGet = vi.hoisted(() => vi.fn());
const cloud = vi.hoisted(() => ({
  models: [] as object[],
  fetchCloudModels: vi.fn(),
}));

vi.mock('@/service/channelsApi', () => api);
vi.mock('@/api/http', () => ({ proxyFetchGet }));
vi.mock('@/store/cloudModelStore', () => ({
  getCloudModelStore: () => cloud,
  cloudModelRequestExtraParams: () => ({ temperature: 1 }),
}));
vi.mock('@/lib/modelConfig', () => ({
  buildAgentModelConfigFromProvider: () => ({
    model_platform: 'openai',
    model_type: 'own-model',
    model_credential: { account_scope: 'user', credential_id: 'c1' },
  }),
}));

import {
  chooseChannelModel,
  isChannelModelChoice,
  refreshChannelModelKey,
  type ChannelModelChoice,
} from '@/lib/channelModel';

const cloudModel = {
  id: 'big',
  display_name: 'Big',
  model_platform: 'openai',
  model_type: 'big-1',
};

describe('the model for chats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cloud.models = [cloudModel];
    proxyFetchGet.mockResolvedValue({ value: 'key', api_url: 'https://m' });
  });

  it('leaves out Codex, which needs the app window', () => {
    expect(isChannelModelChoice({ codexModel: 'gpt' } as never)).toBe(false);
    expect(isChannelModelChoice({ cloudModel } as never)).toBe(true);
  });

  it('names the key of an own model instead of sending it', async () => {
    await chooseChannelModel(
      { id: 'own:1', name: 'Own', record: {} } as ChannelModelChoice,
      '7'
    );
    const sent = api.changeChannelModel.mock.calls[0][0];
    expect(sent).toEqual({
      model_platform: 'openai',
      model_type: 'own-model',
      model_credential: { account_scope: 'user', credential_id: 'c1' },
      choice: 'own:1',
      label: 'Own',
      account: '7',
    });
    expect(proxyFetchGet).not.toHaveBeenCalled();
  });

  it('hands the key of a cloud model over again', async () => {
    api.fetchChannels.mockResolvedValue({
      model: { choice: 'cloud:big', account: '7', label: 'Big' },
    });
    await refreshChannelModelKey('7');
    expect(api.changeChannelModel).toHaveBeenCalledWith({
      model_platform: 'openai',
      model_type: 'big-1',
      api_key: 'key',
      api_url: 'https://m',
      extra_params: { temperature: 1 },
      choice: 'cloud:big',
      label: 'Big',
      account: '7',
    });
  });

  it('forgets the model of another account', async () => {
    api.fetchChannels.mockResolvedValue({
      model: { choice: 'cloud:big', account: '7', label: 'Big' },
    });
    await refreshChannelModelKey('8');
    expect(api.forgetChannelModel).toHaveBeenCalled();
    expect(proxyFetchGet).not.toHaveBeenCalled();
  });

  it('does nothing without a choice, or for a model that is gone', async () => {
    api.fetchChannels.mockResolvedValue({ model: { choice: null } });
    await refreshChannelModelKey('7');
    cloud.models = [];
    api.fetchChannels.mockResolvedValue({
      model: { choice: 'cloud:big', account: '7', label: 'Big' },
    });
    await refreshChannelModelKey('7');
    expect(api.changeChannelModel).not.toHaveBeenCalled();
    expect(api.forgetChannelModel).not.toHaveBeenCalled();
  });
});
