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

import { DynamicTriggerConfig } from '@/components/Trigger/DynamicTriggerConfig';
import { TriggerType } from '@/types';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  schema: {} as Record<string, unknown>,
}));

vi.mock('@/api/http', () => ({
  proxyFetchGet: mocks.get,
  proxyFetchPost: mocks.post,
  proxyFetchPut: mocks.put,
}));
vi.mock('@/hooks/queries/useTriggerQueries', () => ({
  useTriggerConfigQuery: () => ({
    data: { schema_: mocks.schema },
    isLoading: false,
    error: null,
  }),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const TYPED = 'unit-test-typed-value-0001';
const MASK = '••••••••••••••••';

function credential(title: string) {
  return {
    type: 'string',
    title,
    'ui:widget': 'text-input',
    'ui:widget:type': 'secret',
    'api:POST': 'configs',
    config_group: 'Slack',
  };
}

function renderForm() {
  return render(
    <DynamicTriggerConfig
      triggerType={TriggerType.Slack}
      value={{}}
      onChange={vi.fn()}
    />
  );
}

describe('trigger settings the server keeps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.schema = {
      type: 'object',
      properties: {
        SLACK_BOT_TOKEN: credential('Bot token'),
        SLACK_SIGNING_SECRET: credential('Signing secret'),
      },
    };
    mocks.get.mockResolvedValue([]);
    mocks.post.mockResolvedValue({ id: 5 });
    mocks.put.mockResolvedValue({ id: 5 });
  });

  it('shows a value as saved from the server flag and never fills the field with it', async () => {
    mocks.get.mockResolvedValue([
      {
        id: 5,
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: '',
        withheld: true,
        is_set: true,
      },
      {
        id: 6,
        config_group: 'Slack',
        config_name: 'SLACK_SIGNING_SECRET',
        config_value: '',
        withheld: true,
        is_set: false,
      },
    ]);
    renderForm();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument()
    );
    expect(mocks.get).toHaveBeenCalledWith('/api/v1/configs', {
      config_group: 'Slack',
    });
    // One value is saved, the other is not.
    expect(screen.getAllByRole('button', { name: 'Update' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Add' })).toHaveLength(1);
    expect(screen.getByDisplayValue(MASK)).toHaveAttribute('type', 'password');
  });

  it('does not reveal anything behind a saved value', async () => {
    const user = userEvent.setup();
    mocks.get.mockResolvedValue([
      {
        id: 5,
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: '',
        is_set: true,
      },
    ]);
    const { container } = renderForm();
    const field = await screen.findByDisplayValue(MASK);

    const reveal = field.parentElement!.querySelector('button')!;
    await user.click(reveal);

    expect(field).toHaveValue(MASK);
    expect(field).toHaveAttribute('type', 'password');
    expect(container).not.toHaveTextContent(TYPED);
  });

  it('sends a value only when a new one was typed', async () => {
    const user = userEvent.setup();
    mocks.get.mockResolvedValue([
      {
        id: 5,
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: '',
        is_set: true,
      },
    ]);
    renderForm();
    const field = await screen.findByDisplayValue(MASK);

    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, TYPED);
    await user.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() =>
      expect(mocks.put).toHaveBeenCalledWith('/api/v1/configs/5', {
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: TYPED,
      })
    );
    // After saving, the field goes back to the mask.
    await waitFor(() => expect(field).toHaveValue(MASK));
  });

  it('fills a record the server lists without a value instead of adding a second one', async () => {
    const user = userEvent.setup();
    mocks.schema = {
      type: 'object',
      properties: { SLACK_SIGNING_SECRET: credential('Signing secret') },
    };
    mocks.get.mockResolvedValue([
      {
        id: 6,
        config_group: 'Slack',
        config_name: 'SLACK_SIGNING_SECRET',
        config_value: '',
        is_set: false,
      },
    ]);
    renderForm();
    const field = await screen.findByDisplayValue('');
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());

    await user.type(field, TYPED);
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(mocks.put).toHaveBeenCalledWith('/api/v1/configs/6', {
        config_group: 'Slack',
        config_name: 'SLACK_SIGNING_SECRET',
        config_value: TYPED,
      })
    );
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('saves a first value with a new record', async () => {
    const user = userEvent.setup();
    renderForm();
    const [field] = await screen.findAllByDisplayValue('');

    await user.type(field, TYPED);
    await user.click(screen.getAllByRole('button', { name: 'Add' })[0]);

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith('/api/v1/configs', {
        config_group: 'Slack',
        config_name: 'SLACK_BOT_TOKEN',
        config_value: TYPED,
      })
    );
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('does not send any other setting to the server', async () => {
    const user = userEvent.setup();
    mocks.schema = {
      type: 'object',
      properties: { NOTION_TOKEN: credential('Notion token') },
    };
    mocks.get.mockResolvedValue([
      {
        id: 9,
        config_group: 'Slack',
        config_name: 'NOTION_TOKEN',
        config_value: '',
        is_set: true,
      },
    ]);
    renderForm();
    const field = await screen.findByDisplayValue('');

    // A setting the server does not keep is never shown as saved.
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    await user.type(field, TYPED);
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(field).toHaveValue(TYPED));
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });
});
