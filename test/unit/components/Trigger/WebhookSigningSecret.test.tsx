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

import { AutomationDashboardView } from '@/components/Trigger/AutomationDashboard';
import { TriggerDialog } from '@/components/Trigger/TriggerDialog';
import { TriggerListItem } from '@/components/Trigger/TriggerListItem';
import Overview from '@/components/Trigger/Triggers';
import { WebhookSigningSecret } from '@/components/Trigger/WebhookSigningSecret';
import { useSpaceStore } from '@/store/spaceStore';
import { useTriggerStore } from '@/store/triggerStore';
import {
  ListenerType,
  RequestType,
  type Trigger,
  TriggerStatus,
  TriggerType,
} from '@/types';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createSecret: vi.fn(),
  createTrigger: vi.fn(),
  fetchSpaceTriggers: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@/service/triggerApi', () => ({
  proxyActivateTrigger: vi.fn(),
  proxyCreateTrigger: mocks.createTrigger,
  proxyCreateWebhookSecret: mocks.createSecret,
  proxyDeactivateTrigger: vi.fn(),
  proxyDeleteTrigger: vi.fn(),
  proxyFetchSpaceTriggers: mocks.fetchSpaceTriggers,
  proxyFetchTriggerExecutions: vi.fn(async () => ({ items: [] })),
  proxyRunTriggerNow: vi.fn(),
  proxySaveAutomationSessionName: vi.fn(async () => undefined),
  proxyUpdateTrigger: vi.fn(),
}));

vi.mock('@/hooks/queries/useTriggerQueries', () => ({
  useTriggerCacheInvalidation: () => ({
    invalidateUserTriggerCount: vi.fn(),
  }),
  useTriggerConfigQuery: () => ({ data: undefined }),
}));

vi.mock('@/hooks/useChatStoreAdapter', () => ({
  default: () => ({
    projectStore: {
      activeProjectId: 'project-1',
      createProject: () => 'automation-session',
      getProjectById: () => null,
      updateProject: vi.fn(),
      removeProject: vi.fn(),
    },
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastError,
    info: vi.fn(),
    success: mocks.toastSuccess,
  },
}));

const SECRET = 'whsec_first-example-abcd';
const NEXT_SECRET = 'whsec_second-example-wxyz';
const WEBHOOK_URL = '/webhook/trigger/example';

const refusedWebhook: Trigger = {
  id: 7,
  user_id: '1',
  name: 'Order received',
  description: '',
  trigger_type: TriggerType.Webhook,
  status: TriggerStatus.Active,
  webhook_url: WEBHOOK_URL,
  webhook_method: RequestType.POST,
  listener_type: ListenerType.Workforce,
  task_prompt: 'Check the order',
  is_single_execution: false,
  has_webhook_secret: false,
  webhook_secret_hint: null,
  webhook_signature_required: true,
  webhook_unsigned_calls_until: null,
};
const protectedWebhook: Trigger = {
  ...refusedWebhook,
  has_webhook_secret: true,
  webhook_secret_hint: 'abcd',
};
const {
  has_webhook_secret: _has,
  webhook_secret_hint: _hint,
  webhook_signature_required: _required,
  webhook_unsigned_calls_until: _until,
  ...olderServerWebhook
} = refusedWebhook;

const answer = (secret: string) => ({
  trigger_id: 7,
  webhook_secret: secret,
  webhook_secret_hint: secret.slice(-4),
});

/** Renders the section the way the editor does, from the stored Automation. */
function StoredSecret() {
  const trigger = useTriggerStore().triggers[0];
  return <WebhookSigningSecret trigger={trigger} />;
}

function renderStored(trigger: Trigger) {
  useTriggerStore.setState({ triggers: [trigger] });
  return render(<StoredSecret />);
}

const silenced: { mockRestore: () => void }[] = [];

beforeEach(() => {
  silenced.push(
    vi.spyOn(console, 'error').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  );
  mocks.toastError.mockReset();
  mocks.createSecret.mockReset();
  mocks.createTrigger.mockReset();
  mocks.fetchSpaceTriggers.mockReset().mockResolvedValue({ items: [] });
  useTriggerStore.setState({ triggers: [] });
  useSpaceStore.setState({ activeSpaceId: 'space-1' });
});

afterEach(() => {
  cleanup();
  // Not restoreAllMocks: it also clears the shared browser stand-ins.
  silenced.splice(0).forEach((spy) => spy.mockRestore());
});

describe('Webhook signing secret', () => {
  it('explains that requests are refused, then shows a new secret once', async () => {
    mocks.createSecret.mockResolvedValue(answer(SECRET));
    const user = userEvent.setup();
    const copied = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    const view = renderStored(refusedWebhook);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Requests to this webhook are refused until it has a signing secret.'
    );
    await user.click(
      screen.getByRole('button', { name: 'Create signing secret' })
    );

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(mocks.createSecret).toHaveBeenCalledWith(7);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText(/can't see it again/)).toBeInTheDocument();
    expect(screen.getByText(/X-Eigent-Webhook-Secret/)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Copy signing secret' })
    );
    expect(copied).toHaveBeenCalledWith(SECRET);

    const [stored] = useTriggerStore.getState().triggers;
    expect(stored).toMatchObject({
      has_webhook_secret: true,
      webhook_secret_hint: 'abcd',
    });
    expect(JSON.stringify(stored)).not.toContain(SECRET);

    // Opened again, only the last characters are left.
    view.unmount();
    render(<StoredSecret />);
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(screen.getByText('Ends in abcd')).toBeInTheDocument();
  });

  it('warns that the current secret stops working before it is replaced', async () => {
    mocks.createSecret.mockResolvedValue(answer(NEXT_SECRET));
    const user = userEvent.setup();
    renderStored(protectedWebhook);

    await user.click(screen.getByRole('button', { name: 'Replace' }));
    let confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(
      'The current secret stops working at once.'
    );
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(mocks.createSecret).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );

    await user.click(screen.getByRole('button', { name: 'Replace' }));
    confirm = await screen.findByRole('alertdialog');
    await user.click(
      within(confirm).getByRole('button', { name: 'Replace secret' })
    );
    expect(await screen.findByText(NEXT_SECRET)).toBeInTheDocument();
    expect(mocks.createSecret).toHaveBeenCalledTimes(1);
    expect(useTriggerStore.getState().triggers[0].webhook_secret_hint).toBe(
      'wxyz'
    );
  });

  it('keeps the webhook as it was and allows another try when creating fails', async () => {
    mocks.createSecret
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(answer(SECRET));
    const user = userEvent.setup();
    renderStored(refusedWebhook);
    const create = () =>
      screen.getByRole('button', { name: 'Create signing secret' });

    await user.click(create());
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        'Could not create the signing secret. Try again.'
      )
    );
    expect(useTriggerStore.getState().triggers[0].has_webhook_secret).toBe(
      false
    );

    await user.click(create());
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
  });

  it('offers a secret without a warning while requests are still accepted', () => {
    renderStored({
      ...refusedWebhook,
      webhook_signature_required: false,
      webhook_unsigned_calls_until: '2027-03-01T12:00:00Z',
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Add a signing secret before .*Mar/)
    ).toBeInTheDocument();
    cleanup();

    renderStored({ ...refusedWebhook, webhook_signature_required: false });
    expect(
      screen.getByText(/only requests that prove they know it/)
    ).toBeInTheDocument();
  });

  it('shows nothing when the server has no signing secrets', () => {
    const { container } = renderStored(olderServerWebhook);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Editing a webhook Automation', () => {
  it('replaces the secret without closing the editor or losing unsaved text', async () => {
    mocks.createSecret.mockResolvedValue(answer(NEXT_SECRET));
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    useTriggerStore.setState({ triggers: [protectedWebhook] });
    render(
      <TriggerDialog
        selectedTrigger={protectedWebhook}
        isOpen
        onOpenChange={onOpenChange}
      />
    );
    const name = screen.getByPlaceholderText('Enter automation name');
    await user.type(name, ' today');

    await user.click(screen.getByRole('button', { name: 'Replace' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(
      within(confirm).getByRole('button', { name: 'Replace secret' })
    );

    expect(await screen.findByText(NEXT_SECRET)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(name).toHaveValue('Order received today');

    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
    await user.click(
      screen.getByRole('button', { name: 'Copy signing secret' })
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'Signing secret copied to clipboard'
    );
  });
});

describe('Automations that need a signing secret', () => {
  const row = (trigger: Trigger) =>
    render(
      <TriggerListItem
        trigger={trigger}
        isSelected={false}
        onRunNow={vi.fn()}
        onSelect={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onToggleActive={vi.fn()}
      />
    );

  it('says so in the list only while requests are refused', () => {
    row(refusedWebhook);
    expect(screen.getByText('Needs a signing secret')).toBeInTheDocument();
    cleanup();

    for (const trigger of [
      protectedWebhook,
      olderServerWebhook,
      { ...refusedWebhook, webhook_signature_required: false },
    ]) {
      row(trigger);
      expect(
        screen.queryByText('Needs a signing secret')
      ).not.toBeInTheDocument();
      cleanup();
    }
  });

  it('says how to fix it on the details page', () => {
    render(
      <AutomationDashboardView trigger={refusedWebhook} executions={[]} />
    );
    expect(
      screen.getByText(/Edit the automation to create one/)
    ).toBeInTheDocument();
  });
});

describe('Creating a webhook Automation', () => {
  function NewAutomation() {
    const [open, setOpen] = useState(true);
    return (
      <TriggerDialog
        selectedTrigger={null}
        isOpen={open}
        onOpenChange={setOpen}
      />
    );
  }

  const createWebhook = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('tab', { name: 'App' }));
    await user.click(screen.getByText('Webhook', { selector: 'span' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
  };

  const fillAndCreate = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(
      screen.getByPlaceholderText('Enter automation name'),
      'Order received'
    );
    await user.type(
      screen.getByPlaceholderText('What should this automation do?'),
      'Check the order'
    );
    await createWebhook(user);
  };

  it('creates its secret and keeps it on screen until the window is closed', async () => {
    mocks.createTrigger.mockResolvedValue(refusedWebhook);
    mocks.createSecret.mockResolvedValue(answer(SECRET));
    const user = userEvent.setup();
    render(<NewAutomation />);
    await fillAndCreate(user);

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(mocks.createSecret).toHaveBeenCalledWith(7);
    expect(useTriggerStore.getState().triggers[0].has_webhook_secret).toBe(
      true
    );

    // A click beside the window must not lose the secret.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(screen.getByText(SECRET)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() =>
      expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    );
  });

  it('keeps the Automation when its secret could not be created', async () => {
    mocks.createTrigger.mockResolvedValue(refusedWebhook);
    mocks.createSecret
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(answer(SECRET));
    const user = userEvent.setup();
    render(<NewAutomation />);
    await fillAndCreate(user);

    await user.click(
      await screen.findByRole('button', { name: 'Create signing secret' })
    );
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(mocks.createTrigger).toHaveBeenCalledTimes(1);
    expect(useTriggerStore.getState().triggers).toHaveLength(1);
  });

  it('asks for no secret when the server has none', async () => {
    mocks.createTrigger.mockResolvedValue(olderServerWebhook);
    const user = userEvent.setup();
    render(<NewAutomation />);
    await fillAndCreate(user);

    expect(
      await screen.findByRole('button', { name: 'Got it' })
    ).toBeInTheDocument();
    expect(mocks.createSecret).not.toHaveBeenCalled();
    expect(screen.queryByText('Signing secret')).not.toBeInTheDocument();
  });

  it('shows the address and secret of a webhook started from an example', async () => {
    mocks.createTrigger.mockResolvedValue(refusedWebhook);
    mocks.createSecret.mockResolvedValue(answer(SECRET));
    const user = userEvent.setup();
    function Automations() {
      const [open, setOpen] = useState(false);
      return (
        <Overview
          selectedTriggerId={null}
          onSelectedTriggerIdChange={vi.fn()}
          isDialogOpen={open}
          onDialogOpenChange={setOpen}
        />
      );
    }
    render(<Automations />);
    const [example] = await screen.findAllByRole('button', { name: /^Set up/ });
    await user.click(example);
    await createWebhook(user);

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(WEBHOOK_URL))).toBeInTheDocument();
  });
});
