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

import '@/api/http';

import BottomBox from '@/components/ChatBox/BottomBox';
import {
  ContextPanel,
  type ContextPanelHandle,
} from '@/components/ChatBox/BottomBox/ContextPanel';
import { listToolServers } from '@/lib/deviceSettings';
import { useSettingsStore } from '@/store/settingsStore';
import { useSkillsStore } from '@/store/skillsStore';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createRef, useState } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/http')>()),
  proxyFetchGet: vi.fn(async () => ({})),
}));
// The user's tool servers are read from this device.
vi.mock('@/lib/deviceSettings', () => ({
  listToolServers: vi.fn(async () => [
    { id: 7, mcp_name: 'Notion', status: 1 },
    { id: 8, mcp_name: 'Paused', status: 2 },
  ]),
}));
vi.mock('@/api/connectors', () => ({
  fetchConnectedProviders: vi.fn().mockResolvedValue([]),
  providerLabel: (provider: { service: string }) => provider.service,
}));
vi.mock('@/hooks/useIntegrationManagement', () => ({
  useIntegrationManagement: () => ({ installed: {} }),
}));
vi.mock('@/store/serverCapabilityStore', () => {
  const state = {
    capabilities: { features: { connector_gateway: { enabled: false } } },
    status: 'ready',
    fetchCapabilities: vi.fn(),
  };
  return {
    useServerCapabilityStore: (selector: (s: typeof state) => unknown) =>
      selector(state),
  };
});
vi.mock('@/components/ChatBox/BottomBox/BoxFooter', () => ({
  BoxFooter: () => null,
}));

const optionNames = () =>
  screen.getAllByRole('option').map((option) => option.textContent?.trim());

function renderPanel(
  props: Partial<React.ComponentProps<typeof ContextPanel>> = {}
) {
  const ref = createRef<ContextPanelHandle>();
  const handlers = { onAction: vi.fn(), onPickItem: vi.fn() };
  const view = render(
    <ContextPanel
      ref={ref}
      listId="context"
      query=""
      inputValue=""
      {...handlers}
      {...props}
    />
  );
  return { ...view, ref, ...handlers };
}

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  // The real composer measures its caret, which jsdom does not lay out.
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  window.scrollTo = vi.fn() as never;
});

beforeEach(() => {
  useSkillsStore.setState({
    skills: [
      { id: 's1', name: 'docx', skillDirName: 'docx', enabled: true },
      { id: 's2', name: 'pdf', skillDirName: 'pdf', enabled: true },
      { id: 's3', name: 'off', skillDirName: 'off', enabled: false },
    ] as never,
  });
});

describe('ContextPanel', () => {
  it('lists upload and setup actions before enabled skills and connected tools', async () => {
    renderPanel();
    await screen.findByRole('option', { name: 'Notion' });

    expect(optionNames()).toEqual([
      'Add files or photos',
      'Add connectors',
      'Add skills',
      'docx',
      'pdf',
      'Notion',
    ]);
    expect(
      screen.getAllByRole('group').map((group) => group.textContent)
    ).toEqual([
      expect.stringMatching(/^Skills/),
      expect.stringMatching(/^Connectors/),
    ]);
    // No inline token tags or per-row "+".
    expect(screen.getByRole('listbox')).not.toHaveTextContent('#docx');
  });

  it('shows each setup action once with empty libraries', async () => {
    useSkillsStore.setState({ skills: [] });
    vi.mocked(listToolServers).mockResolvedValueOnce([]);
    renderPanel();
    await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
    expect(optionNames()).toEqual([
      'Add files or photos',
      'Add connectors',
      'Add skills',
    ]);
  });

  it('filters every section by the typed keyword and highlights the top match', async () => {
    const { ref, onPickItem } = renderPanel({ query: 'NOT' });
    await screen.findByRole('option', { name: 'Notion' });

    expect(optionNames()).toEqual(['Notion']);
    expect(screen.getByRole('option', { name: 'Notion' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    act(() => {
      expect(ref.current?.pick()).toBe(true);
    });
    expect(onPickItem).toHaveBeenCalledWith(
      expect.objectContaining({ token: '@Notion' })
    );
  });

  it('says so when nothing matches', async () => {
    renderPanel({ query: 'zzz' });
    expect(
      await screen.findByText('No skills or connectors match “zzz”')
    ).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('highlights nothing until the arrow keys move, so Enter can still send', async () => {
    const { ref, onAction } = renderPanel();
    await screen.findByRole('option', { name: 'Notion' });
    act(() => {
      expect(ref.current?.pick()).toBe(false);
    });

    act(() => ref.current?.move(1));
    expect(
      screen.getByRole('option', { name: 'Add files or photos' })
    ).toHaveAttribute('aria-selected', 'true');
    act(() => ref.current?.move(-1));
    expect(screen.getByRole('option', { name: 'Notion' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    act(() => ref.current?.move(1));
    act(() => {
      ref.current?.pick();
    });
    expect(onAction).toHaveBeenCalledWith('upload');
  });

  it('marks items already in the prompt and skips a disabled upload row', async () => {
    const { ref } = renderPanel({
      inputValue: 'summarize #pdf ',
      uploadDisabled: true,
    });
    await screen.findByRole('option', { name: 'Notion' });

    expect(screen.getByRole('option', { name: 'pdf' })).toHaveAttribute(
      'aria-selected',
      'false'
    );
    expect(
      screen.getByRole('option', { name: 'pdf' }).querySelector('svg')
    ).not.toBeNull();
    expect(
      screen.getByRole('option', { name: 'Add files or photos' })
    ).toHaveAttribute('aria-disabled', 'true');
    act(() => ref.current?.move(1));
    expect(
      screen.getByRole('option', { name: 'Add connectors' })
    ).toHaveAttribute('aria-selected', 'true');
  });
});

function Composer({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <BottomBox
        state="input"
        inputProps={{ value, onChange: setValue, onSend: vi.fn() }}
      />
      <output data-testid="prompt">{value}</output>
    </>
  );
}

describe('BottomBox add-context panel', () => {
  const plus = () =>
    screen.getByRole('button', { name: 'Add files, skills, or connectors' });
  const field = () => screen.getByRole('textbox');

  beforeEach(() => {
    // jsdom has no layout. Give Radix a visible anchor for hideWhenDetached.
    const width = vi
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockReturnValue(1024);
    const height = vi
      .spyOn(Element.prototype, 'clientHeight', 'get')
      .mockReturnValue(768);
    const rect = vi
      .spyOn(HTMLDivElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(100, 300, 600, 120));
    return () => {
      width.mockRestore();
      height.mockRestore();
      rect.mockRestore();
    };
  });

  it.each([
    ['docked', undefined, 'top'],
    ['inline', undefined, 'bottom'],
    ['docked', 'bottom', 'bottom'],
  ] as const)(
    'opens outside the %s composer with side override %s on the %s side',
    async (layout, contextPanelSide, side) => {
      const { container } = render(
        <div className="relative overflow-hidden">
          <BottomBox
            layout={layout}
            contextPanelSide={contextPanelSide}
            state="input"
            sessionMode="single-agent"
            inputProps={{}}
          />
        </div>
      );
      // Only the input region ends above the footer actions.
      const input = container.querySelector<HTMLElement>(
        '[data-bottom-box-variant-transition]'
      )!;
      vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(100, 300, 600, 92)
      );
      fireEvent.click(plus());
      const list = screen.getByRole('listbox');
      expect(container).not.toContainElement(list);
      await waitFor(() =>
        expect(list.closest('[data-side]')).toHaveAttribute('data-side', side)
      );
      if (side === 'bottom') {
        await waitFor(() =>
          expect(
            list.closest('[data-radix-popper-content-wrapper]')
          ).toHaveStyle('--radix-popper-anchor-height: 92px')
        );
      }
      expect(list).toBeVisible();
      fireEvent.pointerDown(field());
      fireEvent.focusIn(field());
      expect(list).toBeInTheDocument();
      fireEvent.focusIn(document.body);
      expect(list).not.toBeInTheDocument();
    }
  );

  it('opens one floating panel and closes it again from the + button', () => {
    render(<Composer />);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.click(plus());
    expect(plus()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(field()).toHaveAttribute(
      'aria-controls',
      screen.getByRole('listbox').id
    );

    fireEvent.click(plus());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it.each([
    ['Add connectors', 'connectors'],
    ['Add skills', 'skills'],
  ] as const)('opens %s without editing the prompt', (label, section) => {
    render(<Composer initial="keep my draft" />);
    fireEvent.click(plus());
    fireEvent.click(screen.getByRole('option', { name: label }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByTestId('prompt').textContent).toBe('keep my draft');
    expect(useSettingsStore.getState()).toMatchObject({
      isOpen: true,
      activeSection: section,
    });
    useSettingsStore.getState().closeSettings();
  });

  it('removes only the menu search when opening setup with Enter', () => {
    render(<Composer initial="keep my draft" />);
    fireEvent.click(plus());
    fireEvent.input(field(), {
      target: { textContent: 'keep my draft add skills' },
    });
    expect(optionNames()).toEqual(['Add skills']);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByTestId('prompt').textContent).toBe('keep my draft');
    expect(useSettingsStore.getState()).toMatchObject({
      isOpen: true,
      activeSection: 'skills',
    });
    useSettingsStore.getState().closeSettings();
  });

  it('uses text typed after opening as the search and replaces it with the chosen token', async () => {
    render(<Composer initial="summarize this" />);
    fireEvent.click(plus());

    // Typing into the composer (simulated as a controlled edit).
    fireEvent.input(field(), { target: { textContent: 'summarize this pd' } });
    const listbox = screen.getByRole('listbox');
    await within(listbox).findByRole('option', { name: 'pdf' });
    expect(
      within(listbox)
        .getAllByRole('option')
        .map((o) => o.textContent?.trim())
    ).toEqual(['pdf']);

    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByTestId('prompt')).toHaveTextContent(
      'summarize this #pdf'
    );
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes on Escape without changing the prompt', () => {
    render(<Composer initial="hello" />);
    fireEvent.click(plus());
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('prompt')).toHaveTextContent('hello');
  });
});
