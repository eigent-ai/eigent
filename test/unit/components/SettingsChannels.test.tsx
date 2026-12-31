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

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchChannels: vi.fn(),
  changeChannel: vi.fn(),
  disconnectChannel: vi.fn(),
  createPairingCode: vi.fn(),
  cancelPairingCode: vi.fn(),
  changeChannelChat: vi.fn(),
  disconnectChannelChat: vi.fn(),
}));
const model = vi.hoisted(() => ({ choose: vi.fn() }));
const openExternal = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join(' ')}` : key,
  }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/host', () => ({
  useHost: () => ({ electronAPI: { openExternal } }),
}));
vi.mock('@/service/channelsApi', () => api);
vi.mock('@/store/spaceStore', () => ({
  useSpaceStore: (selector: (state: object) => unknown) =>
    selector({
      spaces: {
        one: { id: 'one', name: 'Website', rootPath: '/work/site' },
        two: { id: 'two', name: 'Reports', rootPath: '/work/reports' },
        three: { id: 'three', name: 'No folder', rootPath: null },
      },
    }),
}));
vi.mock('@/store/authStore', () => ({
  useAuthStore: (selector: (state: object) => unknown) =>
    selector({ email: 'person@example.com' }),
}));
vi.mock('@/store/usageNoticeStore', () => ({
  useUsageNoticeStore: (selector: (state: object) => unknown) =>
    selector({ subscription: null }),
}));
vi.mock('@/hooks/useConfiguredModels', () => ({
  useConfiguredModels: () => ({
    records: [],
    cloudModels: [],
    hidden: [],
    cloudAvailable: true,
    codexConnected: true,
  }),
}));
vi.mock('@/lib/channelModel', () => ({
  channelModelAccount: () => 'account',
  chooseChannelModel: model.choose,
  isChannelModelChoice: () => true,
}));
vi.mock('@/lib/configuredModels', () => ({
  configurationHint: () => '',
  providerDefinition: (id: string) => ({ name: id }),
  selectableConfiguredModels: () => [
    { id: 'cloud:a', name: 'Model A', group: 'eigent' },
  ],
}));

import Channels from '@/components/Settings/Channels';

const telegram = {
  channel: 'telegram',
  label: 'Telegram',
  enabled: false,
  state: 'off',
  problem: null,
  problem_code: null,
  account: null,
  account_link: null,
  credentials: [
    { name: 'token', label: 'Bot token', secret: true, is_set: false },
  ],
  folders: [],
  pairing_expires_at: null,
  chats: [],
};
const connected = {
  ...telegram,
  enabled: true,
  state: 'connected',
  account: '@my_bot',
  credentials: [{ ...telegram.credentials[0], is_set: true }],
  folders: [{ path: '/work/site', problem: null }],
  chats: [
    {
      chat_id: '7',
      name: 'Phone',
      paired_at: 1,
      folder: '/work/site',
      approve_all: false,
      is_working: false,
    },
  ],
};
const show = (channel: object, chatModel: object = { configured: true }) =>
  api.fetchChannels.mockResolvedValue({
    channels: [channel],
    model: { choice: null, label: null, ...chatModel },
  });

describe('Settings > Channels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const call of Object.values(api)) call.mockResolvedValue({});
  });

  it('connects a bot with the token that was typed', async () => {
    show(telegram);
    const user = userEvent.setup();
    render(<Channels />);

    const field = await screen.findByLabelText(
      'setting.channels.telegram-token'
    );
    expect(field).toHaveAttribute('type', 'password');
    const connect = screen.getByRole('button', {
      name: 'setting.channels.connect',
    });
    expect(connect).toBeDisabled();
    expect(
      screen.getByText('setting.channels.consent Telegram')
    ).toBeInTheDocument();

    await user.type(field, '123:abc');
    show(connected);
    await user.click(connect);

    expect(api.changeChannel).toHaveBeenCalledWith('telegram', {
      enabled: true,
      credentials: { token: '123:abc' },
    });
    expect(
      await screen.findByText(
        'setting.channels.state-connected @my_bot Telegram'
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText('setting.channels.telegram-token')
    ).not.toBeInTheDocument();
  });

  it('says what is wrong, also for a problem it does not know', async () => {
    show({
      ...connected,
      state: 'needs_attention',
      problem: 'English text',
      problem_code: 'credential_refused',
    });
    const { unmount } = render(<Channels />);
    expect(
      await screen.findByText(
        'setting.channels.problem-credential_refused Telegram'
      )
    ).toBeInTheDocument();
    unmount();

    show({ ...connected, problem: 'Newer problem', problem_code: 'newer' });
    render(<Channels />);
    expect(await screen.findByText('Newer problem')).toBeInTheDocument();
  });

  it('adds and removes the Spaces a chat may work in', async () => {
    show(connected);
    const user = userEvent.setup();
    render(<Channels />);

    await user.click(
      await screen.findByRole('button', { name: 'setting.channels.add-space' })
    );
    // Only Spaces that have a folder and are not in the list yet.
    expect(
      screen.getAllByRole('menuitem').map((item) => item.textContent)
    ).toEqual(['Reports', 'setting.channels.choose-folder']);
    await user.click(screen.getByRole('menuitem', { name: 'Reports' }));
    expect(api.changeChannel).toHaveBeenCalledWith('telegram', {
      folders: ['/work/site', '/work/reports'],
    });

    await user.click(
      await screen.findByRole('button', {
        name: 'setting.channels.remove-space Website',
      })
    );
    expect(api.changeChannel).toHaveBeenLastCalledWith('telegram', {
      folders: [],
    });
  });

  it('asks before a chat may allow every action, not before taking it back', async () => {
    show(connected);
    const user = userEvent.setup();
    const { unmount } = render(<Channels />);

    await user.click(
      await screen.findByRole('switch', {
        name: 'setting.channels.allow-every-action',
      })
    );
    expect(api.changeChannelChat).not.toHaveBeenCalled();
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'setting.channels.allow-confirm',
      })
    );
    expect(api.changeChannelChat).toHaveBeenCalledWith('telegram', '7', {
      approve_all: true,
    });
    unmount();

    show({
      ...connected,
      chats: [{ ...connected.chats[0], approve_all: true }],
    });
    render(<Channels />);
    await user.click(
      await screen.findByRole('switch', {
        name: 'setting.channels.allow-every-action',
      })
    );
    expect(api.changeChannelChat).toHaveBeenLastCalledWith('telegram', '7', {
      approve_all: false,
    });
  });

  it('shows a pairing code and takes it back when closed', async () => {
    show(connected);
    api.createPairingCode.mockResolvedValue({
      code: 'ABCD-1234',
      link: 'https://t.me/my_bot?start=ABCD-1234',
      expires_at: 0,
      seconds_left: 600,
    });
    const user = userEvent.setup();
    render(<Channels />);

    await user.click(
      await screen.findByRole('button', { name: 'setting.channels.add-chat' })
    );
    expect(await screen.findByText('ABCD-1234')).toBeInTheDocument();
    expect(
      screen.getByText('setting.channels.pairing-warning 10')
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'setting.channels.open-service Telegram',
      })
    );
    expect(openExternal).toHaveBeenCalledWith(
      'https://t.me/my_bot?start=ABCD-1234'
    );

    await user.keyboard('{Escape}');
    expect(api.cancelPairingCode).toHaveBeenCalledWith('telegram');
    expect(screen.queryByText('ABCD-1234')).not.toBeInTheDocument();
  });

  it('closes the code by itself once a chat is connected', async () => {
    show({ ...connected, chats: [] });
    api.createPairingCode.mockResolvedValue({
      code: 'ABCD-1234',
      link: null,
      expires_at: 0,
      seconds_left: 600,
    });
    const user = userEvent.setup();
    render(<Channels />);
    await user.click(
      await screen.findByRole('button', { name: 'setting.channels.add-chat' })
    );
    await screen.findByText('ABCD-1234');

    show(connected);
    await waitFor(
      () => expect(screen.queryByText('ABCD-1234')).not.toBeInTheDocument(),
      { timeout: 4500 }
    );
    expect(api.cancelPairingCode).not.toHaveBeenCalled();
  });

  it('asks before it disconnects the channel', async () => {
    show(connected);
    const user = userEvent.setup();
    render(<Channels />);

    await user.click(
      await screen.findByRole('button', {
        name: 'setting.channels.disconnect Telegram',
      })
    );
    expect(api.disconnectChannel).not.toHaveBeenCalled();
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'setting.disconnect',
      })
    );
    expect(api.disconnectChannel).toHaveBeenCalledWith('telegram');
  });

  it('turns on a channel that needs no credential, after its own notice', async () => {
    const whatsapp = {
      ...telegram,
      channel: 'whatsapp',
      label: 'WhatsApp',
      credentials: [],
    };
    show(whatsapp);
    const user = userEvent.setup();
    render(<Channels />);

    expect(
      await screen.findByText('setting.channels.consent-relayed WhatsApp')
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'setting.channels.connect' })
    );
    expect(api.changeChannel).toHaveBeenCalledWith('whatsapp', {
      enabled: true,
      credentials: {},
    });

    show({ ...whatsapp, enabled: true, state: 'connected', account: '+49 1' });
    expect(
      await screen.findByText(
        'setting.channels.state-connected +49 1 WhatsApp',
        {},
        { timeout: 4500 }
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText('setting.channels.whatsapp-change-credential')
    ).not.toBeInTheDocument();
  });

  it('says that a model is missing', async () => {
    show(connected, { configured: false });
    render(<Channels />);
    expect(
      await screen.findByText('setting.channels.model-missing')
    ).toBeInTheDocument();
  });

  it('can load again after the backend did not answer', async () => {
    api.fetchChannels.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    render(<Channels />);
    const retry = await screen.findByRole('button', {
      name: 'setting.channels.try-again',
    });
    show(connected);
    await act(() => user.click(retry));
    expect(await screen.findByText('Phone')).toBeInTheDocument();
  });
});
