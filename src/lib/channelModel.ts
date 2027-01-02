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

// Hands the model a person picked for chats to the local backend.
//
// Chats start Tasks while no Session is open, so the backend needs to know
// the model by itself. A model of the user's own is passed as a reference and
// its key stays with the desktop host. An Eigent cloud model needs the
// account's key; the backend keeps it in memory only, so the app hands it
// over again after each start.

import { proxyFetchGet } from '@/api/http';
import type { ConfiguredModelChoice } from '@/lib/configuredModels';
import { buildAgentModelConfigFromProvider } from '@/lib/modelConfig';
import {
  changeChannelModel,
  fetchChannels,
  forgetChannelModel,
  type ChannelModelInfo,
} from '@/service/channelsApi';
import {
  cloudModelRequestExtraParams,
  getCloudModelStore,
  type CloudModel,
} from '@/store/cloudModelStore';

/** Codex signs in through the app window, so a chat cannot use it. */
export type ChannelModelChoice = Exclude<
  ConfiguredModelChoice,
  { codexModel: string }
>;

export function isChannelModelChoice(
  choice: ConfiguredModelChoice
): choice is ChannelModelChoice {
  return !('codexModel' in choice);
}

/** Names the signed-in account, as the model lists do. */
export function channelModelAccount(state: {
  user_id?: number | string | null;
  email?: string | null;
}): string {
  return String(state.user_id || state.email || 'local');
}

async function cloudModelChange(model: CloudModel) {
  const key = await proxyFetchGet('/api/v1/user/key');
  if (!key?.value) throw new Error('The account has no cloud model key');
  return {
    model_platform: model.model_platform,
    model_type: model.model_type,
    api_key: String(key.value),
    api_url: String(key.api_url ?? ''),
    extra_params: cloudModelRequestExtraParams(model),
  };
}

export async function chooseChannelModel(
  choice: ChannelModelChoice,
  account: string
): Promise<ChannelModelInfo> {
  const config =
    'cloudModel' in choice
      ? await cloudModelChange(choice.cloudModel)
      : buildAgentModelConfigFromProvider(choice.record);
  return changeChannelModel({
    ...config,
    choice: choice.id,
    label: choice.name,
    account,
  });
}

const CLOUD_CHOICE = /^cloud:(.+)$/;

/**
 * Give the backend the current key when chats use a cloud model. A model that
 * another account chose is forgotten: its credits are not this account's.
 */
export async function refreshChannelModelKey(account: string): Promise<void> {
  const { model } = await fetchChannels();
  if (!model.choice) return;
  if (model.account !== account) {
    await forgetChannelModel();
    return;
  }
  const cloudId = CLOUD_CHOICE.exec(model.choice)?.[1];
  if (!cloudId) return;
  const store = getCloudModelStore();
  await store.fetchCloudModels();
  const cloudModel = getCloudModelStore().models.find(
    (item) => item.id === cloudId
  );
  // Retired since. The backend asks for its key until another one is chosen.
  if (!cloudModel) return;
  await changeChannelModel({
    ...(await cloudModelChange(cloudModel)),
    choice: model.choice,
    label: model.label ?? cloudModel.display_name,
    account,
  });
}
