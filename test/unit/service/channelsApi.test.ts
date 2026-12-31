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

import { beforeEach, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({ fetchGet: vi.fn() }));

vi.mock('@/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/http')>()),
  fetchGet: http.fetchGet,
}));

import { fetchChannels } from '@/service/channelsApi';

beforeEach(() => vi.clearAllMocks());

it('hands on the channels and their model', async () => {
  const info = { channels: [], model: { configured: false } };
  http.fetchGet.mockResolvedValue(info);
  await expect(fetchChannels()).resolves.toEqual(info);
});

it.each([undefined, null, {}, { channels: [] }, '<html>'])(
  'refuses an answer without channels: %j',
  async (answer) => {
    http.fetchGet.mockResolvedValue(answer);
    await expect(fetchChannels()).rejects.toThrow('did not answer');
  }
);
