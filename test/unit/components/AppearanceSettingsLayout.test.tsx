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

import AppearanceSettings from '@/components/Settings/Appearance';
import { useAuthStore } from '@/store/authStore';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/Toast/storageToast', () => ({
  showStorageToast: vi.fn(),
}));

describe('Appearance settings layout', () => {
  beforeEach(() => {
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ textFont: 'Allo', codeFont: 'default' });
  });

  const select = async (name: string, option: string) => {
    fireEvent.keyDown(screen.getByRole('combobox', { name }), {
      key: 'ArrowDown',
    });
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };

  it('offers the system monospace and four bundled developer fonts', async () => {
    render(<AppearanceSettings />);
    const trigger = screen.getByRole('combobox', { name: 'Code font' });
    expect(trigger).toHaveTextContent('System Default');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'System Default',
      'JetBrains Mono',
      'Fira Code',
      'Source Code Pro',
      'Geist Mono',
    ]);
  });

  it.each(['Inter', 'DM Sans'])(
    'uses defaults for removed choices including %s',
    (textFont) => {
      useAuthStore.setState({ textFont, codeFont: 'monospace' });
      render(<AppearanceSettings />);
      expect(
        screen.getByRole('combobox', { name: 'Interface font' })
      ).toHaveTextContent('Allo (Default)');
      expect(
        screen.getByRole('combobox', { name: 'Code font' })
      ).toHaveTextContent('System Default');
    }
  );

  it('groups its settings into divided title-description rows', () => {
    const { container } = render(<AppearanceSettings />);
    const group = container.querySelector('[data-settings-row-group]');

    expect(group).not.toBeNull();

    const rows = group?.querySelectorAll('[data-settings-row]') ?? [];
    const dividers =
      group?.querySelectorAll('[data-settings-row-divider]') ?? [];
    expect(rows).toHaveLength(5);
    expect(dividers).toHaveLength(4);
    expect(dividers[0]).toHaveClass(
      'mx-4',
      'border-x-0',
      'border-t',
      'border-b-0',
      'border-solid',
      'border-ds-hairline-subtle-default'
    );

    const colorMode = screen.getByText('Color mode');
    const theme = screen.getByText('Theme');
    const workspaceBackground = screen.getByText('Workspace background');

    expect(
      within(rows[0] as HTMLElement).getByText(
        'Choose how Eigent looks on this device.'
      )
    ).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).getByText('Choose the app color theme.')
    ).toBeInTheDocument();
    expect(
      within(rows[2] as HTMLElement).getByText(
        /Pattern for the Workforce and Session main panels only/
      )
    ).toBeInTheDocument();
    expect(rows[3]).toContainElement(
      screen.getByRole('combobox', { name: 'Interface font' })
    );
    expect(rows[4]).toContainElement(
      screen.getByRole('combobox', { name: 'Code font' })
    );
    expect(rows[0]).toContainElement(colorMode);
    expect(rows[1]).toContainElement(theme);
    expect(rows[2]).toContainElement(workspaceBackground);

    expect(rows[0].querySelector('[data-settings-row-action]')).toHaveClass(
      'w-[280px]'
    );
    expect(rows[1].querySelector('[data-settings-row-action]')).not.toHaveClass(
      'w-[280px]'
    );
    expect(rows[1].querySelector('[data-theme-select]')).toHaveClass(
      'justify-end'
    );
    expect(rows[1].querySelector('[data-theme-reset-row]')).toHaveClass(
      'justify-end'
    );
    expect(rows[2].querySelector('[data-settings-row-action]')).toHaveClass(
      'w-[280px]'
    );
  });

  it('offers Allo by default and four alternatives on every device', async () => {
    render(<AppearanceSettings />);
    const trigger = screen.getByRole('combobox', { name: 'Interface font' });
    expect(trigger).toHaveTextContent('Allo (Default)');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Allo (Default)',
      'System Default',
      'Geist',
      'Newsreader',
      'IBM Plex Serif',
    ]);
  });

  it('saves independent font choices and lets users return to the defaults', async () => {
    render(<AppearanceSettings />);
    await select('Interface font', 'Newsreader');
    await select('Code font', 'Fira Code');
    expect(useAuthStore.getState()).toMatchObject({
      textFont: 'Newsreader',
      codeFont: 'Fira Code',
    });
    const saved = JSON.parse(localStorage.getItem('auth-storage')!);
    expect(saved.state).toMatchObject({
      textFont: 'Newsreader',
      codeFont: 'Fira Code',
    });
    await select('Interface font', 'Allo (Default)');
    expect(useAuthStore.getState().codeFont).toBe('Fira Code');
    await select('Code font', 'System Default');
    expect(useAuthStore.getState()).toMatchObject({
      textFont: 'Allo',
      codeFont: 'default',
    });
  });
});
