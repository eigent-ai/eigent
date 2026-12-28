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

import { PreviewBrowserLayer } from '@/components/Session/PreviewPanel/tabs/browser/PreviewBrowserLayer';
import { getPreviewWebview } from '@/components/Session/PreviewPanel/tabs/browser/webviewRegistry';
import { HostProvider } from '@/host';
import i18n from '@/i18n';
import {
  getSessionPreviewSlice,
  NEW_SESSION_DRAFT_SCOPE,
  usePageTabStore,
} from '@/store/pageTabStore';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = { ipcRenderer: null, electronAPI: {} };

function renderLayer() {
  return render(
    <HostProvider host={host}>
      <PreviewBrowserLayer />
    </HostProvider>
  );
}

function getBrowserTab() {
  const tab = getSessionPreviewSlice(usePageTabStore.getState()).tabs.find(
    (candidate) => candidate.type === 'browser'
  );
  if (!tab || tab.type !== 'browser') throw new Error('missing browser tab');
  return tab;
}

function guestContainer(webviewId: string): HTMLElement | null {
  return document.querySelector(`[data-preview-webview-id="${webviewId}"]`);
}

describe('PreviewBrowserLayer', () => {
  beforeEach(() => {
    usePageTabStore.setState({
      sessionPreviewProjectId: null,
      sessionPreviewByProject: {},
      previewBrowserViewport: null,
      previewBrowserViewportByProject: {},
    });
    usePageTabStore.getState().setSessionPreviewProject('project-a');
    usePageTabStore.getState().toggleSessionPreview();
    // Turn the seeded chooser tab into a browser tab for these tests.
    const chooserId = getSessionPreviewSlice(usePageTabStore.getState()).tabs[0]
      .id;
    usePageTabStore.getState().choosePreviewTabType(chooserId, 'browser');
  });

  it('shows two pane browsers with independent bounds and parks only the removed viewport', async () => {
    const store = usePageTabStore.getState();
    store.openBrowserPreview('https://a.example', 'project-a');
    store.openBrowserPreview('https://b.example', 'project-b');
    store.setPreviewBrowserViewport(
      { x: 0, y: 0, width: 600, height: 500 },
      'project-a'
    );
    store.setPreviewBrowserViewport(
      { x: 600, y: 0, width: 600, height: 500 },
      'project-b'
    );
    const tabA = getBrowserTab();
    const tabB = usePageTabStore
      .getState()
      .sessionPreviewByProject['project-b'].tabs.find(
        (t) => t.type === 'browser'
      )!;
    renderLayer();
    await waitFor(() =>
      expect(guestContainer(tabA.webviewId)!.style.opacity).toBe('1')
    );
    expect(guestContainer(tabB.webviewId)!.style.left).toBe('600px');
    act(() => store.setPreviewBrowserViewport(null, 'project-a'));
    await waitFor(() =>
      expect(guestContainer(tabA.webviewId)!.style.visibility).toBe('hidden')
    );
    expect(guestContainer(tabB.webviewId)!.style.visibility).not.toBe('hidden');
    store.setPreviewBrowserViewport(null, 'project-b');
  });

  it('mounts a <webview> guest once a browser tab has a URL', () => {
    renderLayer();
    const tab = getBrowserTab();
    expect(guestContainer(tab.webviewId)).toBeNull();

    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tab.id, { url: 'https://example.com/' });
    });

    const container = guestContainer(tab.webviewId);
    expect(container).not.toBeNull();
    const webview = container!.querySelector('webview');
    expect(webview).not.toBeNull();
    expect(webview!.getAttribute('src')).toBe('https://example.com/');
    expect(webview!.getAttribute('partition')).toBe('persist:session-preview');
    expect(getPreviewWebview(tab.webviewId)).toBe(webview);
  });

  it('does not reuse another pane viewport when focus moves to a browser without bounds', async () => {
    const store = usePageTabStore.getState();
    store.openBrowserPreview('https://a.example', 'project-a');
    store.openBrowserPreview('https://b.example', 'project-b');
    store.setPreviewBrowserViewport(
      { x: 40, y: 0, width: 600, height: 500 },
      'project-a'
    );
    const tabA = getBrowserTab();
    const tabB = getSessionPreviewSlice(
      usePageTabStore.getState(),
      'project-b'
    ).tabs.find((tab) => tab.type === 'browser')!;
    renderLayer();
    act(() => store.setSessionPreviewProject('project-b'));
    await waitFor(() =>
      expect(guestContainer(tabA.webviewId)!.style.opacity).toBe('1')
    );
    expect(guestContainer(tabB.webviewId)!.style.visibility).toBe('hidden');
    expect(guestContainer(tabA.webviewId)!.style.left).toBe('40px');
  });

  it('focuses the owning Session when its guest gains focus and cleans up on unmount', async () => {
    const runtime = useProjectRuntimeStore.getState();
    runtime.createProject('A', undefined, 'project-a');
    runtime.createProject('B', undefined, 'project-b');
    const store = usePageTabStore.getState();
    store.openBrowserPreview('https://a.example', 'project-a');
    store.setPreviewBrowserViewport(
      { x: 0, y: 0, width: 600, height: 500 },
      'project-a'
    );
    const tab = getBrowserTab();
    const layer = renderLayer();
    await waitFor(() =>
      expect(guestContainer(tab.webviewId)!.style.opacity).toBe('1')
    );
    const guest = getPreviewWebview(tab.webviewId)!;
    act(() => guest.dispatchEvent(new FocusEvent('focus')));
    expect(useProjectRuntimeStore.getState().activeProjectId).toBe('project-a');
    expect(usePageTabStore.getState().sessionPreviewProjectId).toBe(
      'project-a'
    );
    layer.unmount();
    act(() => runtime.setActiveProject('project-b'));
    guest.dispatchEvent(new FocusEvent('focus'));
    expect(useProjectRuntimeStore.getState().activeProjectId).toBe('project-b');
  });

  it('focuses the owning Session when the desktop host reports a press in its guest', async () => {
    const runtime = useProjectRuntimeStore.getState();
    runtime.createProject('A', undefined, 'project-a');
    runtime.createProject('B', undefined, 'project-b');
    runtime.setActiveProject('project-b');
    const store = usePageTabStore.getState();
    store.openBrowserPreview('https://a.example', 'project-a');
    store.setPreviewBrowserViewport(
      { x: 0, y: 0, width: 600, height: 500 },
      'project-a'
    );
    const tab = getBrowserTab();
    let report: ((guestWebContentsId: number) => void) | undefined;
    const unsubscribe = vi.fn();
    const desktopHost = {
      ipcRenderer: null,
      electronAPI: {
        onPreviewGuestPointerDown: vi.fn(
          (callback: (guestWebContentsId: number) => void) => {
            report = callback;
            return unsubscribe;
          }
        ),
      },
    };
    const layer = render(
      <HostProvider host={desktopHost}>
        <PreviewBrowserLayer />
      </HostProvider>
    );
    await waitFor(() =>
      expect(guestContainer(tab.webviewId)!.style.opacity).toBe('1')
    );
    const guest = getPreviewWebview(tab.webviewId)!;
    guest.getWebContentsId = () => 42;

    act(() => report!(7));
    expect(useProjectRuntimeStore.getState().activeProjectId).toBe('project-b');

    act(() => report!(42));
    expect(useProjectRuntimeStore.getState().activeProjectId).toBe('project-a');
    expect(usePageTabStore.getState().sessionPreviewProjectId).toBe(
      'project-a'
    );

    // Before the guest attaches, Electron's guest methods throw.
    act(() => runtime.setActiveProject('project-b'));
    guest.getWebContentsId = () => {
      throw new Error('The WebView must be attached to the DOM');
    };
    act(() => report!(42));
    expect(useProjectRuntimeStore.getState().activeProjectId).toBe('project-b');

    layer.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('positions the active guest over the published viewport and parks it when closed', async () => {
    renderLayer();
    const tab = getBrowserTab();
    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tab.id, { url: 'https://example.com/' });
      usePageTabStore
        .getState()
        .setPreviewBrowserViewport({ x: 100, y: 50, width: 640, height: 480 });
    });

    const container = guestContainer(tab.webviewId)!;
    expect(container.style.left).toBe('100px');
    expect(container.style.width).toBe('640px');
    expect(container.style.borderRadius).toBe('0');
    expect(container.style.visibility).not.toBe('hidden');

    // Closing the panel parks the guest (kept alive, hidden) — no unmount.
    // Parking happens after a short opacity fade, hence the waitFor.
    act(() => {
      usePageTabStore.getState().closeSessionPreview();
    });
    await waitFor(() =>
      expect(guestContainer(tab.webviewId)!.style.visibility).toBe('hidden')
    );
    const parked = guestContainer(tab.webviewId)!;
    expect(parked.querySelector('webview')).not.toBeNull();
  });

  it('keeps guests of other projects parked and restores them on switch-back', async () => {
    renderLayer();
    const tabA = getBrowserTab();
    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tabA.id, { url: 'https://a.example.com/' });
      usePageTabStore
        .getState()
        .setPreviewBrowserViewport({ x: 0, y: 0, width: 800, height: 600 });
    });
    expect(guestContainer(tabA.webviewId)!.style.visibility).not.toBe('hidden');

    act(() => {
      usePageTabStore.getState().setSessionPreviewProject('project-b');
    });
    // Project A's guest stays mounted (history preserved) but parks after the fade.
    await waitFor(() =>
      expect(guestContainer(tabA.webviewId)!.style.visibility).toBe('hidden')
    );

    act(() => {
      usePageTabStore.getState().setSessionPreviewProject('project-a');
    });
    expect(guestContainer(tabA.webviewId)!.style.visibility).not.toBe('hidden');
  });

  it('remounts a handed-off preview under its owner after renderer hydration', async () => {
    const url = 'http://localhost:8080/index.html';
    usePageTabStore.getState().openBrowserPreview(url, 'project-a');
    const tab = getBrowserTab();
    const layer = renderLayer();
    const originalGuest = getPreviewWebview(tab.webviewId);
    expect(originalGuest).toBeDefined();
    const saved = window.localStorage.getItem('eigent-page-tab')!;

    layer.unmount();
    expect(getPreviewWebview(tab.webviewId)).toBeUndefined();
    usePageTabStore.setState({ sessionPreviewByProject: {} });
    window.localStorage.setItem('eigent-page-tab', saved);
    await usePageTabStore.persist.rehydrate();
    usePageTabStore.getState().setSessionPreviewProject('project-b');
    renderLayer();
    // Cold background tabs mount lazily when their owning Session is selected.
    expect(guestContainer(tab.webviewId)).toBeNull();

    act(() => {
      usePageTabStore.getState().setSessionPreviewProject('project-a');
      usePageTabStore
        .getState()
        .setPreviewBrowserViewport({ x: 0, y: 0, width: 800, height: 600 });
    });
    const restoredGuest = getPreviewWebview(tab.webviewId);
    expect(restoredGuest).toBeDefined();
    expect(restoredGuest).not.toBe(originalGuest);
    expect(restoredGuest?.getAttribute('src')).toBe(url);
    expect(getBrowserTab().webviewId).toBe(tab.webviewId);
    expect(guestContainer(tab.webviewId)?.style.visibility).not.toBe('hidden');
  });

  it('keeps a New session draft page live when its tab moves to the started Session', () => {
    usePageTabStore.setState({
      sessionPreviewProjectId: null,
      sessionPreviewByProject: {},
      sessionSummaryOpenByProject: {},
    });
    usePageTabStore
      .getState()
      .setSessionPreviewProject(NEW_SESSION_DRAFT_SCOPE);
    usePageTabStore.getState().openPreviewTab('browser');
    renderLayer();
    const tab = getBrowserTab();
    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tab.id, { url: 'https://example.com/' });
    });
    const webview = guestContainer(tab.webviewId)!.querySelector(
      'webview'
    ) as HTMLElement & Record<string, unknown>;

    act(() => {
      usePageTabStore.getState().handOffNewSessionDraft('started');
    });

    // Same element: the page is not reloaded by the handoff.
    expect(guestContainer(tab.webviewId)!.querySelector('webview')).toBe(
      webview
    );
    webview.getURL = () => 'https://example.com/next';
    webview.getTitle = () => 'Next';
    webview.isLoading = () => false;
    act(() => {
      webview.dispatchEvent(new Event('did-navigate'));
    });
    // Navigation now lands in the started Session's slice.
    expect(
      usePageTabStore.getState().sessionPreviewByProject.started.tabs
    ).toContainEqual(
      expect.objectContaining({ url: 'https://example.com/next' })
    );
    expect(
      usePageTabStore.getState().sessionPreviewByProject[
        NEW_SESSION_DRAFT_SCOPE
      ]
    ).toBeUndefined();
  });

  it('feeds guest navigation events back into the per-project store slice', () => {
    renderLayer();
    const tab = getBrowserTab();
    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tab.id, { url: 'https://example.com/' });
    });

    const webview = guestContainer(tab.webviewId)!.querySelector(
      'webview'
    ) as HTMLElement & Record<string, unknown>;
    webview.getURL = () => 'https://example.com/report';
    webview.getTitle = () => 'Quarterly report';
    webview.isLoading = () => false;
    webview.canGoBack = () => true;
    webview.canGoForward = () => false;

    act(() => {
      webview.dispatchEvent(new Event('did-navigate'));
    });

    const updated = getBrowserTab();
    expect(updated.title).toBe('Quarterly report');
    expect(updated.url).toBe('https://example.com/report');
    expect(updated.navigation).toMatchObject({
      url: 'https://example.com/report',
      canGoBack: true,
      canGoForward: false,
    });
    // Events land in the per-project record (the single source of truth).
    expect(
      usePageTabStore.getState().sessionPreviewByProject['project-a'].tabs
    ).toContainEqual(updated);
  });

  it('shows a main-frame failure and keeps it visible until a retry finishes', () => {
    renderLayer();
    act(() =>
      usePageTabStore.getState().openBrowserPreview('http://localhost:8080/')
    );
    const tab = getBrowserTab();
    const guest = getPreviewWebview(tab.webviewId)!;
    guest.getURL = () => 'chrome-error://chromewebdata/';
    guest.isLoading = () => false;
    const fail = (code: number, main = true) => {
      const event = Object.assign(new Event('did-fail-load'), {
        errorCode: code,
        isMainFrame: main,
        validatedURL: 'http://localhost:8080/',
      });
      act(() => guest.dispatchEvent(event));
    };
    fail(-105, false);
    fail(-3);
    expect(getBrowserTab().navigation.loadError).toBeUndefined();
    fail(-102);
    act(() => guest.dispatchEvent(new Event('did-stop-loading')));
    expect(getBrowserTab().navigation).toMatchObject({
      isLoading: false,
      loadError: { code: -102, url: 'http://localhost:8080/' },
    });
    expect(getBrowserTab().url).toBe('http://localhost:8080/');
    expect(guestContainer(tab.webviewId)!.style.visibility).toBe('hidden');
    act(() => guest.dispatchEvent(new Event('did-finish-load')));
    expect(getBrowserTab().navigation.loadError).toBeDefined();
    guest.getURL = () => 'http://localhost:8080/';
    act(() => guest.dispatchEvent(new Event('did-start-loading')));
    expect(getBrowserTab().navigation.loadError).toEqual({
      code: -102,
      url: 'http://localhost:8080/',
    });
    expect(guestContainer(tab.webviewId)!.style.visibility).toBe('hidden');
    act(() => guest.dispatchEvent(new Event('did-finish-load')));
    expect(getBrowserTab().navigation.loadError).toBeUndefined();
  });

  it('retries the last successfully reported URL when Chromium omits the failed URL', () => {
    renderLayer();
    act(() =>
      usePageTabStore.getState().openBrowserPreview('http://localhost:8080/')
    );
    const tab = getBrowserTab();
    const guest = getPreviewWebview(tab.webviewId)!;
    guest.getURL = () => 'http://localhost:8080/report';
    guest.isLoading = () => false;
    act(() => guest.dispatchEvent(new Event('did-navigate')));
    guest.getURL = () => 'chrome-error://chromewebdata/';

    act(() =>
      guest.dispatchEvent(
        Object.assign(new Event('did-fail-load'), {
          errorCode: -102,
          isMainFrame: true,
          validatedURL: '',
        })
      )
    );

    expect(getBrowserTab().navigation.loadError?.url).toBe(
      'http://localhost:8080/report'
    );
  });

  it('keeps the current guest mounted when the language changes', async () => {
    renderLayer();
    const tab = getBrowserTab();
    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tab.id, { url: 'https://example.com/' });
    });

    const webview = guestContainer(tab.webviewId)!.querySelector('webview');
    expect(webview).not.toBeNull();

    await act(async () => {
      await i18n.changeLanguage('de');
    });

    expect(guestContainer(tab.webviewId)!.querySelector('webview')).toBe(
      webview
    );
    expect(getBrowserTab().title).toBe('Neuer Tab');

    await act(async () => {
      await i18n.changeLanguage('en-US');
    });
  });

  it('evicts guests of projects left out of scope beyond the idle window', () => {
    vi.useFakeTimers();
    try {
      renderLayer();
      const tab = getBrowserTab();
      act(() => {
        usePageTabStore
          .getState()
          .updateBrowserPreviewTab(tab.id, { url: 'https://a.example.com/' });
      });
      expect(guestContainer(tab.webviewId)).not.toBeNull();

      act(() => {
        usePageTabStore.getState().setSessionPreviewProject('project-b');
      });
      // Still alive shortly after leaving scope…
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(guestContainer(tab.webviewId)).not.toBeNull();

      // …but destroyed once it has idled past the eviction window.
      act(() => {
        vi.advanceTimersByTime(11 * 60_000);
      });
      expect(guestContainer(tab.webviewId)).toBeNull();
      expect(getPreviewWebview(tab.webviewId)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('destroys the guest only when its tab is closed', () => {
    renderLayer();
    const tab = getBrowserTab();
    act(() => {
      usePageTabStore
        .getState()
        .updateBrowserPreviewTab(tab.id, { url: 'https://example.com/' });
    });
    expect(guestContainer(tab.webviewId)).not.toBeNull();

    act(() => {
      usePageTabStore.getState().closeSessionPreviewTab(tab.id);
    });
    expect(guestContainer(tab.webviewId)).toBeNull();
    expect(getPreviewWebview(tab.webviewId)).toBeUndefined();
  });
});
