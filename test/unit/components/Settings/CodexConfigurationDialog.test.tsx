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

import { CodexConfigurationDialog } from '@/components/Settings/Models/CodexConfigurationDialog';
import { useCodexSubscriptionStore } from '@/store/codexSubscriptionStore';
import type { CodexAccount } from '@/types/codexSubscription';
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
  auth: {
    email: 'me@eigent.test',
    codex_model_type: 'gpt-main',
    cloud_model_type: 'cloud-gpt',
    modelType: 'cloud',
    setCloudModelType: vi.fn(),
    setCodexModelType: vi.fn(),
    setModelType: vi.fn(),
  },
  inventory: {} as Record<string, unknown>,
  api: {} as Record<string, ReturnType<typeof vi.fn>>,
  notify: vi.fn(),
  setProviderDefault: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess } }));
vi.mock('@/store/cloudModelStore', () => ({
  useCloudModelStore: (selector: (state: unknown) => unknown) =>
    selector({ getEffectiveModelId: (id: string) => id }),
}));

vi.mock('@/store/authStore', () => ({
  useAuthStore: () => mocks.auth,
  getAuthStore: () => mocks.auth,
}));
vi.mock('@/hooks/useConfiguredModels', () => ({
  useConfiguredModels: () => mocks.inventory,
}));
vi.mock('@/host/createHost', () => ({
  createHost: () => ({
    electronAPI: mocks.api,
    ipcRenderer: { on: vi.fn(), off: vi.fn() },
  }),
}));
vi.mock('@/lib/configuredModels', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/configuredModels')>()),
  notifyModelConfigurationsChanged: mocks.notify,
  setConfiguredProviderDefault: mocks.setProviderDefault,
}));

const cloudModel = (id: string, name: string) => ({ id, display_name: name });
const ownModel = (id: number, model: string, prefer = false) => ({
  id,
  provider_name: 'openai',
  model_type: model,
  prefer,
  key_state: 'saved',
  is_valid: true,
});

const account = (
  id: string,
  label: string,
  extra: Partial<CodexAccount> = {}
): CodexAccount => ({
  id,
  active: false,
  connected: true,
  status: 'connected',
  account_label: label,
  plan_type: 'plus',
  expires_at: null,
  last_error_code: null,
  ...extra,
});

function signedIn(accounts: CodexAccount[]) {
  mocks.inventory = {
    records: [],
    cloudModels: [],
    hidden: [],
    cloudAvailable: true,
    codexConnected: accounts.some((item) => item.active && item.connected),
    codexAccounts: accounts,
    codexActiveAccountId: accounts.find((item) => item.active)?.id ?? null,
    codexModels: [
      { slug: 'gpt-main', display_name: 'GPT Main' },
      { slug: 'gpt-mini', display_name: 'GPT Mini' },
    ],
    codexModelsLoading: false,
    codexModelsError: null,
    refreshCodexModels: vi.fn(),
  };
}

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.modelType = 'cloud';
  mocks.auth.codex_model_type = 'gpt-main';
  useCodexSubscriptionStore.setState({
    modelsByUser: {},
    modelsLoading: {},
    modelsError: {},
    usageByAccount: {},
  });
  mocks.api = {
    codexSubscriptionLogin: vi.fn().mockResolvedValue({ success: true }),
    codexSubscriptionDisconnect: vi.fn().mockResolvedValue({ success: true }),
    codexSubscriptionSetActive: vi.fn().mockResolvedValue({ success: true }),
    codexSubscriptionUsage: vi.fn(async (_email: string, id: string) => ({
      success: true,
      account_id: id,
      usage: {
        plan_type: 'plus',
        limit_reached: false,
        primary: {
          used_percent: id === 'work' ? 23 : 90,
          window_minutes: 300,
          resets_at: null,
        },
        secondary: { used_percent: 41, window_minutes: 10080, resets_at: null },
        fetched_at: '2026-12-17T12:00:00Z',
      },
    })),
  };
});

describe('Codex configuration', () => {
  it('lists each signed-in account with its plan and usage', async () => {
    signedIn([
      account('work', 'me@work.test', { active: true }),
      account('home', 'me@home.test', { plan_type: 'pro' }),
    ]);
    render(<CodexConfigurationDialog onClose={vi.fn()} />);

    const list = screen.getByRole('list', { name: 'Accounts' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('me@work.test');
    expect(rows[0]).toHaveTextContent('Plus');
    expect(rows[0]).toHaveTextContent('In use');
    expect(rows[1]).toHaveTextContent('Pro');
    expect(rows[1]).not.toHaveTextContent('In use');

    const meter = await screen.findByRole('progressbar', {
      name: 'me@work.test 5-hour limit used',
    });
    expect(meter).toHaveAttribute('aria-valuenow', '23');
    expect(rows[0]).toHaveTextContent('5-hour limit');
    expect(rows[0]).toHaveTextContent('23% used');
    expect(rows[0]).toHaveTextContent('Weekly limit');
    await waitFor(() => expect(rows[1]).toHaveTextContent('90% used'));
    expect(mocks.api.codexSubscriptionUsage).toHaveBeenCalledWith(
      'me@eigent.test',
      'work'
    );
    expect(mocks.api.codexSubscriptionUsage).toHaveBeenCalledWith(
      'me@eigent.test',
      'home'
    );
  });

  it('picks the model from the account list and saves it', async () => {
    signedIn([account('work', 'me@work.test', { active: true })]);
    const onClose = vi.fn();
    render(<CodexConfigurationDialog onClose={onClose} />);

    const trigger = screen.getByRole('combobox', { name: 'Codex model type' });
    expect(trigger).toHaveTextContent('GPT Main');
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    // Radix portals must stack above the dimmed dialog (z-[51]).
    expect(await screen.findByRole('listbox')).toHaveClass('z-52');
    expect(
      (await screen.findAllByRole('option')).map((option) => option.textContent)
    ).toEqual(['GPT Main', 'GPT Mini']);
    fireEvent.click(screen.getByRole('option', { name: 'GPT Mini' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(mocks.auth.setCodexModelType).toHaveBeenCalledWith('gpt-mini');
    expect(mocks.notify).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('adds another account through a fresh ChatGPT sign-in', async () => {
    signedIn([account('work', 'me@work.test', { active: true })]);
    render(<CodexConfigurationDialog onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add account' }));
    await screen.findByText(/Finish signing in in your browser/);
    expect(mocks.api.codexSubscriptionLogin).toHaveBeenCalledWith(
      'me@eigent.test',
      { add_account: true }
    );
  });

  it('switches the account runs use', async () => {
    const user = userEvent.setup();
    signedIn([
      account('work', 'me@work.test', { active: true }),
      account('home', 'me@home.test'),
    ]);
    render(<CodexConfigurationDialog onClose={vi.fn()} />);

    // The account in use has nothing to switch to.
    expect(
      screen.queryByRole('button', { name: 'Actions for me@work.test' })
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Actions for me@home.test' })
    );
    expect(await screen.findByRole('menu')).toHaveClass('z-52');
    await user.click(
      await screen.findByRole('menuitem', { name: 'Use this account' })
    );
    expect(mocks.api.codexSubscriptionSetActive).toHaveBeenCalledWith(
      'me@eigent.test',
      'home'
    );
    await waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(1));
  });

  async function askToDisconnect(label: string) {
    const user = userEvent.setup();
    render(<CodexConfigurationDialog onClose={vi.fn()} />);
    await user.click(
      screen.getByRole('button', { name: `Disconnect ${label}` })
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: `Disconnect ${label}?`,
    });
    // Nothing happens until the user confirms.
    expect(mocks.api.codexSubscriptionDisconnect).not.toHaveBeenCalled();
    return {
      user,
      dialog,
      confirm: () =>
        user.click(within(dialog).getByRole('button', { name: 'Disconnect' })),
    };
  }

  it('disconnects one of two accounts and says which one runs use next', async () => {
    mocks.auth.modelType = 'codex_subscription';
    signedIn([
      account('work', 'me@work.test', { active: true }),
      account('home', 'me@home.test'),
    ]);
    const { dialog, confirm } = await askToDisconnect('me@work.test');
    expect(dialog).toHaveTextContent('Runs will use me@home.test instead.');
    expect(dialog).not.toHaveTextContent('default model');
    await confirm();

    await waitFor(() => expect(mocks.notify).toHaveBeenCalled());
    expect(mocks.api.codexSubscriptionDisconnect).toHaveBeenCalledWith(
      'me@eigent.test',
      'work'
    );
    expect(mocks.auth.setModelType).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it('says nothing changes for runs when the account is not in use', async () => {
    mocks.auth.modelType = 'codex_subscription';
    signedIn([
      account('spare', 'me@spare.test'),
      account('work', 'me@work.test', { active: true }),
      account('home', 'me@home.test'),
    ]);
    const { dialog, confirm } = await askToDisconnect('me@home.test');
    expect(dialog).not.toHaveTextContent('Runs will use');
    expect(dialog).not.toHaveTextContent('Sessions using a Codex model');
    expect(dialog).not.toHaveTextContent('default model');
    await confirm();

    await waitFor(() => expect(mocks.notify).toHaveBeenCalled());
    expect(mocks.auth.setModelType).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it('disconnects the last account while Codex is the default model', async () => {
    mocks.auth.modelType = 'codex_subscription';
    signedIn([account('work', 'me@work.test', { active: true })]);
    mocks.inventory.cloudModels = [
      cloudModel('cloud-mini', 'Cloud Mini'),
      cloudModel('cloud-gpt', 'Cloud GPT'),
    ];
    useCodexSubscriptionStore.setState({
      modelsByUser: {
        'me@eigent.test': { accountId: 'work', models: [], fetchedAt: 1 },
      },
    });
    const { dialog, confirm } = await askToDisconnect('me@work.test');
    expect(dialog).toHaveTextContent(
      'The default changes to Cloud GPT from Eigent, which uses your credits.'
    );
    await confirm();

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    expect(mocks.auth.setCloudModelType).toHaveBeenCalledWith('cloud-gpt');
    expect(mocks.auth.setModelType).toHaveBeenCalledWith('cloud');
    expect(useCodexSubscriptionStore.getState().modelsByUser).toEqual({});
  });

  it('falls back to the preferred own model before one that uses credits', async () => {
    mocks.auth.modelType = 'codex_subscription';
    signedIn([account('work', 'me@work.test', { active: true })]);
    const preferred = ownModel(2, 'gpt-own', true);
    mocks.inventory.cloudModels = [cloudModel('cloud-gpt', 'Cloud GPT')];
    mocks.inventory.records = [ownModel(1, 'gpt-other'), preferred];
    const { dialog, confirm } = await askToDisconnect('me@work.test');
    expect(dialog).toHaveTextContent(/The default changes to .+\./);
    expect(dialog).not.toHaveTextContent('credits');
    await confirm();

    await waitFor(() =>
      expect(mocks.setProviderDefault).toHaveBeenCalledWith(preferred)
    );
    expect(mocks.auth.setCloudModelType).not.toHaveBeenCalled();
  });

  it('asks for another default when no other model is set up', async () => {
    mocks.auth.modelType = 'codex_subscription';
    signedIn([account('work', 'me@work.test', { active: true })]);
    const { dialog, confirm } = await askToDisconnect('me@work.test');
    expect(dialog).toHaveTextContent('Choose another default');
    await confirm();

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    expect(mocks.auth.setModelType).not.toHaveBeenCalled();
  });

  it('keeps the default model when the disconnect fails', async () => {
    mocks.auth.modelType = 'codex_subscription';
    signedIn([account('work', 'me@work.test', { active: true })]);
    mocks.inventory.cloudModels = [cloudModel('cloud-gpt', 'Cloud GPT')];
    mocks.api.codexSubscriptionDisconnect.mockResolvedValue({ success: false });
    const { confirm } = await askToDisconnect('me@work.test');
    await confirm();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mocks.auth.setModelType).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('asks to sign in before offering models', () => {
    signedIn([]);
    render(<CodexConfigurationDialog onClose={vi.fn()} />);

    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Login' }));
    expect(mocks.api.codexSubscriptionLogin).toHaveBeenCalledWith(
      'me@eigent.test',
      undefined
    );
  });
});
