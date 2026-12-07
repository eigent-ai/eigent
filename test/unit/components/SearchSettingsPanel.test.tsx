import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SAVED = '[saved on this device]';

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
}));
const device = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
}));

vi.mock('@/lib/deviceSettings', () => ({
  SAVED_VALUE_MARKER: '[saved on this device]',
  listConnectorSettings: device.list,
  saveConnectorSetting: device.save,
}));

vi.mock('@/api/http', () => ({
  proxyFetchGet: api.get,
  proxyFetchPost: api.post,
  proxyFetchPut: api.put,
  proxyFetchDelete: api.remove,
}));

vi.mock('@/store/authStore', () => ({
  useAuthStore: () => ({ modelType: 'custom' }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { SearchSettingsPanel } from '@/components/Settings/Connectors/components/SearchSettingsPanel';

describe('SearchSettingsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.post.mockResolvedValue({});
    api.put.mockResolvedValue({});
    api.remove.mockResolvedValue({});
    device.save.mockResolvedValue(undefined);
    device.list.mockResolvedValue([
      {
        id: 'QUERIT_ENABLED',
        config_group: 'Search',
        config_name: 'QUERIT_ENABLED',
        config_value: 'true',
      },
      {
        id: 'GOOGLE_API_KEY',
        config_group: 'Search',
        config_name: 'GOOGLE_API_KEY',
        config_value: SAVED,
      },
      {
        id: 'SEARCH_ENGINE_ID',
        config_group: 'Search',
        config_name: 'SEARCH_ENGINE_ID',
        config_value: SAVED,
      },
    ]);
  });

  afterEach(() => {
    // Search settings never reach the server.
    [api.get, api.post, api.put, api.remove].forEach((mock) =>
      expect(mock).not.toHaveBeenCalled()
    );
  });

  it('loads anonymous Querit mode and saves a BYOK key', async () => {
    const user = userEvent.setup();
    const onConfigured = vi.fn();
    render(<SearchSettingsPanel onConfigured={onConfigured} />);

    const queritSwitch = await screen.findByRole('switch', {
      name: 'Use Querit search',
    });
    expect(queritSwitch).toBeChecked();

    expect(
      screen.getByRole('link', { name: 'Get a Querit API key' })
    ).toHaveAttribute('href', 'https://www.querit.ai/en?sa=eigenttt');
    expect(
      screen.getByRole('link', { name: 'Get a Querit API key' })
    ).toHaveAttribute('target', '_blank');

    await user.type(
      screen.getByPlaceholderText('Leave blank for anonymous mode'),
      'user-querit-key'
    );
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() =>
      expect(device.save).toHaveBeenCalledWith(
        'Search',
        'QUERIT_API_KEY',
        'user-querit-key',
        { runtime: false }
      )
    );
    expect(device.save).toHaveBeenCalledWith(
      'Search',
      'QUERIT_ENABLED',
      'true',
      { runtime: false }
    );
    // A saved value that was not retyped is sent back as its marker.
    expect(device.save).toHaveBeenCalledWith(
      'Search',
      'GOOGLE_API_KEY',
      SAVED,
      { runtime: false }
    );
    expect(onConfigured).toHaveBeenCalledOnce();
  });

  it('allows Querit to be enabled while configs are still loading', async () => {
    const user = userEvent.setup();
    let resolveConfigs: (configs: unknown[]) => void = () => undefined;
    device.list.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveConfigs = resolve;
      })
    );

    render(<SearchSettingsPanel />);

    expect(
      screen.getByRole('heading', { name: 'Querit authentication' })
    ).toBeInTheDocument();
    const queritSwitch = screen.getByRole('switch', {
      name: 'Use Querit search',
    });
    expect(queritSwitch).toBeEnabled();

    await user.click(queritSwitch);
    expect(queritSwitch).toBeChecked();

    await act(async () => {
      resolveConfigs([]);
    });
    expect(queritSwitch).toBeChecked();
  });
});
