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

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import { TooltipSimple } from '@/components/ui/tooltip';
import { useSessionPageTabStore } from '@/hooks/useSessionPageTabStore';
import { useHost } from '@/host';
import { copyImageSource, downloadImageSource } from '@/lib/blobDownload';
import { fileInfoFromPath } from '@/lib/fileInfo';
import { cn } from '@/lib/utils';
import {
  Copy,
  Download,
  FolderOpen,
  Maximize2,
  PanelRight,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

/** An image shown in the chat: an attachment, an answer image or an output. */
export interface ChatImage {
  /** A URL the renderer can load: `localfile:`, `data:`, `blob:` or web. */
  src: string;
  /** File name, shown as the viewer's title and used for downloads. */
  name: string;
  /** Local path, when the image is a file the app may reveal or preview. */
  filePath?: string;
}

/** Zoom stops for the buttons and keys; the wheel zooms smoothly between. */
const ZOOM_STEPS = [
  0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8,
] as const;
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];
const WHEEL_ZOOM_FACTOR = 1.1;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export function nextZoomStep(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    return ZOOM_STEPS.find((step) => step > current + 0.001) ?? MAX_ZOOM;
  }
  return (
    [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? MIN_ZOOM
  );
}

interface Size {
  width: number;
  height: number;
}

/**
 * Scale that fits the image inside the viewport, never above actual size.
 * Until both sizes are known (or while the viewport has no layout), it is 1.
 */
function fitScale(natural: Size | null, viewport: Size | null): number {
  if (!natural?.width || !natural.height) return 1;
  if (!viewport?.width || !viewport.height) return 1;
  return Math.min(
    1,
    viewport.width / natural.width,
    viewport.height / natural.height
  );
}

function ViewerAction({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <TooltipSimple content={label} side="bottom">
      <Button
        type="button"
        variant="secondary"
        size="md"
        buttonContent="icon-only"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
      >
        <DsIcon icon={icon} />
      </Button>
    </TooltipSimple>
  );
}

/**
 * Related actions joined in one pill. The pill takes the secondary button's
 * fill, so its round buttons read as one control and each still shows its
 * own hover and focus.
 */
function ViewerGroup({ children }: { children: ReactNode }) {
  return (
    <div
      role="group"
      data-image-viewer-group
      className="flex shrink-0 items-center rounded-full bg-ds-neutral-muted-default"
    >
      {children}
    </div>
  );
}

/**
 * Full-window viewer for a chat image: zoom with the buttons, Ctrl or Cmd and
 * the wheel, `+`, `-` and `0`, or a double-click between fit and actual size;
 * then copy, download, reveal the file, or open it in the preview panel.
 *
 * The picture sits on a frosted backdrop with no frame or header. Its actions
 * float in a row of secondary buttons and button groups under the window's
 * top bar, which stays clear for the platform's window controls.
 */
export function ImageViewerDialog({
  image,
  onOpenChange,
}: {
  image: ChatImage | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const ipcRenderer = host?.ipcRenderer;
  const platform = host?.electronAPI?.getPlatform?.();
  const isDesktop = Boolean(host?.electronAPI);
  const openFilePreview = useSessionPageTabStore((s) => s.openFilePreview);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  // The dialog mounts its content after it opens, so the viewport is tracked
  // as state: measuring starts when the node exists, not when `image` is set.
  const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    setViewportNode(node);
  }, []);
  /** `null` fits the image to the window; a number is a scale of its pixels. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [viewport, setViewport] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);
  const scrollCenterRef = useRef<{ x: number; y: number } | null>(null);

  const src = image?.src;
  useEffect(() => {
    setZoom(null);
    setFailed(false);
    setNatural(null);
  }, [src]);

  const fit = fitScale(natural, viewport);
  const scale = zoom ?? fit;

  // The viewport's inner size decides the fit scale; it follows the window.
  useEffect(() => {
    const node = viewportNode;
    if (!node) return;
    const measure = () => {
      const style = window.getComputedStyle(node);
      const inline =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) || 0;
      const block =
        parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
      setViewport({
        width: Math.max(0, node.clientWidth - inline),
        height: Math.max(0, node.clientHeight - block),
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewportNode]);

  const changeZoom = useCallback(
    (next: (current: number) => number | null) => {
      const node = viewportRef.current;
      if (node && node.scrollWidth && node.scrollHeight) {
        // Keep the part of the image in the middle of the window in place.
        scrollCenterRef.current = {
          x: (node.scrollLeft + node.clientWidth / 2) / node.scrollWidth,
          y: (node.scrollTop + node.clientHeight / 2) / node.scrollHeight,
        };
      }
      setZoom((current) => {
        const value = next(current ?? fit);
        return value === null ? null : clampZoom(value);
      });
    },
    [fit]
  );

  useLayoutEffect(() => {
    const node = viewportRef.current;
    const center = scrollCenterRef.current;
    if (!node || !center) return;
    scrollCenterRef.current = null;
    node.scrollLeft = center.x * node.scrollWidth - node.clientWidth / 2;
    node.scrollTop = center.y * node.scrollHeight - node.clientHeight / 2;
  }, [scale]);

  // Ctrl/Cmd + wheel (and trackpad pinch, which Chromium reports the same
  // way) zooms; a plain wheel scrolls a zoomed image.
  useEffect(() => {
    const node = viewportNode;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      changeZoom((current) =>
        event.deltaY < 0
          ? current * WHEEL_ZOOM_FACTOR
          : current / WHEEL_ZOOM_FACTOR
      );
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [changeZoom, viewportNode]);

  const zoomIn = () => changeZoom((current) => nextZoomStep(current, 1));
  const zoomOut = () => changeZoom((current) => nextZoomStep(current, -1));
  const fitToWindow = () => changeZoom(() => null);

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLButtonElement && event.key === ' ') return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomIn();
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomOut();
    } else if (event.key === '0') {
      event.preventDefault();
      fitToWindow();
    }
  };

  const handleCopy = async () => {
    if (!image) return;
    try {
      await copyImageSource(image.src);
      toast.success(t('chat.image-copied'));
    } catch (error) {
      console.warn('Copying an image failed', error);
      toast.error(t('chat.image-copy-failed'));
    }
  };

  const handleDownload = async () => {
    if (!image) return;
    try {
      await downloadImageSource(image.src, image.name);
    } catch (error) {
      console.warn('Downloading an image failed', error);
      toast.error(t('chat.image-download-failed'));
    }
  };

  const filePath = image?.filePath;
  const handleReveal = async () => {
    if (!filePath || !ipcRenderer) return;
    try {
      const result = await ipcRenderer.invoke('reveal-in-folder', filePath);
      if (!result?.success) {
        toast.error(result?.error || t('chat.failed-to-open-folder'));
      }
    } catch (error) {
      console.error('Failed to reveal image:', error);
      toast.error(t('chat.failed-to-open-folder'));
    }
  };

  const handleOpenInPreview = () => {
    if (!filePath || !image) return;
    openFilePreview(fileInfoFromPath(filePath, image.name));
    onOpenChange(false);
  };

  const revealLabel =
    platform === 'darwin'
      ? t('folder.show-in-finder', { defaultValue: 'Show in Finder' })
      : platform === 'win32'
        ? t('folder.show-in-explorer', {
            defaultValue: 'Show in File Explorer',
          })
        : t('folder.show-in-folder', { defaultValue: 'Show in folder' });

  const percent = Math.round(scale * 100);
  const canUseFile = Boolean(filePath && ipcRenderer);
  const imageReady = Boolean(natural) && !failed;

  let body: ReactNode;
  if (failed) {
    body = (
      <DsText role="base" className="m-auto text-ds-ink-muted-default">
        {t('chat.image-load-failed')}
      </DsText>
    );
  } else if (image) {
    body = (
      <img
        key={image.src}
        src={image.src}
        alt={image.name}
        draggable={false}
        data-image-viewer-image
        onLoad={(event) => {
          const target = event.currentTarget;
          setNatural({
            width: target.naturalWidth,
            height: target.naturalHeight,
          });
        }}
        onError={() => setFailed(true)}
        onDoubleClick={() =>
          // Fit and actual size (twice actual size for a small image).
          changeZoom((current) => (zoom !== null ? null : current < 1 ? 1 : 2))
        }
        style={
          natural
            ? {
                width: `${natural.width * scale}px`,
                height: `${natural.height * scale}px`,
              }
            : undefined
        }
        className={cn(
          'm-auto block max-w-none shrink-0 rounded-ds-media shadow-ds-elevation-dialog select-none',
          !natural && 'max-h-full max-w-full object-contain',
          zoom === null ? 'cursor-zoom-in' : 'cursor-zoom-out'
        )}
      />
    );
  }

  return (
    <Dialog open={Boolean(image)} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          viewportRef.current?.focus({ preventScroll: true });
        }}
        aria-describedby={undefined}
        // A frosted backdrop over the whole window, like a media lightbox.
        overlayClassName="bg-ds-neutral-subtle-default/80 backdrop-blur-xl"
        // The viewer has no dialog frame: the picture fills the window.
        className="h-screen max-h-none w-screen max-w-none !rounded-none border-0 border-x-0 border-y-0 bg-transparent p-0 !shadow-none"
        data-image-viewer
      >
        <DialogTitle className="sr-only">{image?.name}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('chat.image-zoom-level')}: {percent}%
        </DialogDescription>
        {/* The window's own top bar (and its window controls) stays clear. */}
        {isDesktop ? (
          <div aria-hidden className="h-10 shrink-0" data-image-viewer-chrome />
        ) : null}
        <div
          role="toolbar"
          aria-label={image?.name}
          data-image-viewer-actions
          className="flex shrink-0 items-center justify-end gap-ds-8 px-ds-16 py-ds-8"
        >
          <ViewerGroup>
            <ViewerAction
              label={t('layout.zoom-out', { defaultValue: 'Zoom out' })}
              icon={ZoomOut}
              onClick={zoomOut}
              disabled={!imageReady || scale <= MIN_ZOOM}
            />
            <output
              aria-label={t('chat.image-zoom-level')}
              className="min-w-ds-40 text-center text-ds-text-meta font-medium text-ds-ink-default-default tabular-nums"
            >
              {percent}%
            </output>
            <ViewerAction
              label={t('layout.zoom-in', { defaultValue: 'Zoom in' })}
              icon={ZoomIn}
              onClick={zoomIn}
              disabled={!imageReady || scale >= MAX_ZOOM}
            />
            <ViewerAction
              label={t('chat.image-viewer-fit')}
              icon={Maximize2}
              onClick={fitToWindow}
              disabled={!imageReady || zoom === null}
            />
          </ViewerGroup>
          <ViewerGroup>
            <ViewerAction
              label={t('chat.image-copy')}
              icon={Copy}
              onClick={() => void handleCopy()}
              disabled={!imageReady}
            />
            <ViewerAction
              label={t('folder.download', { defaultValue: 'Download' })}
              icon={Download}
              onClick={() => void handleDownload()}
              disabled={!image || failed}
            />
            {canUseFile ? (
              <>
                <ViewerAction
                  label={revealLabel}
                  icon={FolderOpen}
                  onClick={() => void handleReveal()}
                />
                <ViewerAction
                  label={t('chat.image-open-in-preview')}
                  icon={PanelRight}
                  onClick={handleOpenInPreview}
                />
              </>
            ) : null}
          </ViewerGroup>
          <DialogClose asChild>
            <Button
              type="button"
              variant="secondary"
              size="md"
              buttonContent="icon-only"
              aria-label={t('layout.close')}
            >
              <DsIcon icon={X} />
            </Button>
          </DialogClose>
        </div>
        <div
          ref={attachViewport}
          data-image-viewer-viewport
          // Focus starts on the picture, so arrow keys scroll a zoomed image
          // and no toolbar tooltip pops up on open.
          tabIndex={0}
          aria-label={image?.name}
          // A click on the backdrop around the picture closes the viewer.
          onClick={(event) => {
            if (event.target === event.currentTarget) onOpenChange(false);
          }}
          className="scrollbar-always-visible flex min-h-0 flex-1 overflow-auto px-ds-24 pb-ds-24 outline-none focus-visible:ring-2 focus-visible:ring-ds-ring-focus focus-visible:ring-inset"
        >
          {body}
        </div>
      </DialogContent>
    </Dialog>
  );
}
