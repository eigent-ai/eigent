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
  codexUsageKey,
  useCodexSubscriptionStore,
} from '@/store/codexSubscriptionStore';
import type { CodexModelsResult } from '@/types/codexSubscription';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ codexSubscriptionModels: vi.fn() }));
vi.mock('@/host/createHost', () => ({
  createHost: () => ({ electronAPI: api }),
}));

const EMAIL = 'me@eigent.test';
const list = (accountId: string, slug: string): CodexModelsResult => ({
  success: true,
  account_id: accountId,
  models: [
    {
      slug,
      display_name: slug,
      description: null,
      default_reasoning_level: null,
      supported_reasoning_levels: [],
    },
  ],
});
const store = () => useCodexSubscriptionStore.getState();
const shown = () => ({
  account: store().modelsByUser[EMAIL]?.accountId,
  models: store().modelsByUser[EMAIL]?.models.map(({ slug }) => slug),
  loading: store().modelsLoading[EMAIL],
});

describe('Codex model list', () => {
  let answers: Record<string, (result: CodexModelsResult) => void>;

  beforeEach(() => {
    answers = {};
    api.codexSubscriptionModels.mockReset();
    api.codexSubscriptionModels.mockImplementation(
      (_email: string, id: string) =>
        new Promise((resolve) => {
          answers[id] = resolve;
        })
    );
    useCodexSubscriptionStore.setState({
      modelsByUser: {},
      modelsLoading: {},
      modelsError: {},
      usageByAccount: {},
    });
  });

  it('loads the new account when accounts change during a request', async () => {
    const work = store().fetchModels(EMAIL, { accountId: 'work' });
    const home = store().fetchModels(EMAIL, { accountId: 'home' });
    expect(api.codexSubscriptionModels).toHaveBeenCalledTimes(2);

    answers.home(list('home', 'gpt-home'));
    await home;
    // The earlier account answers last and must not replace the list.
    answers.work(list('work', 'gpt-work'));
    await work;
    expect(shown()).toEqual({
      account: 'home',
      models: ['gpt-home'],
      loading: false,
    });
  });

  it('keeps the current list when an account change is taken back', async () => {
    const work = store().fetchModels(EMAIL, { accountId: 'work' });
    answers.work(list('work', 'gpt-work'));
    await work;

    const home = store().fetchModels(EMAIL, { accountId: 'home' });
    await store().fetchModels(EMAIL, { accountId: 'work' });
    answers.home(list('home', 'gpt-home'));
    await home;
    expect(shown()).toEqual({
      account: 'work',
      models: ['gpt-work'],
      loading: false,
    });
  });

  it('asks once for callers that want the same account', async () => {
    const first = store().fetchModels(EMAIL, { accountId: 'work' });
    const second = store().fetchModels(EMAIL, { accountId: 'work' });
    expect(api.codexSubscriptionModels).toHaveBeenCalledTimes(1);
    answers.work(list('work', 'gpt-work'));
    await Promise.all([first, second]);
    expect(shown().models).toEqual(['gpt-work']);
  });

  it('forgets a disconnected account and its late answer', async () => {
    const usage = { usage: null, fetchedAt: 0, loading: false, errorCode: 'x' };
    useCodexSubscriptionStore.setState({
      usageByAccount: {
        [codexUsageKey(EMAIL, 'work')]: usage,
        [codexUsageKey(EMAIL, 'home')]: usage,
      },
    });
    const work = store().fetchModels(EMAIL, { accountId: 'work' });
    store().forgetAccount(EMAIL, 'work');
    expect(shown().loading).toBe(false);
    answers.work({ success: false, error_code: 'not_connected' });
    await work;

    expect(store().modelsByUser).toEqual({});
    expect(store().modelsError[EMAIL]).toBeUndefined();
    expect(Object.keys(store().usageByAccount)).toEqual([
      codexUsageKey(EMAIL, 'home'),
    ]);
  });

  it('keeps the list of the account that stays', async () => {
    const work = store().fetchModels(EMAIL, { accountId: 'work' });
    answers.work(list('work', 'gpt-work'));
    await work;
    store().forgetAccount(EMAIL, 'home');
    expect(shown().models).toEqual(['gpt-work']);
  });
});
