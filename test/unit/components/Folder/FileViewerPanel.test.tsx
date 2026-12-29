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

import { FileViewerPanel } from '@/components/Folder';
import { pdfPreviewUrl } from '@/components/Folder/PdfPreview';
import { HostProvider } from '@/host';
import type { SubframeLoadFailure } from '@/shared/subframeLoadFailure';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ChatBox/MessageItem/MarkDown', () => ({
  MarkDown: ({ content, profile }: { content: string; profile?: string }) => (
    <article data-markdown-profile={profile}>{content}</article>
  ),
}));

vi.mock('@/components/CodeViewer/SourceCodeViewer', () => ({
  SourceCodeViewer: ({
    value,
    path,
    appearance,
  }: {
    value: string;
    path: string;
    appearance: string;
  }) => (
    <pre
      data-testid="source-code-viewer"
      data-path={path}
      data-appearance={appearance}
    >
      {value}
    </pre>
  ),
}));

type ViewerFile = NonNullable<
  ComponentProps<typeof FileViewerPanel>['selectedFile']
>;

const callbacks = {
  onRevealFile: vi.fn(),
  onDownloadFile: vi.fn(),
  onOpenExternalFile: vi.fn(),
  onToggleSourceCode: vi.fn(),
};

function textFile(overrides: Partial<ViewerFile> = {}): ViewerFile {
  return {
    name: 'notes.txt',
    path: '/workspace/notes.txt',
    relativePath: 'notes.txt',
    type: 'txt',
    content: 'hello from the file',
    ...overrides,
  };
}

function renderViewer(
  selectedFile: ViewerFile | null,
  overrides: Partial<ComponentProps<typeof FileViewerPanel>> = {}
) {
  return render(
    <FileViewerPanel
      selectedFile={selectedFile}
      loading={false}
      isShowSourceCode={false}
      breadcrumbSegments={selectedFile ? ['Workspace', selectedFile.name] : []}
      projectFiles={[]}
      {...callbacks}
      {...overrides}
    />
  );
}

describe('FileViewerPanel toolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('static path tooltip interactions', () => {
    let restoreMatches: (() => void) | undefined;

    beforeEach(() => {
      // These Radix tooltips use ordinary DOM. Floating UI's exact :modal
      // query stalls in jsdom/nwsapi on CI; preserve all other selectors.
      expect(document.querySelector('dialog, [popover]')).toBeNull();
      expect(document.fullscreenElement ?? null).toBeNull();
      const originalMatches = Element.prototype.matches;
      const matchesSpy = vi
        .spyOn(Element.prototype, 'matches')
        .mockImplementation(function (this: Element, selector: string) {
          return selector === ':modal'
            ? false
            : originalMatches.call(this, selector);
        });
      restoreMatches = () => matchesSpy.mockRestore();
    });

    afterEach(() => {
      try {
        cleanup();
      } finally {
        restoreMatches?.();
      }
    });

    it('reveals the static path on keyboard focus and dismisses it with Escape', async () => {
      const user = userEvent.setup();
      const path = 'references/examples/a-very-long-document-name.md';
      const onBreadcrumbSegmentClick = vi.fn();
      renderViewer(textFile(), {
        pathPresentation: 'file-path',
        breadcrumbSegments: path.split('/'),
        onBreadcrumbSegmentClick,
      });

      const pathText = screen.getByText(path);
      expect(
        screen.queryByRole('navigation', { name: 'File path' })
      ).toBeNull();
      expect(screen.queryByRole('group', { name: 'File path' })).toBeNull();
      await user.tab();
      expect(pathText.parentElement).toHaveFocus();
      expect(await screen.findByRole('tooltip')).toHaveTextContent(path);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
      expect(pathText.parentElement).toHaveFocus();

      await user.click(pathText);
      expect(callbacks.onRevealFile).not.toHaveBeenCalled();
      expect(onBreadcrumbSegmentClick).not.toHaveBeenCalled();
    });

    it('keeps source switching and file-tree controls working beside a static path', async () => {
      const user = userEvent.setup();
      const onToggleFileTree = vi.fn();
      renderViewer(textFile({ name: 'SKILL.md', type: 'md' }), {
        pathPresentation: 'file-path',
        breadcrumbSegments: ['SKILL.md'],
        isFileTreeOpen: true,
        onToggleFileTree,
      });

      await user.click(screen.getByRole('button', { name: 'Source' }));
      expect(callbacks.onToggleSourceCode).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole('button', { name: 'Hide file tree' }));
      expect(onToggleFileTree).toHaveBeenCalledTimes(1);
    });
  });

  it.each([true, false])(
    'keeps the blocked-preview action working with a static path (remote: %s)',
    async (isRemote) => {
      renderViewer(
        textFile({
          isRemote,
          content: undefined,
          preview: {
            kind: 'blocked',
            reason: 'too-large',
            size: 100,
            limit: 50,
          },
        }),
        {
          pathPresentation: 'file-path',
          canRevealFile: !isRemote,
          onOpenExternalFile: undefined,
        }
      );

      const recoveryAction = screen.getByRole('button', {
        name: isRemote ? 'Download' : 'Show in folder',
      });
      expect(recoveryAction.closest('header')).not.toBeNull();
      await userEvent.setup().click(recoveryAction);
      expect(
        isRemote ? callbacks.onDownloadFile : callbacks.onRevealFile
      ).toHaveBeenCalledTimes(1);
    }
  );

  it('truncates a long file path instead of showing a scrollbar', () => {
    renderViewer(
      textFile({
        name: 'a-very-long-document-name-that-should-ellipsis.md',
      })
    );

    const breadcrumb = screen.getByRole('navigation', { name: 'File path' });
    expect(breadcrumb.closest('header')).toHaveClass('flex-wrap');
    expect(breadcrumb).toHaveClass('overflow-hidden');
    expect(breadcrumb).not.toHaveClass('scrollbar-always-visible');
    expect(breadcrumb).not.toHaveClass('overflow-x-auto');
    expect(
      screen.getByText('a-very-long-document-name-that-should-ellipsis.md')
    ).toHaveClass('truncate');
  });

  it('does not render file actions until a file is selected', () => {
    renderViewer(null);

    expect(screen.queryByRole('navigation', { name: 'File path' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Copy file content' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open in' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download file' })).toBeNull();
  });

  it('shows Finder as the primary action beside a separate Open in menu', () => {
    renderViewer(textFile(), {
      openInActions: [
        {
          id: 'finder',
          label: 'Show in Finder',
          icon: <span aria-hidden>F</span>,
          onSelect: vi.fn(),
        },
      ],
    });

    const openInButton = screen.getByRole('button', { name: 'Open in' });
    expect(
      screen.getByRole('button', { name: 'Show in Finder' })
    ).toBeInTheDocument();
    expect(openInButton).toHaveAttribute('aria-haspopup', 'menu');
    expect(openInButton.querySelectorAll('svg')).toHaveLength(1);
    expect(
      screen.queryByRole('button', { name: 'Copy file content' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download file' })).toBeNull();
  });

  it.each([1000, 1024 * 1024 + 1])(
    'keeps the complete-file warning visibly beside the preview for a %s byte file',
    (totalBytes) => {
      renderViewer(
        textFile({
          preview: {
            kind: 'text',
            completeness: 'truncated',
            bytesRead: 386,
            totalBytes,
          },
        })
      );
      const notice = screen.getByText(
        /Previewing 386 B of .+\. The complete file was not loaded\./
      );
      expect(notice.closest('header')).toBeNull();
      expect(notice).toHaveAttribute('aria-live', 'polite');
    }
  );

  it.each([0, 10])(
    'does not warn for complete %i B unknown-extension text',
    (bytes) => {
      renderViewer(
        textFile({
          name: 'unsupported.xyz',
          type: 'xyz',
          content: bytes ? 'weird ext\n' : '',
          preview: {
            kind: 'text',
            completeness: 'complete',
            bytesRead: bytes,
            totalBytes: bytes,
          },
        })
      );
      expect(screen.queryByText(/Previewing/)).toBeNull();
      expect(screen.getByTestId('source-code-viewer')).toBeInTheDocument();
    }
  );

  it('shows a neutral byte summary when completeness is unknown', () => {
    renderViewer(
      textFile({
        preview: {
          kind: 'text',
          completeness: 'unknown',
          bytesRead: 10,
          totalBytes: null,
        },
      })
    );
    expect(screen.getByText('Previewing 10 B')).toHaveAttribute(
      'aria-live',
      'polite'
    );
    expect(screen.queryByText(/complete file was not loaded/)).toBeNull();
  });

  it('warns when distinct byte counts round to the same formatted size', () => {
    renderViewer(
      textFile({
        preview: {
          kind: 'text',
          completeness: 'truncated',
          bytesRead: 1048576,
          totalBytes: 1048577,
        },
      })
    );
    expect(
      screen.getByText(
        'Previewing 1.00 MiB of 1.00 MiB. The complete file was not loaded.'
      )
    ).toBeInTheDocument();
  });

  it('renders ordinary text through the shared source viewer', () => {
    renderViewer(textFile());

    const source = screen.getByTestId('source-code-viewer');
    expect(source).toHaveAttribute('data-path', 'notes.txt');
    expect(source).toHaveAttribute('data-appearance', 'light');
    expect(source).toHaveTextContent('hello from the file');
  });

  it('shows Preview and Source as a current-state control', async () => {
    const user = userEvent.setup();
    renderViewer(
      textFile({
        name: 'report.md',
        path: '/workspace/report.md',
        relativePath: 'report.md',
        type: 'md',
        content: '# Report',
      })
    );

    const previewButton = screen.getByRole('button', { name: 'Preview' });
    const sourceButton = screen.getByRole('button', { name: 'Source' });
    expect(previewButton).toHaveAttribute('aria-pressed', 'true');
    expect(sourceButton).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('# Report')).toHaveAttribute(
      'data-markdown-profile',
      'document'
    );

    await user.click(sourceButton);

    expect(callbacks.onToggleSourceCode).toHaveBeenCalledTimes(1);
    expect(callbacks.onRevealFile).not.toHaveBeenCalled();
  });

  it('orders view mode, Open in, and file-tree controls from left to right', () => {
    renderViewer(
      textFile({
        name: 'report.md',
        path: '/workspace/report.md',
        relativePath: 'report.md',
        type: 'md',
        content: '# Report',
      }),
      {
        openInActions: [
          {
            id: 'finder',
            label: 'Show in Finder',
            icon: <span aria-hidden>F</span>,
            onSelect: vi.fn(),
          },
        ],
        isFileTreeOpen: true,
        onToggleFileTree: vi.fn(),
        fileTreeControlsId: 'file-tree-controls-test',
      }
    );

    const sourceButton = screen.getByRole('button', { name: 'Source' });
    const openInButton = screen.getByRole('button', { name: 'Open in' });
    const foldButton = screen.getByRole('button', { name: 'Hide file tree' });

    expect(
      sourceButton.compareDocumentPosition(openInButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      openInButton.compareDocumentPosition(foldButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('marks Source as active when a rich file is showing source', () => {
    renderViewer(
      textFile({
        name: 'page.html',
        path: '/workspace/page.html',
        relativePath: 'page.html',
        type: 'html',
        content: '<h1>Page</h1>',
      }),
      { isShowSourceCode: true }
    );

    const previewButton = screen.getByRole('button', { name: 'Preview' });
    const sourceButton = screen.getByRole('button', { name: 'Source' });
    expect(previewButton).toHaveAttribute('aria-pressed', 'false');
    expect(sourceButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('source-code-viewer')).toHaveAttribute(
      'data-path',
      'page.html'
    );
  });

  it('keeps the external-content consent card readable', () => {
    renderViewer(
      textFile({
        name: 'remote-report.html',
        path: '/workspace/remote-report.html',
        relativePath: 'remote-report.html',
        type: 'html',
        content:
          '<script type="module">import "https://cdn.jsdelivr.net/npm/three@0.162.0/build/three.module.js";</script>',
      })
    );

    const heading = screen.getByRole('heading', {
      name: 'This HTML uses external content',
    });
    const consentCard = heading.parentElement?.parentElement?.parentElement;

    expect(consentCard).toHaveClass('w-full', 'max-w-[36rem]');
    expect(consentCard).not.toHaveClass('max-w-xl');
    expect(
      screen.getByRole('button', { name: 'Load external content' })
    ).toBeInTheDocument();
  });

  it('hides source switching and removed toolbar actions for a local blocked file', () => {
    renderViewer(
      textFile({
        name: 'blocked.md',
        path: '/workspace/blocked.md',
        relativePath: 'blocked.md',
        type: 'md',
        content: undefined,
        preview: {
          kind: 'blocked',
          reason: 'too-large',
          size: 100,
          limit: 50,
        },
      })
    );

    expect(
      screen.queryByRole('button', { name: 'Copy file content' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download file' })).toBeNull();
  });

  it('explains unsupported Blender preview and preserves the existing external-open action', async () => {
    renderViewer(
      textFile({
        name: 'scene.blend',
        type: 'blend',
        path: '/workspace/scene.blend',
        relativePath: 'scene.blend',
        content: undefined,
        preview: {
          kind: 'blocked',
          reason: 'unsupported',
          size: 2048,
          limit: null,
        },
      })
    );
    expect(screen.getByText('Preview not loaded')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This file type cannot be safely previewed in this environment.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('source-code-viewer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Open externally' }));
    expect(callbacks.onOpenExternalFile).toHaveBeenCalledTimes(1);
  });

  it('embeds the authorized PDF URL with native viewer controls in both layouts', () => {
    const name = 'Report 中文 with spaces.pdf';
    const url =
      'localfile://preview/?path=' + encodeURIComponent(`/workspace/${name}`);
    const file = textFile({
      name,
      type: 'pdf',
      content: url,
      size: 1024,
      preview: { kind: 'range-pdf', size: 1024 },
    });
    for (const embedded of [true, false]) {
      const { container, unmount } = renderViewer(file, { embedded });
      const frame = container.querySelector('iframe');
      expect(frame).toHaveAttribute('title', name);
      expect(frame).toHaveAttribute('src', pdfPreviewUrl(url, name));
      // A sandbox or toolbar-hiding fragment would disable native PDF actions.
      expect(frame).not.toHaveAttribute('sandbox');
      expect(container.querySelector('canvas, [data-pdf-controls]')).toBeNull();
      expect(screen.queryByText('Loading PDF…')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Open externally' })
      ).toBeNull();
      unmount();
    }
  });

  describe('when the PDF frame fails to load', () => {
    const pdfUrl =
      'http://localhost:5001/files/stream?path=docs%2Freport.pdf&project_id=p1';
    const pdfFile = textFile({
      name: 'report.pdf',
      type: 'pdf',
      path: pdfUrl,
      content: pdfUrl,
      isRemote: true,
      preview: { kind: 'range-pdf', size: 647 },
    });

    function renderWithFrameFailures(
      file: ViewerFile,
      overrides: Partial<ComponentProps<typeof FileViewerPanel>> = {}
    ) {
      const listeners = new Set<(failure: SubframeLoadFailure) => void>();
      const unsubscribe = vi.fn();
      const host = {
        electronAPI: {
          onSubframeLoadFailed: (
            callback: (failure: SubframeLoadFailure) => void
          ) => {
            listeners.add(callback);
            return () => {
              unsubscribe();
              listeners.delete(callback);
            };
          },
        },
        ipcRenderer: null,
      };
      const viewer = (selectedFile: ViewerFile) => (
        <HostProvider host={host}>
          <FileViewerPanel
            selectedFile={selectedFile}
            loading={false}
            isShowSourceCode={false}
            breadcrumbSegments={['Workspace', selectedFile.name]}
            projectFiles={[]}
            {...callbacks}
            {...overrides}
          />
        </HostProvider>
      );
      const result = render(viewer(file));
      const reportFailure = (failure: SubframeLoadFailure) =>
        act(() => listeners.forEach((listener) => listener(failure)));
      return {
        ...result,
        listeners,
        unsubscribe,
        reportFailure,
        showFile: (next: ViewerFile) => result.rerender(viewer(next)),
      };
    }

    it('replaces the blank frame with a message and the external-open action', async () => {
      const { container, reportFailure } = renderWithFrameFailures(pdfFile);
      expect(container.querySelector('iframe')).toHaveAttribute(
        'src',
        pdfPreviewUrl(pdfUrl, pdfFile.name)
      );
      expect(
        screen.queryByRole('button', { name: 'Open externally' })
      ).toBeNull();

      reportFailure({ url: pdfUrl, errorCode: -27 });

      expect(container.querySelector('iframe')).toBeNull();
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Preview not loaded');
      expect(alert).toHaveTextContent(
        'This PDF could not be displayed here. Open it in another app instead.'
      );
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: 'Open externally' }));
      expect(callbacks.onOpenExternalFile).toHaveBeenCalledOnce();
    });

    it('keeps Show in Finder as the primary action beside the fallback', () => {
      const { reportFailure } = renderWithFrameFailures(pdfFile, {
        canRevealFile: true,
      });
      reportFailure({ url: pdfUrl, errorCode: -27 });
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Show in folder' })
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open in' })).toBeEnabled();
    });

    it('ignores failures reported for other frames', () => {
      const { container, reportFailure } = renderWithFrameFailures(pdfFile);
      reportFailure({
        url: 'http://localhost:5001/files/stream?path=docs%2Fother.pdf',
        errorCode: -27,
      });
      expect(container.querySelector('iframe')).toHaveAttribute(
        'src',
        pdfPreviewUrl(pdfUrl, pdfFile.name)
      );
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('loads the frame again when the PDF is selected again', () => {
      const { container, reportFailure, showFile, unsubscribe, unmount } =
        renderWithFrameFailures(pdfFile);
      reportFailure({ url: pdfUrl, errorCode: -27 });
      expect(container.querySelector('iframe')).toBeNull();

      showFile(textFile());
      expect(unsubscribe).toHaveBeenCalledOnce();
      showFile(pdfFile);
      expect(container.querySelector('iframe')).toHaveAttribute(
        'src',
        pdfPreviewUrl(pdfUrl, pdfFile.name)
      );
      expect(screen.queryByRole('alert')).toBeNull();

      unmount();
      expect(unsubscribe).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps oversized PDFs in recovery instead of mounting the browser viewer', () => {
    const { container } = renderViewer(
      textFile({
        name: 'large.pdf',
        type: 'pdf',
        content: undefined,
        preview: {
          kind: 'blocked',
          reason: 'too-large',
          size: 200_000_000,
          limit: 104_857_600,
        },
      })
    );
    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByText('Preview not loaded')).toBeInTheDocument();
  });

  it('renders an authorized MP4 with the existing native video controls', () => {
    const { container } = renderViewer(
      textFile({
        name: 'final.mp4',
        type: 'mp4',
        path: '/workspace/final.mp4',
        relativePath: 'final.mp4',
        content: 'localfile://preview/?path=%2Fworkspace%2Ffinal.mp4',
      })
    );
    const video = container.querySelector('video');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute(
      'src',
      'localfile://preview/?path=%2Fworkspace%2Ffinal.mp4'
    );
    expect(screen.queryByText('Preview not loaded')).toBeNull();
  });

  it('keeps folder destinations available while hiding file-only actions', async () => {
    const user = userEvent.setup();
    const openFolder = vi.fn();
    const { unmount } = renderViewer(
      textFile({ name: 'src', path: 'src', type: '', isFolder: true }),
      {
        openInActions: [
          {
            id: 'finder',
            label: 'Open in Finder',
            icon: <span aria-hidden>F</span>,
            onSelect: openFolder,
          },
        ],
      }
    );

    expect(screen.getByRole('button', { name: 'Open in' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Copy file content' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download file' })).toBeNull();

    const assertNoNativeTopLayer = () => {
      expect(document.querySelector('dialog, [popover]')).toBeNull();
      expect(document.fullscreenElement ?? null).toBeNull();
    };
    assertNoNativeTopLayer();

    // Floating UI's exact :modal query recurses through jsdom/nwsapi. This
    // Radix menu uses ordinary DOM, so isolate only that query for this case.
    // Keep preconditions outside matches: Floating UI catches selector errors.
    const originalMatches = Element.prototype.matches;
    const matchesSpy = vi
      .spyOn(Element.prototype, 'matches')
      .mockImplementation(function (this: Element, selector: string) {
        return selector === ':modal'
          ? false
          : originalMatches.call(this, selector);
      });
    try {
      const openInButton = screen.getByRole('button', { name: 'Open in' });
      expect(openInButton).toBeVisible();
      expect(openInButton.matches('button')).toBe(true);
      expect(openInButton.matches('dialog')).toBe(false);
      expect(() => openInButton.matches('[')).toThrow();
      expect(openFolder).not.toHaveBeenCalled();

      await user.click(openInButton);
      const destination = await screen.findByRole('menuitem', {
        name: 'Open in Finder',
      });
      assertNoNativeTopLayer();
      expect(destination).toBeVisible();
      expect(openFolder).not.toHaveBeenCalled();
      await user.click(destination);
      expect(openFolder).toHaveBeenCalledTimes(1);
    } finally {
      try {
        unmount();
      } finally {
        matchesSpy.mockRestore();
        expect(Element.prototype.matches).toBe(originalMatches);
      }
    }
  });
  it('keeps revealing and external opening separate for an archive', async () => {
    renderViewer(
      textFile({
        type: 'gz',
        name: 'archive.tar.gz',
        preview: {
          kind: 'blocked',
          reason: 'unsupported',
          size: 100,
          limit: null,
        },
      }),
      { canRevealFile: true }
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Show in folder' }));
    expect(callbacks.onRevealFile).toHaveBeenCalledOnce();
    expect(callbacks.onOpenExternalFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId('source-code-viewer')).toBeNull();
  });
  it('gives Brain file links in a previewed HTML page the page grant', async () => {
    const brain = 'http://localhost:5001';
    const scope = 'project_id=42&email=dev%40example.com';
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(new Blob(['png'], { type: 'image/png' }), { status: 200 })
      );
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderViewer(
        textFile({
          name: 'index.html',
          path: `${brain}/files/stream?path=index.html&${scope}&access=G.1`,
          relativePath: 'index.html',
          type: 'html',
          isRemote: true,
          content: [
            `<a href="/files/stream?path=report.pdf&${scope}">Report</a>`,
            `<a href="/files/stream?path=x.pdf&project_id=43&email=dev%40example.com">Other</a>`,
            `<div style="background:url('/files/stream?path=bg.png&${scope}')"></div>`,
          ].join(''),
        })
      );

      const frame = await waitFor(() => {
        const element = document.querySelector('iframe');
        expect(element?.getAttribute('srcdoc')).toContain('Report');
        return element as HTMLIFrameElement;
      });
      const doc = new DOMParser().parseFromString(
        frame.getAttribute('srcdoc') || '',
        'text/html'
      );
      const [report, other] = Array.from(doc.querySelectorAll('a')).map(
        (anchor) => new URL(anchor.getAttribute('href') || '', brain)
      );
      expect(report.searchParams.get('access')).toBe('G.1');
      expect(other.searchParams.get('access')).toBeNull();
      expect(fetchMock).toHaveBeenCalledWith(
        `${brain}/files/stream?path=bg.png&${scope}&access=G.1`,
        { headers: {} }
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('asks to reopen a file whose access has expired', () => {
    renderViewer(textFile(), {
      loadFailed: 'access-expired',
      onRetry: vi.fn(),
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Access to this preview has expired. Reopen the file or try again.'
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
  it('offers retry for a failed load without mounting the file renderer', async () => {
    const onRetry = vi.fn();
    renderViewer(textFile(), { loadFailed: true, onRetry });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Retry' }).closest('header')
    ).not.toBeNull();
    expect(screen.queryByTestId('source-code-viewer')).toBeNull();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
