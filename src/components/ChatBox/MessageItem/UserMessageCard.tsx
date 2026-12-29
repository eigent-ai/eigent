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

import { useHost } from '@/host';
import {
  countFileTokens,
  fileTokenLabel,
  isImageFileName,
  type InlineFileKind,
} from '@/lib/inlineFileTokens';
import { cn } from '@/lib/utils';
import {
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  FileText,
  Image,
  Pencil,
} from 'lucide-react';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '../../ui/button';
import { DsIcon } from '../../ui/ds-icon';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { useInlineFileChips } from '../BottomBox/useInlineFileChips';
import { ChatImageThumbnail } from './ChatImageThumbnail';
import { ImageViewerDialog, type ChatImage } from './ImageViewerDialog';
import {
  UserMessageRichContent,
  type UserMessageInlineFiles,
} from './UserMessageRichContent';

const COPIED_RESET_MS = 2000;

/** Image thumbnails shown above the text before the rest fold into "N+". */
const MAX_VISIBLE_THUMBNAILS = 4;
/** File chips shown above the text before the rest fold into "N+". */
const MAX_VISIBLE_FILE_CHIPS = 2;

/** Four lines at `body-sm` line height — same tokens as `text-ds-text-base` (13px / 20px). */
const USER_MESSAGE_COLLAPSED_MAX = 'calc(4 * var(--lineHeight-14, 20px))';

/** SVG alpha mask: CSS linear-gradient masks are often treated as luminance in WebKit/Chromium (black = hole), which reads as a flat white slab. */
const USER_MESSAGE_FOLD_MASK_DATA_URL = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" preserveAspectRatio="none"><defs><linearGradient id="g" gradientUnits="objectBoundingBox" x1="0" y1="1" x2="0" y2="0"><stop offset="0%" stop-color="white"/><stop offset="50%" stop-color="white" stop-opacity="0.55"/><stop offset="100%" stop-color="white" stop-opacity="0"/></linearGradient></defs><rect width="1" height="1" fill="url(#g)"/></svg>'
)}")`;

const USER_MESSAGE_FOLD_FADE_STYLE = {
  maskImage: USER_MESSAGE_FOLD_MASK_DATA_URL,
  WebkitMaskImage: USER_MESSAGE_FOLD_MASK_DATA_URL,
  maskSize: '100% 100%',
  WebkitMaskSize: '100% 100%',
  maskRepeat: 'no-repeat',
  WebkitMaskRepeat: 'no-repeat',
} as const;

export interface UserMessageAttachment {
  fileName: string;
  /** Trusted local path. Durable display-only attachments intentionally omit it. */
  filePath?: string;
}

/** A sent user message offered back to the composer for an edited copy. */
export interface EditUserMessageSource {
  id: string;
  content: string;
  attaches?: readonly { fileName: string; filePath?: string }[];
}

interface UserMessageCardProps {
  id: string;
  content: string;
  className?: string;
  attaches?: readonly UserMessageAttachment[];
  createdAt?: string | number | null;
  onEditAndResend?: () => void;
  /** Nested in a row that already marks the user query for scroll anchoring. */
  embedded?: boolean;
}

export function UserMessageCard({
  id,
  content,
  className,
  attaches,
  createdAt,
  onEditAndResend,
  embedded = false,
}: UserMessageCardProps) {
  const host = useHost();
  const ipcRenderer = host?.ipcRenderer;
  const [_hoveredFilePath, setHoveredFilePath] = useState<string | null>(null);
  const [isRemainingOpen, setIsRemainingOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [canClamp, setCanClamp] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const contentId = useId();
  const hoverCloseTimerRef = useRef<number | null>(null);
  const { t, i18n } = useTranslation();
  const getAttachmentImage: ElectronAPI['getAttachmentImage'] =
    host?.electronAPI?.getAttachmentImage;
  const [viewerImage, setViewerImage] = useState<ChatImage | null>(null);
  const viewerRequestRef = useRef(0);

  // Thumbnails and folder kinds come from the same main-process preview the
  // composer uses, under the same grants (Space files, paths the user picked).
  const localAttachments = useMemo(
    () =>
      (attaches ?? []).flatMap((file) =>
        file.filePath
          ? [{ fileName: file.fileName, filePath: file.filePath }]
          : []
      ),
    [attaches]
  );
  const chipViews = useInlineFileChips(localAttachments, 'message');
  const attachmentByLabel = useMemo(() => {
    const byLabel = new Map<string, UserMessageAttachment>();
    for (const file of attaches ?? []) {
      const label = fileTokenLabel(file.fileName);
      if (!byLabel.has(label)) byLabel.set(label, file);
    }
    return byLabel;
  }, [attaches]);
  // Labels the prompt names inline as `[label]`; those files are already in
  // the sentence, so only their image thumbnails repeat above it.
  const inlineLabels = useMemo(() => {
    if (!attaches?.length) return new Set<string>();
    const labels = new Set(
      attaches.map((file) => fileTokenLabel(file.fileName))
    );
    return new Set(countFileTokens(content, labels).keys());
  }, [attaches, content]);
  const thumbnailFor = (file: UserMessageAttachment) =>
    file.filePath
      ? chipViews.get(fileTokenLabel(file.fileName))?.thumbnailUrl
      : undefined;
  const date = createdAt
    ? new Date(
        typeof createdAt === 'number' && createdAt < 1e12
          ? createdAt * 1000
          : createdAt
      )
    : null;
  const validDate = date && !Number.isNaN(date.getTime()) ? date : null;
  const timeLabel = validDate
    ? new Intl.DateTimeFormat(i18n.language, {
        hour: 'numeric',
        minute: '2-digit',
      }).format(validDate)
    : null;
  const fullTimeLabel = validDate
    ? new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(validDate)
    : null;

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const updateClamp = () => {
      if (expanded) {
        const prevMax = el.style.maxHeight;
        const prevOv = el.style.overflow;
        el.style.maxHeight = USER_MESSAGE_COLLAPSED_MAX;
        el.style.overflow = 'hidden';
        setCanClamp(el.scrollHeight > el.clientHeight + 1);
        el.style.maxHeight = prevMax;
        el.style.overflow = prevOv;
        return;
      }
      setCanClamp(el.scrollHeight > el.clientHeight + 1);
    };

    updateClamp();
    const ro = new ResizeObserver(updateClamp);
    ro.observe(el);
    return () => ro.disconnect();
  }, [content, expanded, id]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(content);
      toast.success(t('setting.copied-to-clipboard'));
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_RESET_MS);
    } catch {
      toast.error(
        t('setting.copy-failed', {
          defaultValue: 'Failed to copy to clipboard',
        })
      );
    }
  }, [content, t]);

  const revealAttachment = useCallback(
    async (filePath: string) => {
      try {
        const result = await ipcRenderer?.invoke('reveal-in-folder', filePath);
        if (!result?.success) {
          toast.error(result?.error || t('chat.failed-to-open-folder'));
        }
      } catch (error) {
        console.error('Failed to reveal attachment:', error);
        toast.error(t('chat.failed-to-open-folder'));
      }
    },
    [ipcRenderer, t]
  );

  /** Opens the viewer on the thumbnail, then swaps in the full image. */
  const openAttachmentImage = useCallback(
    (file: UserMessageAttachment, thumbnail: string) => {
      const request = ++viewerRequestRef.current;
      setViewerImage({
        src: thumbnail,
        name: file.fileName,
        filePath: file.filePath,
      });
      if (!file.filePath || !getAttachmentImage) return;
      void getAttachmentImage(file.filePath)
        .then((result) => {
          if (viewerRequestRef.current !== request || !result.success) return;
          setViewerImage((current) =>
            current ? { ...current, src: result.dataUrl } : current
          );
        })
        .catch(() => {
          // The thumbnail stays in the viewer.
        });
    },
    [getAttachmentImage]
  );

  const inlineFiles = useMemo<UserMessageInlineFiles | undefined>(() => {
    if (attachmentByLabel.size === 0) return undefined;
    const kinds = new Map<string, InlineFileKind>();
    for (const [label, file] of attachmentByLabel) {
      kinds.set(
        label,
        chipViews.get(label)?.kind ??
          (isImageFileName(file.fileName) ? 'image' : 'file')
      );
    }
    return {
      kinds,
      onOpen: (label) => {
        const file = attachmentByLabel.get(label);
        if (!file?.filePath) return;
        const thumbnail = chipViews.get(label)?.thumbnailUrl;
        if (thumbnail) openAttachmentImage(file, thumbnail);
        else void revealAttachment(file.filePath);
      },
    };
  }, [attachmentByLabel, chipViews, openAttachmentImage, revealAttachment]);

  // Popover handles outside clicks; no manual listener needed
  const openRemainingPopover = () => {
    if (hoverCloseTimerRef.current) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    setIsRemainingOpen(true);
  };

  const scheduleCloseRemainingPopover = () => {
    if (hoverCloseTimerRef.current) {
      window.clearTimeout(hoverCloseTimerRef.current);
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setIsRemainingOpen(false);
      hoverCloseTimerRef.current = null;
    }, 150);
  };

  const getFileIcon = (fileName: string) => {
    const ext = fileName.split('.').pop()?.toLowerCase() || '';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) {
      return <DsIcon icon={Image} />;
    }
    return <DsIcon icon={FileText} />;
  };

  return (
    <div
      key={id}
      className={cn('group/msg relative w-full pl-16', className)}
      data-message-role={embedded ? undefined : 'user'}
      data-user-query-anchor={embedded ? undefined : true}
    >
      <div className="w-full overflow-visible rounded-xl rounded-br-sm bg-ds-neutral-strong-default px-4 py-2">
        {attaches && attaches.length > 0 && (
          <div className="relative mb-2 box-border flex w-full flex-wrap items-end gap-1">
            {(() => {
              // Images show as thumbnails. Other files show as chips unless
              // the prompt already names them inline as a `[label]` chip.
              const thumbnails = attaches.filter((file) => thumbnailFor(file));
              const chips = attaches.filter(
                (file) =>
                  !thumbnailFor(file) &&
                  !inlineLabels.has(fileTokenLabel(file.fileName))
              );
              const visibleThumbnails = thumbnails.slice(
                0,
                MAX_VISIBLE_THUMBNAILS
              );
              const visibleFiles = chips.slice(0, MAX_VISIBLE_FILE_CHIPS);
              const remaining = [
                ...thumbnails.slice(MAX_VISIBLE_THUMBNAILS),
                ...chips.slice(MAX_VISIBLE_FILE_CHIPS),
              ];
              const remainingCount = remaining.length;

              return (
                <>
                  {visibleThumbnails.map((file) => (
                    <ChatImageThumbnail
                      key={`attache-image-${file.filePath || file.fileName}`}
                      src={thumbnailFor(file)!}
                      name={file.fileName}
                      size="attachment"
                      onOpen={() =>
                        openAttachmentImage(file, thumbnailFor(file)!)
                      }
                    />
                  ))}
                  {visibleFiles.map((file) => {
                    const canReveal = Boolean(file.filePath);
                    return (
                      <div
                        key={`attache-${file.filePath || file.fileName}`}
                        data-attachment-capability={
                          canReveal ? 'reveal' : 'display-only'
                        }
                        className={cn(
                          'relative box-border flex h-auto max-w-24 items-center gap-0.5 rounded-lg bg-ds-neutral-default-default',
                          canReveal &&
                            'cursor-pointer transition-colors duration-300 hover:bg-ds-neutral-default-hover'
                        )}
                        onMouseEnter={() => {
                          if (file.filePath) setHoveredFilePath(file.filePath);
                        }}
                        onMouseLeave={() =>
                          setHoveredFilePath((prev) =>
                            prev === file.filePath ? null : prev
                          )
                        }
                        onClick={
                          file.filePath
                            ? (e) => {
                                e.stopPropagation();
                                void revealAttachment(file.filePath!);
                              }
                            : undefined
                        }
                      >
                        {/* File icon */}
                        <div className="flex h-6 w-6 items-center justify-center rounded-md">
                          {getFileIcon(file.fileName)}
                        </div>

                        {/* File Name */}
                        <span
                          className={cn(
                            'relative block min-h-px min-w-px flex-1 overflow-hidden font-text !text-ds-text-meta font-bold text-ellipsis whitespace-nowrap text-ds-ink-default-default'
                          )}
                          title={file.fileName}
                        >
                          {file.fileName}
                        </span>
                      </div>
                    );
                  })}

                  {/* Show remaining count if more than 2 files */}
                  {remainingCount > 0 && (
                    <Popover
                      open={isRemainingOpen}
                      onOpenChange={setIsRemainingOpen}
                    >
                      <PopoverTrigger asChild>
                        <Button
                          size="xs"
                          buttonContent="text"
                          variant="ghost"
                          className="relative flex items-center rounded-lg bg-ds-neutral-strong-default"
                          onMouseEnter={openRemainingPopover}
                          onMouseLeave={scheduleCloseRemainingPopover}
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <span className="font-text !text-ds-text-meta leading-tight font-bold whitespace-nowrap text-ds-ink-default-default">
                            {remainingCount}+
                          </span>
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        sideOffset={4}
                        className="!w-auto max-w-40 rounded-md border border-x border-y border-ds-hairline-subtle-default bg-ds-neutral-default-default p-1 shadow-ds-elevation-popover"
                        onMouseEnter={openRemainingPopover}
                        onMouseLeave={scheduleCloseRemainingPopover}
                      >
                        <div className="scrollbar-hide flex max-h-[176px] flex-col gap-1 overflow-auto">
                          {remaining.map((file) => {
                            const canReveal = Boolean(file.filePath);
                            const thumbnail = thumbnailFor(file);
                            return (
                              <div
                                key={file.filePath || file.fileName}
                                data-attachment-capability={
                                  canReveal ? 'reveal' : 'display-only'
                                }
                                className={cn(
                                  'flex items-center gap-1 rounded-lg bg-ds-neutral-strong-default py-0.5',
                                  canReveal &&
                                    'cursor-pointer transition-colors duration-300 hover:bg-ds-neutral-default-hover'
                                )}
                                onMouseLeave={() =>
                                  setHoveredFilePath((prev) =>
                                    prev === file.filePath ? null : prev
                                  )
                                }
                                onClick={
                                  file.filePath
                                    ? (e) => {
                                        e.stopPropagation();
                                        setIsRemainingOpen(false);
                                        if (thumbnail) {
                                          openAttachmentImage(file, thumbnail);
                                        } else {
                                          void revealAttachment(file.filePath!);
                                        }
                                      }
                                    : undefined
                                }
                              >
                                <div className="flex h-6 w-6 items-center justify-center rounded-md">
                                  {getFileIcon(file.fileName)}
                                </div>
                                <span className="block flex-1 overflow-hidden font-text !text-ds-text-meta font-bold text-ellipsis whitespace-nowrap text-ds-ink-default-default">
                                  {file.fileName}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </PopoverContent>
                    </Popover>
                  )}
                </>
              );
            })()}
          </div>
        )}
        <div className="relative w-full">
          <div
            id={contentId}
            ref={contentRef}
            style={
              !expanded ? { maxHeight: USER_MESSAGE_COLLAPSED_MAX } : undefined
            }
            className={cn('relative', !expanded && 'overflow-hidden')}
          >
            <UserMessageRichContent
              content={content}
              variant="card"
              files={inlineFiles}
            />
            {canClamp && !expanded && (
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-14 bg-ds-neutral-strong-default"
                style={USER_MESSAGE_FOLD_FADE_STYLE}
                aria-hidden
              />
            )}
          </div>
        </div>
      </div>
      <div
        className="mt-ds-4 flex w-full items-center justify-end gap-ds-4"
        data-user-message-actions
      >
        <div
          className="pointer-events-none flex items-center justify-end gap-ds-4 opacity-0 transition-opacity group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
          data-user-message-hover-actions
        >
          {timeLabel && (
            <time
              dateTime={validDate!.toISOString()}
              title={fullTimeLabel ?? undefined}
              className="px-ds-6 text-ds-text-meta text-ds-ink-muted-default"
            >
              {timeLabel}
            </time>
          )}
          <Button
            onClick={handleCopy}
            variant="ghost"
            size="xs"
            buttonContent="icon-only"
            aria-label={t('chat.message-copy')}
            title={t('chat.message-copy')}
          >
            {copied ? (
              <DsIcon
                icon={Check}
                className="text-ds-text-success-default-default"
              />
            ) : (
              <DsIcon icon={Copy} />
            )}
          </Button>
          {canClamp ? (
            <Button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setExpanded((value) => !value);
              }}
              variant="ghost"
              size="xs"
              buttonContent="icon-only"
              aria-label={t(
                expanded
                  ? 'chat.agent-outcome-collapse'
                  : 'chat.agent-outcome-expand'
              )}
              title={t(
                expanded
                  ? 'chat.agent-outcome-collapse'
                  : 'chat.agent-outcome-expand'
              )}
              aria-controls={contentId}
              aria-expanded={expanded}
            >
              <DsIcon icon={expanded ? ChevronsDownUp : ChevronsUpDown} />
            </Button>
          ) : null}
          {onEditAndResend ? (
            <Button
              type="button"
              onClick={onEditAndResend}
              variant="ghost"
              size="xs"
              buttonContent="icon-only"
              aria-label={t('chat.message-edit-and-resend')}
              title={t('chat.message-edit-and-resend')}
            >
              <DsIcon icon={Pencil} />
            </Button>
          ) : null}
        </div>
      </div>
      <ImageViewerDialog
        image={viewerImage}
        onOpenChange={(open) => {
          if (!open) {
            viewerRequestRef.current += 1;
            setViewerImage(null);
          }
        }}
      />
    </div>
  );
}
