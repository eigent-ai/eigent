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

import { ModelAndThinkingEffortSelect } from '@/components/ChatBox/BottomBox/ModelAndThinkingEffortSelect';
import { useCodexSubscriptionStore } from '@/store/codexSubscriptionStore';
import { useModelVisibilityStore } from '@/store/modelVisibilityStore';
import { useUsageNoticeStore } from '@/store/usageNoticeStore';
import { ThinkingEffort } from '@/types/constants';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  setProjectModel: vi.fn(),
  openSettings: vi.fn(),
  fetchCloudModels: vi.fn(),
  auth: {
    user_id: 1,
    email: '',
    modelType: 'cloud',
    cloud_model_type: 'gpt',
    codex_model_type: 'gpt',
    setModelType: vi.fn(),
    setCloudModelType: vi.fn(),
  },
  selection: null as null | {
    modelType: string;
    model_type?: string;
    model_platform?: string;
    cloud_model_type?: string;
    provider_id?: number;
  },
  spaceDefaultPending: false,
  spaceId: 'space-1',
  spaceChoice: null as null | Record<string, unknown>,
  setSpaceModelChoice: vi.fn(),
  host: {} as Record<string, unknown>,
}));
// The user's own models are saved on the device. The app window lists them
// without a key and a run names one by reference.
const savedModels = vi.hoisted(() => ({
  rows: (): any[] => [],
  error: null as Error | null,
  reads: 0,
}));
vi.mock('@/lib/savedModels', async () => {
  const { localModelList } = await import('../../../helpers/localModels');
  const inventory = async () => {
    savedModels.reads += 1;
    if (savedModels.error) throw savedModels.error;
    const list = localModelList(savedModels.rows());
    return { records: list.records, keyStorage: list.storage };
  };
  return {
    fetchSavedModelInventory: inventory,
    fetchSavedModels: async () => (await inventory()).records,
  };
});
vi.mock('@/api/http', () => ({
  proxyFetchGet: mocks.get,
  proxyFetchPost: mocks.post,
}));
vi.mock('@/store/authStore', () => ({
  useAuthStore: () => mocks.auth,
  getAuthStore: () => mocks.auth,
}));
vi.mock('@/store/cloudModelStore', () => ({
  useCloudModelStore: (selector: (state: unknown) => unknown) =>
    selector({
      models: [
        { id: 'gpt', display_name: 'GPT' },
        { id: 'claude', display_name: 'Claude', min_plan_key: 'plus' },
      ],
      fetchCloudModels: mocks.fetchCloudModels,
      getModelDisplayName: (id: string) => (id === 'gpt' ? 'GPT' : 'Claude'),
      getEffectiveModelId: (id: string) => id,
    }),
}));
vi.mock('@/host/createHost', () => ({ createHost: () => mocks.host }));
// A desktop app with one signed-in Codex account.
function codexHost() {
  return {
    ipcRenderer: { on: vi.fn(), off: vi.fn() },
    electronAPI: {
      codexSubscriptionStatus: vi.fn().mockResolvedValue({
        connected: true,
        status: 'connected',
        account_label: 'me@chatgpt.test',
        active_account_id: 'acct-1',
        accounts: [
          {
            id: 'acct-1',
            active: true,
            connected: true,
            status: 'connected',
            account_label: 'me@chatgpt.test',
            plan_type: 'plus',
            expires_at: null,
            last_error_code: null,
          },
        ],
      }),
      codexSubscriptionModels: vi.fn().mockResolvedValue({
        success: true,
        account_id: 'acct-1',
        models: [
          { slug: 'gpt-main', display_name: 'GPT Main' },
          { slug: 'gpt-mini', display_name: 'GPT Mini' },
        ],
      }),
      codexSubscriptionUsage: vi.fn().mockResolvedValue({
        success: true,
        account_id: 'acct-1',
        usage: {
          plan_type: 'plus',
          limit_reached: false,
          primary: { used_percent: 23, window_minutes: 300, resets_at: null },
          secondary: {
            used_percent: 41,
            window_minutes: 10080,
            resets_at: null,
          },
          fetched_at: '2026-12-17T12:00:00Z',
        },
      }),
    },
  };
}
vi.mock('@/store/projectRuntimeStore', () => ({
  useProjectRuntimeStore: (selector: (state: unknown) => unknown) =>
    selector({
      projects: {
        session: {
          spaceId: mocks.spaceId,
          metadata: {
            modelSelection: mocks.selection,
            spaceModelDefaultPending: mocks.spaceDefaultPending,
          },
        },
      },
      setProjectModel: mocks.setProjectModel,
    }),
}));
vi.mock('@/store/spaceStore', () => ({
  useSpaceStore: (selector: (state: unknown) => unknown) =>
    selector({
      activeSpaceId: 'space-1',
      projectIdIndex: {},
      projectsBySpaceId: {},
      spaces: {
        'space-1': { metadata: { modelSelection: mocks.spaceChoice } },
      },
    }),
}));
vi.mock('@/lib/spaceModelChoice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/spaceModelChoice')>()),
  setSpaceModelChoice: mocks.setSpaceModelChoice,
}));
vi.mock('@/store/settingsStore', () => ({ openSettings: mocks.openSettings }));
const records = [
  {
    id: 1,
    provider_name: 'openai',
    model_type: 'work-model',
    api_key: 'test-a',
    is_valid: 2,
    prefer: true,
  },
  {
    id: 2,
    provider_name: 'openai',
    model_type: 'personal-model',
    api_key: 'test-b',
    is_valid: 2,
  },
  { id: 3, provider_name: 'ollama', model_type: 'local-model', is_valid: 2 },
  {
    id: 4,
    provider_name: 'anthropic',
    model_type: 'invalid-model',
    is_valid: 1,
  },
];
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.selection = null;
  mocks.spaceDefaultPending = false;
  mocks.spaceId = 'space-1';
  mocks.spaceChoice = null;
  mocks.auth.modelType = 'cloud';
  mocks.auth.email = '';
  mocks.auth.codex_model_type = 'gpt';
  mocks.host = {};
  useCodexSubscriptionStore.setState({
    modelsByUser: {},
    modelsLoading: {},
    modelsError: {},
    usageByAccount: {},
  });
  savedModels.rows = () => records;
  savedModels.error = null;
  mocks.get.mockResolvedValue({ items: [] });
  mocks.post.mockResolvedValue({});
  useModelVisibilityStore.setState({ hiddenByAccount: {} });
  useUsageNoticeStore.setState({ subscription: { plan_key: 'free' } });
});
async function openRoot() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /select model/i }));
  await screen.findByRole('button', {
    name: 'Add more',
    exact: true,
  });
  return user;
}
async function open(selectedModel = 'GPT') {
  const user = await openRoot();
  const modelSubmenuTrigger = screen.getByRole('menuitem', {
    name: selectedModel,
  });
  await user.hover(modelSubmenuTrigger);
  await screen.findByRole('menuitemradio', { name: /personal-model/ });
  return user;
}
describe('Configured model input menu', () => {
  it('lists every Codex model beside the account usage and pins the one picked', async () => {
    mocks.auth.email = 'me@eigent.test';
    mocks.auth.codex_model_type = 'gpt-main';
    mocks.host = codexHost();
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={undefined}
      />
    );
    await open();
    // Named "Codex Subscription" in the desktop app.
    const group = await screen.findByRole('group', { name: /codex/i });
    await within(group).findByRole('menuitemradio', { name: 'GPT Mini' });
    expect(
      within(group)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent)
    ).toEqual(['GPT Main', 'GPT Mini']);
    await waitFor(() =>
      expect(group).toHaveTextContent('5-hour 23% · Weekly 41%')
    );
    fireEvent.click(
      within(group).getByRole('menuitemradio', { name: 'GPT Mini' })
    );
    expect(mocks.setProjectModel).toHaveBeenCalledWith('session', {
      modelType: 'codex_subscription',
      codex_model_type: 'gpt-mini',
    });
  });

  it('shows a pending Space default without checking the global model, then pins an explicit choice', async () => {
    mocks.spaceDefaultPending = true;
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={undefined}
      />
    );
    expect(
      screen.getByRole('button', { name: /select model/i })
    ).toHaveTextContent('Space default');
    await open('Space default');
    const defaultModel = screen.getByRole('menuitemradio', { name: 'GPT' });
    expect(defaultModel).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(defaultModel);
    expect(mocks.setProjectModel).toHaveBeenCalledWith('session', {
      modelType: 'cloud',
      cloud_model_type: 'gpt',
    });
    expect(mocks.setSpaceModelChoice).toHaveBeenCalledWith('space-1', {
      modelType: 'cloud',
      cloud_model_type: 'gpt',
    });
  });
  it("shows a pending Session on its Space's saved model", () => {
    mocks.spaceDefaultPending = true;
    mocks.spaceChoice = {
      modelType: 'custom',
      provider_id: 2,
      model_platform: 'openai',
      model_type: 'personal-model',
    };
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={undefined}
      />
    );
    expect(
      screen.getByRole('button', { name: /select model/i })
    ).toHaveTextContent('personal-model');
  });
  it("keeps an older unpinned Session off its Space's saved model", () => {
    mocks.spaceChoice = { modelType: 'cloud', cloud_model_type: 'claude' };
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={undefined}
      />
    );
    expect(
      screen.getByRole('button', { name: /select model/i })
    ).toHaveTextContent('GPT');
  });
  it('shows a single model list grouped by provider without unconfigured or invalid providers', async () => {
    render(
      <ModelAndThinkingEffortSelect thinkingEffort={ThinkingEffort.HIGH} />
    );
    const trigger = screen.getByRole('button', { name: /select model/i });
    expect(trigger).toHaveTextContent('GPT');
    expect(within(trigger).getByText('High')).toHaveClass(
      'text-ds-ink-muted-default'
    );
    expect(trigger).not.toHaveTextContent('|');
    expect(trigger.querySelector('svg')).toBeNull();
    await open();
    expect(screen.getByRole('group', { name: 'Eigent' })).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: 'OpenAI' }).querySelector('img[alt=""]')
    ).toHaveClass('size-ds-16');
    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'OpenAI' })).getAllByRole(
        'menuitemradio'
      )
    ).toHaveLength(2);
    expect(
      within(screen.getByRole('group', { name: 'OpenAI' })).getByRole(
        'menuitemradio',
        { name: 'personal-model' }
      )
    ).toHaveTextContent('personal-model');
    expect(
      screen.queryByText('OpenAI | personal-model')
    ).not.toBeInTheDocument();
    expect(screen.queryByText('invalid-model')).not.toBeInTheDocument();
    expect(screen.queryByText('Custom')).not.toBeInTheDocument();
    expect(screen.queryByText('Anthropic')).not.toBeInTheDocument();
    expect(
      within(screen.getAllByRole('menu')[1]).getAllByRole('separator')
    ).toHaveLength(2);
  });
  it('does not override the model submenu anchor with a visual translation', async () => {
    render(
      <ModelAndThinkingEffortSelect thinkingEffort={ThinkingEffort.HIGH} />
    );
    await open();
    const [modelMenu, modelSubmenu] = screen.getAllByRole('menu');
    expect(modelMenu).toHaveClass('w-[280px]');
    expect(modelSubmenu).toHaveClass('w-max');
    expect(modelSubmenu).not.toHaveClass('min-w-[280px]');
    expect(modelSubmenu.style.translate).toBe('');
  });
  it('updates a Session with the exact record without changing the global default or effort', async () => {
    const effort = vi.fn();
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={ThinkingEffort.HIGH}
        onThinkingEffortChange={effort}
      />
    );
    await open();
    fireEvent.click(
      screen.getByRole('menuitemradio', { name: /personal-model/ })
    );
    expect(mocks.setProjectModel).toHaveBeenCalledWith('session', {
      modelType: 'custom',
      provider_id: 2,
      model_platform: 'openai',
      model_type: 'personal-model',
    });
    expect(mocks.setSpaceModelChoice).toHaveBeenCalledWith('space-1', {
      modelType: 'custom',
      provider_id: 2,
      model_platform: 'openai',
      model_type: 'personal-model',
    });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.auth.setModelType).not.toHaveBeenCalled();
    expect(effort).not.toHaveBeenCalled();
  });
  it('saves a new-Session pick to the active Space, never the global default', async () => {
    render(<ModelAndThinkingEffortSelect thinkingEffort={undefined} />);
    await open();
    fireEvent.click(
      screen.getByRole('menuitemradio', { name: /personal-model/ })
    );
    expect(mocks.setSpaceModelChoice).toHaveBeenCalledWith('space-1', {
      modelType: 'custom',
      provider_id: 2,
      model_platform: 'openai',
      model_type: 'personal-model',
    });
    expect(mocks.setProjectModel).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.auth.setModelType).not.toHaveBeenCalled();
    expect(mocks.auth.setCloudModelType).not.toHaveBeenCalled();
  });
  it("shows the new-Session composer on the active Space's saved model", async () => {
    mocks.spaceChoice = {
      modelType: 'custom',
      provider_id: 2,
      model_platform: 'openai',
      model_type: 'personal-model',
    };
    render(<ModelAndThinkingEffortSelect thinkingEffort={undefined} />);
    expect(
      screen.getByRole('button', { name: /select model/i })
    ).toHaveTextContent('personal-model');
    await open('personal-model');
    expect(
      screen.getByRole('menuitemradio', { name: /personal-model/ })
    ).toHaveAttribute('aria-checked', 'true');
  });
  it('changes effort independently of the selected model', async () => {
    const onChange = vi.fn();
    render(
      <ModelAndThinkingEffortSelect
        thinkingEffort={undefined}
        onThinkingEffortChange={onChange}
      />
    );
    await openRoot();
    const slider = screen.getByRole('slider', { name: 'Thinking effort' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Default');
    fireEvent.change(slider, { target: { value: '3' } });
    expect(onChange).toHaveBeenCalledWith(ThinkingEffort.XHIGH);
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.setProjectModel).not.toHaveBeenCalled();
  });
  it('selects High with one click from Default', async () => {
    const onChange = vi.fn();
    render(
      <ModelAndThinkingEffortSelect
        thinkingEffort={undefined}
        onThinkingEffortChange={onChange}
      />
    );
    await openRoot();
    const slider = screen.getByRole('slider', { name: 'Thinking effort' });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 100,
    } as DOMRect);
    fireEvent.click(slider, { clientX: 50 });
    expect(onChange).toHaveBeenCalledWith(ThinkingEffort.HIGH);
  });
  it('shows the selected effort in the header and resets to inheritance', async () => {
    const onChange = vi.fn();
    render(
      <ModelAndThinkingEffortSelect
        thinkingEffort={ThinkingEffort.XHIGH}
        onThinkingEffortChange={onChange}
      />
    );
    const user = await openRoot();
    const slider = screen.getByRole('slider', { name: 'Thinking effort' });
    expect(slider).toHaveAttribute('min', '0');
    expect(slider).toHaveAttribute('max', '4');
    expect(slider).toHaveValue('3');
    expect(screen.getByText('Thinking effort: Extra High')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
  it('grows the effort thumb from Low to the existing maximum size', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ModelAndThinkingEffortSelect
        thinkingEffort={ThinkingEffort.LOW}
        onThinkingEffortChange={onChange}
      />
    );
    await openRoot();
    const slider = screen.getByRole('slider', { name: 'Thinking effort' });
    const thumb = slider.parentElement?.querySelector('span[aria-hidden]');
    expect(thumb).toHaveClass('size-ds-16');

    rerender(
      <ModelAndThinkingEffortSelect
        thinkingEffort={ThinkingEffort.MAX}
        onThinkingEffortChange={onChange}
      />
    );
    expect(thumb).toHaveClass('size-ds-control-md');
  });
  it('uses the intended track and marker surface tokens', async () => {
    const onChange = vi.fn();
    render(
      <ModelAndThinkingEffortSelect
        thinkingEffort={ThinkingEffort.HIGH}
        onThinkingEffortChange={onChange}
      />
    );
    await openRoot();
    const slider = screen.getByRole('slider', { name: 'Thinking effort' });
    const track = slider.parentElement?.querySelector('svg > path');
    const selectedTrack = slider.parentElement?.querySelector('svg > rect');
    const markers = slider.parentElement?.querySelectorAll(
      'div[aria-hidden] span'
    );
    expect(track).toHaveClass('fill-ds-bg-neutral-default-default');
    expect(selectedTrack).toHaveClass('fill-ds-accent-strong-default');
    expect(markers).toHaveLength(5);
    markers?.forEach((marker) => {
      expect(marker).toHaveClass('bg-ds-neutral-subtle-default');
      expect(marker).not.toHaveClass('bg-ds-ink-inverse');
    });
  });
  it('tells repeated configurations of one model apart', async () => {
    savedModels.rows = () => [
      ...records,
      {
        id: 5,
        provider_name: 'openai',
        model_type: 'personal-model',
        api_key: 'test-c',
        is_valid: 2,
      },
    ];
    render(<ModelAndThinkingEffortSelect thinkingEffort={undefined} />);
    const user = await openRoot();
    await user.hover(screen.getByRole('menuitem', { name: 'GPT' }));
    expect(
      await screen.findByRole('menuitemradio', {
        // Told apart by position: no part of a key is shown.
        name: 'personal-model · #1',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitemradio', { name: 'personal-model · #2' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitemradio', { name: 'work-model' })
    ).toBeInTheDocument();
  });
  it('checks only the pinned record when the provider has several configurations', async () => {
    mocks.selection = {
      modelType: 'custom',
      provider_id: 2,
      model_platform: 'openai',
      model_type: 'personal-model',
    };
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={undefined}
      />
    );
    await open('personal-model');
    expect(
      screen.getByRole('menuitemradio', { name: /personal-model/ })
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      screen.getByRole('menuitemradio', { name: /work-model/ })
    ).toHaveAttribute('aria-checked', 'false');
  });
  it.each(['custom', 'local'])(
    'never substitutes the first %s record for an absent pinned configuration',
    async (modelType) => {
      mocks.selection = {
        modelType,
        model_type: 'removed-model',
        provider_id: 999,
      };
      render(
        <ModelAndThinkingEffortSelect
          projectId="session"
          thinkingEffort={undefined}
        />
      );
      expect(
        screen.getByRole('button', { name: /select model/i })
      ).toHaveTextContent('removed-model');
      await open('removed-model');
      expect(
        screen
          .getAllByRole('menuitemradio')
          .every((item) => item.getAttribute('aria-checked') === 'false')
      ).toBe(true);
    }
  );
  it('hides Eigent choices while preserving the name of a pinned hidden model', async () => {
    useModelVisibilityStore.setState({ hiddenByAccount: { '1': ['claude'] } });
    mocks.selection = { modelType: 'cloud', cloud_model_type: 'claude' };
    render(
      <ModelAndThinkingEffortSelect
        projectId="session"
        thinkingEffort={undefined}
      />
    );
    expect(
      screen.getByRole('button', { name: /select model/i })
    ).toHaveTextContent('Claude');
    await open('Claude');
    expect(
      screen.queryByRole('menuitemradio', { name: 'Claude' })
    ).not.toBeInTheDocument();
  });
  it('opens Models directly from the footer', async () => {
    render(<ModelAndThinkingEffortSelect thinkingEffort={undefined} />);
    const user = await openRoot();
    await user.click(
      screen.getByRole('button', { name: 'Add more', exact: true })
    );
    expect(mocks.openSettings).toHaveBeenCalledWith('models');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(
      screen.getByRole('button', { name: /select model/i })
    ).toHaveAttribute('data-state', 'closed');
  });
  it('keeps read-only sessions non-interactive', async () => {
    render(
      <ModelAndThinkingEffortSelect
        thinkingEffort={ThinkingEffort.LOW}
        readOnly
      />
    );
    await waitFor(() => expect(screen.getByText('GPT')).toBeInTheDocument());
    expect(screen.getByText('Low')).toHaveClass('text-ds-ink-muted-default');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
