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

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  getAttachmentPreview: vi.fn(),
  getAttachmentImage: vi.fn(),
  openFilePreview: vi.fn(),
  download: vi.fn(),
  copy: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/host', () => ({
  useHost: () => ({
    ipcRenderer: { invoke: mocks.invoke },
    electronAPI: {
      getPlatform: () => 'darwin',
      getAttachmentPreview: mocks.getAttachmentPreview,
      getAttachmentImage: mocks.getAttachmentImage,
    },
  }),
}));

vi.mock('@/hooks/useSessionPageTabStore', () => ({
  useSessionPageTabStore: (
    selector: (state: {
      openFilePreview: typeof mocks.openFilePreview;
      openBrowserPreview: () => void;
    }) => unknown
  ) =>
    selector({
      openFilePreview: mocks.openFilePreview,
      openBrowserPreview: vi.fn(),
    }),
}));

vi.mock('@/lib/blobDownload', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/blobDownload')>(
      '@/lib/blobDownload'
    );
  return {
    ...actual,
    downloadImageSource: mocks.download,
    copyImageSource: mocks.copy,
  };
});

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import { ArtifactChangeList } from '@/components/ChatBox/MessageItem/ArtifactChangeList';
import {
  ImageViewerDialog,
  nextZoomStep,
} from '@/components/ChatBox/MessageItem/ImageViewerDialog';
import { MarkDown } from '@/components/ChatBox/MessageItem/MarkDown';
import { UserMessageCard } from '@/components/ChatBox/MessageItem/UserMessageCard';

const OUTPUT_PATH = '/Users/lig/eigent/user_47/space_1/merged_bench.png';
const OUTPUT_URL = `localfile://preview/?path=${encodeURIComponent(OUTPUT_PATH)}`;

function loadImage(image: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(image, 'naturalWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(image, 'naturalHeight', {
    configurable: true,
    value: height,
  });
  fireEvent.load(image);
}

describe('chat images', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invoke.mockResolvedValue({ success: true });
    mocks.download.mockResolvedValue(undefined);
    mocks.copy.mockResolvedValue(undefined);
    mocks.getAttachmentPreview.mockImplementation(async (filePath: string) =>
      filePath.endsWith('.png')
        ? {
            success: true,
            kind: 'file',
            thumbnail: `data:image/png;base64,thumb-of-${filePath}`,
          }
        : { success: true, kind: 'file' }
    );
    mocks.getAttachmentImage.mockImplementation(async (filePath: string) => ({
      success: true,
      dataUrl: `data:image/png;base64,full-of-${filePath}`,
    }));
  });

  describe('image viewer', () => {
    it('steps zoom between fixed stops', () => {
      expect(nextZoomStep(1, 1)).toBe(1.25);
      expect(nextZoomStep(1, -1)).toBe(0.75);
      expect(nextZoomStep(0.42, 1)).toBe(0.5);
      expect(nextZoomStep(8, 1)).toBe(8);
      expect(nextZoomStep(0.1, -1)).toBe(0.1);
    });

    it('zooms, fits, copies, downloads, reveals and opens the file', async () => {
      const onOpenChange = vi.fn();
      render(
        <ImageViewerDialog
          image={{
            src: OUTPUT_URL,
            name: 'merged_bench.png',
            filePath: OUTPUT_PATH,
          }}
          onOpenChange={onOpenChange}
        />
      );

      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('heading', { name: 'merged_bench.png' })
      ).toBeInTheDocument();
      const image = dialog.querySelector<HTMLImageElement>(
        'img[data-image-viewer-image]'
      )!;
      expect(image).toHaveAttribute('src', OUTPUT_URL);
      loadImage(image, 2528, 2733);

      // jsdom has no layout, so "fit" keeps actual size until measured.
      const zoomLevel = within(dialog).getByLabelText('Zoom level');
      expect(zoomLevel).toHaveTextContent('100%');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Zoom in' }));
      expect(zoomLevel).toHaveTextContent('125%');
      expect(image.style.width).toBe(`${2528 * 1.25}px`);
      fireEvent.keyDown(dialog, { key: '-' });
      expect(zoomLevel).toHaveTextContent('100%');
      fireEvent.keyDown(dialog, { key: '-' });
      expect(zoomLevel).toHaveTextContent('75%');
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Fit to window' })
      );
      expect(zoomLevel).toHaveTextContent('100%');
      expect(
        within(dialog).getByRole('button', { name: 'Fit to window' })
      ).toBeDisabled();

      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Copy image' })
      );
      await waitFor(() => expect(mocks.copy).toHaveBeenCalledWith(OUTPUT_URL));
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Image copied');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }));
      await waitFor(() =>
        expect(mocks.download).toHaveBeenCalledWith(
          OUTPUT_URL,
          'merged_bench.png'
        )
      );

      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Show in Finder' })
      );
      expect(mocks.invoke).toHaveBeenCalledWith(
        'reveal-in-folder',
        OUTPUT_PATH
      );

      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Open in preview' })
      );
      expect(mocks.openFilePreview).toHaveBeenCalledWith(
        expect.objectContaining({ path: OUTPUT_PATH, name: 'merged_bench.png' })
      );
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('floats its actions under the window top bar and closes from the backdrop', async () => {
      const onOpenChange = vi.fn();
      render(
        <ImageViewerDialog
          image={{ src: OUTPUT_URL, name: 'merged_bench.png' }}
          onOpenChange={onOpenChange}
        />
      );
      const dialog = await screen.findByRole('dialog');

      // No header bar: the name is for screen readers, the actions float in
      // a toolbar placed after the space kept for the window's top bar.
      expect(
        within(dialog).getByRole('heading', { name: 'merged_bench.png' })
      ).toHaveClass('sr-only');
      const chrome = dialog.querySelector('[data-image-viewer-chrome]');
      const toolbar = within(dialog).getByRole('toolbar');
      expect(chrome).not.toBeNull();
      expect(chrome?.nextElementSibling).toBe(toolbar);
      // Zoom and file actions are joined in groups; Close stands alone.
      const [zoomGroup, fileGroup] = within(toolbar).getAllByRole('group');
      expect(
        within(zoomGroup).getByRole('button', { name: 'Zoom in' })
      ).toBeInTheDocument();
      expect(
        within(zoomGroup).getByLabelText('Zoom level')
      ).toBeInTheDocument();
      expect(
        within(fileGroup).getByRole('button', { name: 'Download' })
      ).toBeInTheDocument();
      const close = within(toolbar).getByRole('button', { name: 'Close' });
      expect(close.parentElement).toBe(toolbar);

      // A click on the picture keeps it open; a click beside it closes.
      const image = dialog.querySelector('img[data-image-viewer-image]')!;
      fireEvent.click(image);
      expect(onOpenChange).not.toHaveBeenCalled();
      fireEvent.click(dialog.querySelector('[data-image-viewer-viewport]')!);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('says so when an image cannot load and offers no file actions without a path', async () => {
      render(
        <ImageViewerDialog
          image={{
            src: 'https://example.com/missing.png',
            name: 'missing.png',
          }}
          onOpenChange={vi.fn()}
        />
      );
      const dialog = await screen.findByRole('dialog');
      fireEvent.error(dialog.querySelector('img[data-image-viewer-image]')!);

      expect(
        await within(dialog).findByText('This image could not be loaded.')
      ).toBeInTheDocument();
      expect(
        within(dialog).getByRole('button', { name: 'Download' })
      ).toBeDisabled();
      expect(
        within(dialog).queryByRole('button', { name: 'Show in Finder' })
      ).toBeNull();
    });
  });

  describe('answer markdown', () => {
    it('links a file path in inline code and shows the image under the answer', async () => {
      const { container } = render(
        <MarkDown
          content={`Merged both images.\n\n- **Output file:** \`${OUTPUT_PATH}\`\n- Script: \`python merge.py\``}
          enableTypewriter={false}
          showImagePreviews
        />
      );

      const link = await waitFor(() => {
        const anchor = container.querySelector<HTMLAnchorElement>(
          'a.markdown-file-link'
        );
        expect(anchor).not.toBeNull();
        return anchor!;
      });
      expect(link).toHaveAttribute('data-file-path', OUTPUT_PATH);
      expect(link.querySelector('code')).toHaveTextContent(OUTPUT_PATH);
      // A command is still plain code.
      expect(
        [...container.querySelectorAll('code')].find(
          (code) => code.textContent === 'python merge.py'
        )?.parentElement?.tagName
      ).toBe('LI');

      fireEvent.click(link);
      expect(mocks.openFilePreview).toHaveBeenCalledWith(
        expect.objectContaining({ path: OUTPUT_PATH })
      );

      const thumbnail = await screen.findByRole('button', {
        name: 'Open merged_bench.png',
      });
      expect(thumbnail.querySelector('img')).toHaveAttribute('src', OUTPUT_URL);
      fireEvent.click(thumbnail);
      const dialog = await screen.findByRole('dialog');
      expect(
        dialog.querySelector('img[data-image-viewer-image]')
      ).toHaveAttribute('src', OUTPUT_URL);
    });

    it('drops a thumbnail whose file cannot load', async () => {
      render(
        <MarkDown
          content={`Saved [the chart](${OUTPUT_PATH}).`}
          enableTypewriter={false}
          showImagePreviews
        />
      );
      const thumbnail = await screen.findByRole('button', {
        name: 'Open merged_bench.png',
      });
      fireEvent.error(thumbnail.querySelector('img')!);
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Open merged_bench.png' })
        ).toBeNull()
      );
    });

    it('streams an absolute-path Markdown image instead of repeating it below', async () => {
      const { container } = render(
        <MarkDown
          content={`![merged](${OUTPUT_PATH})\n\nAlso at [this path](${OUTPUT_PATH}).`}
          enableTypewriter={false}
          showImagePreviews
        />
      );

      const image = await waitFor(() => {
        const element = container.querySelector<HTMLImageElement>(
          'img[data-local-image-path]'
        );
        expect(element).toHaveAttribute('src', OUTPUT_URL);
        return element!;
      });
      expect(
        container.querySelector('[data-markdown-image-previews]')
      ).toBeNull();

      fireEvent.click(image);
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('heading', { name: 'merged_bench.png' })
      ).toBeInTheDocument();
    });

    it('resolves a relative link to a file in the Space folder', async () => {
      // The answer from the "make this image darker" report: the Agent ran in
      // the Space folder and linked its output relative to it.
      const space = '/Users/douglas/Desktop/Eigent Project/env-test';
      const name = 'Screenshot 2026-12-23 at 18.00.14 - darker.png';
      const path = `${space}/${name}`;
      const url = `localfile://preview/?path=${encodeURIComponent(path)}`;
      const { container } = render(
        <MarkDown
          content={`I darkened the screenshot and saved it as [${name}](./${encodeURI(name)}). The original is unchanged.`}
          enableTypewriter={false}
          fileBasePath={space}
          showImagePreviews
        />
      );

      const link = await waitFor(() => {
        const anchor =
          container.querySelector<HTMLAnchorElement>('a[data-file-path]');
        expect(anchor).toHaveAttribute('data-file-path', path);
        return anchor!;
      });
      fireEvent.click(link);
      expect(mocks.openFilePreview).toHaveBeenCalledWith(
        expect.objectContaining({ path })
      );

      const thumbnail = await screen.findByRole('button', {
        name: `Open ${name}`,
      });
      expect(thumbnail.querySelector('img')).toHaveAttribute('src', url);
    });

    it('streams a relative Markdown image from the Space folder', async () => {
      const space = '/Users/me/space_1';
      const path = `${space}/charts/out.png`;
      const { container } = render(
        <MarkDown
          content={`![chart](charts/out.png)`}
          enableTypewriter={false}
          fileBasePath={space}
          showImagePreviews
        />
      );
      await waitFor(() =>
        expect(
          container.querySelector('img[data-local-image-path]')
        ).toHaveAttribute(
          'src',
          `localfile://preview/?path=${encodeURIComponent(path)}`
        )
      );
    });

    it('never resolves a relative link above the Space folder', async () => {
      const { container } = render(
        <MarkDown
          content={`[secret](../secret.png) and [out](out.png)`}
          enableTypewriter={false}
          fileBasePath="/Users/me/space_1"
          showImagePreviews
        />
      );
      await waitFor(() =>
        expect(container.querySelectorAll('a[data-file-path]')).toHaveLength(2)
      );
      const paths = [...container.querySelectorAll('a[data-file-path]')].map(
        (anchor) => anchor.getAttribute('data-file-path')
      );
      expect(paths).toEqual(['../secret.png', '/Users/me/space_1/out.png']);
      const thumbnails = await screen.findAllByRole('button', {
        name: /^Open /,
      });
      expect(thumbnails.map((button) => button.title)).toEqual(['out.png']);
    });

    it('leaves a relative link alone without a Space folder', async () => {
      const { container } = render(
        <MarkDown
          content={`[out](./out.png)`}
          enableTypewriter={false}
          showImagePreviews
        />
      );
      await waitFor(() =>
        expect(container.querySelector('a[data-file-path]')).toHaveAttribute(
          'data-file-path',
          './out.png'
        )
      );
      expect(
        container.querySelector('[data-markdown-image-previews]')
      ).toBeNull();
    });

    it('keeps a non-ASCII folder name when following a link', async () => {
      const path = '/Users/lig/项目/图表.png';
      const { container } = render(
        <MarkDown
          content={`[chart](${path})`}
          enableTypewriter={false}
          showImagePreviews
        />
      );
      await waitFor(() =>
        expect(container.querySelector('a[data-file-path]')).toHaveAttribute(
          'data-file-path',
          path
        )
      );
    });
  });

  describe('sent message', () => {
    it('shows image attachments as thumbnails and their tokens as chips', async () => {
      const first = '/tmp/eigent-pasted/20261210-a.png';
      const second = '/tmp/eigent-pasted/20261210-b.png';
      render(
        <UserMessageCard
          id="merge"
          content="[20261210-a.png] [20261210-b.png] merge these two images"
          attaches={[
            { fileName: '20261210-a.png', filePath: first },
            { fileName: '20261210-b.png', filePath: second },
            { fileName: 'notes.txt', filePath: '/tmp/notes.txt' },
          ]}
        />
      );

      const thumbnail = await screen.findByRole('button', {
        name: 'Open 20261210-a.png',
      });
      expect(thumbnail.querySelector('img')).toHaveAttribute(
        'src',
        `data:image/png;base64,thumb-of-${first}`
      );
      expect(
        screen.getByRole('button', { name: 'Open 20261210-b.png' })
      ).toBeInTheDocument();
      // The sent card asks for thumbnails large enough for its frame.
      expect(mocks.getAttachmentPreview).toHaveBeenCalledWith(first, {
        size: 'message',
      });
      // The prompt reads as text with chips, not raw `[name]` tokens.
      expect(screen.queryByText(/\[20261210-a\.png\]/)).toBeNull();
      expect(
        document.querySelectorAll('[data-user-message-file="image"]')
      ).toHaveLength(2);
      // A file the prompt does not name inline keeps its chip above.
      expect(screen.getByTitle('notes.txt')).toBeInTheDocument();

      fireEvent.click(thumbnail);
      const dialog = await screen.findByRole('dialog');
      await waitFor(() =>
        expect(
          dialog.querySelector('img[data-image-viewer-image]')
        ).toHaveAttribute('src', `data:image/png;base64,full-of-${first}`)
      );
      expect(mocks.getAttachmentImage).toHaveBeenCalledWith(first);
    });

    it('opens an image from its inline chip and keeps the thumbnail when the full image is refused', async () => {
      mocks.getAttachmentImage.mockResolvedValue({ success: false });
      const file = '/tmp/eigent-pasted/shot.png';
      render(
        <UserMessageCard
          id="inline"
          content="What is in [shot.png]?"
          attaches={[{ fileName: 'shot.png', filePath: file }]}
        />
      );
      await screen.findByRole('button', { name: 'Open shot.png' });

      const chip = document.querySelector<HTMLButtonElement>(
        'button[data-user-message-file="image"]'
      )!;
      await act(async () => {
        fireEvent.click(chip);
      });
      const dialog = await screen.findByRole('dialog');
      expect(
        dialog.querySelector('img[data-image-viewer-image]')
      ).toHaveAttribute('src', `data:image/png;base64,thumb-of-${file}`);
    });
  });

  describe('files card', () => {
    it('shows a thumbnail on image rows only', () => {
      render(
        <ArtifactChangeList
          files={[
            { name: 'merged_bench.png', path: OUTPUT_PATH, type: 'png' },
            { name: 'merge.py', path: '/Users/lig/merge.py', type: 'py' },
          ]}
          onOpen={vi.fn()}
          imageSrcForFile={(file) =>
            file.path.endsWith('.png') ? OUTPUT_URL : null
          }
        />
      );

      const thumbnails = document.querySelectorAll('[data-artifact-thumbnail]');
      expect(thumbnails).toHaveLength(1);
      expect(thumbnails[0]).toHaveAttribute('src', OUTPUT_URL);
      fireEvent.error(thumbnails[0]);
      expect(document.querySelector('[data-artifact-thumbnail]')).toBeNull();
    });
  });
});
