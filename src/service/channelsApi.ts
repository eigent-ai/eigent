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

// The chat channels of the local backend: /channels. Settings only; messages
// go from the backend to the chat service and never pass through this window.

import {
  fetchDelete,
  fetchGet,
  fetchPatch,
  fetchPost,
  fetchPut,
} from '@/api/http';
import type { AgentModelConfig } from '@/lib/modelConfig';

export type ChannelState =
  | 'off'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'needs_attention'
  | 'standing_by';

export interface ChannelChat {
  chat_id: string;
  name: string;
  paired_at: number;
  folder: string | null;
  /** Whether this chat may allow terminal commands and other actions. */
  approve_all: boolean;
  is_working: boolean;
}

export interface ChannelInfo {
  channel: string;
  /** The service's own name, the same in every language. */
  label: string;
  enabled: boolean;
  state: ChannelState;
  /** English text from the backend, for a code this window does not know. */
  problem: string | null;
  problem_code: string | null;
  account: string | null;
  account_link: string | null;
  credentials: {
    name: string;
    label: string;
    secret: boolean;
    is_set: boolean;
  }[];
  folders: { path: string; problem: string | null }[];
  pairing_expires_at: number | null;
  chats: ChannelChat[];
}

export interface ChannelModelInfo {
  configured: boolean;
  /** The choice made in this app; null when the backend's own settings apply. */
  choice: string | null;
  /** The account that made the choice. */
  account: string | null;
  label: string | null;
  /** The key of a cloud model is handed over after each start. */
  needs_key: boolean;
}

export interface ChannelsInfo {
  channels: ChannelInfo[];
  model: ChannelModelInfo;
}

export interface PairingCode {
  code: string;
  link: string | null;
  expires_at: number;
  seconds_left: number;
}

export interface ChannelModelChange extends AgentModelConfig {
  choice: string;
  label: string;
  account: string;
}

const path = (channel: string, rest = '') =>
  `/channels/${encodeURIComponent(channel)}${rest}`;

export const fetchChannels = async (): Promise<ChannelsInfo> => {
  const info = await fetchGet('/channels');
  // Another version of the Brain may not know this address.
  if (!Array.isArray(info?.channels) || !info.model) {
    throw new Error('The Brain did not answer with its channels.');
  }
  return info;
};

export const changeChannel = (
  channel: string,
  change: {
    enabled?: boolean;
    credentials?: Record<string, string>;
    folders?: string[];
  }
): Promise<ChannelInfo> => fetchPut(path(channel), change);

export const disconnectChannel = (channel: string): Promise<ChannelInfo> =>
  fetchDelete(path(channel));

export const createPairingCode = (channel: string): Promise<PairingCode> =>
  fetchPost(path(channel, '/pairing-code'));

export const cancelPairingCode = (channel: string): Promise<void> =>
  fetchDelete(path(channel, '/pairing-code'));

export const changeChannelChat = (
  channel: string,
  chatId: string,
  change: { approve_all?: boolean }
): Promise<ChannelInfo> =>
  fetchPatch(path(channel, `/chats/${encodeURIComponent(chatId)}`), change);

export const disconnectChannelChat = (
  channel: string,
  chatId: string
): Promise<ChannelInfo> =>
  fetchDelete(path(channel, `/chats/${encodeURIComponent(chatId)}`));

export const changeChannelModel = (
  change: ChannelModelChange
): Promise<ChannelModelInfo> => fetchPut('/channels/model', change);

export const forgetChannelModel = (): Promise<ChannelModelInfo> =>
  fetchDelete('/channels/model');
