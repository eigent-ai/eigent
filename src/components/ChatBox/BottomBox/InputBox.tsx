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
import { DsIcon } from '@/components/ui/ds-icon';
import { ShortcutTooltipContent } from '@/components/ui/shortcut-tooltip';
import { TooltipSimple } from '@/components/ui/tooltip';
import { useDesktopShortcutPlatform } from '@/hooks/useDesktopShortcutPlatform';
import { processDroppedFiles, processPastedFiles } from '@/lib/fileUtils';
import { cn } from '@/lib/utils';
import { getEnterKeyLabel } from '@/shared/keyboardShortcuts';
import type { TriggerInput } from '@/types';
import { ArrowRight, Play, Plus, Square, UploadCloud } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { BoxHeaderDisplay } from './BoxHeader';
import {
  getRichInputOffsetFromPoint,
  getRichInputSelection,
  RichChatInput,
} from './RichChatInput';
import type { BottomBoxHeaderContent } from './types';
import { useInlineFileChips } from './useInlineFileChips';
import { useInlineFileTokens } from './useInlineFileTokens';

const PRIMARY_ACTION_ICON_MOTION_CLASS =
  'absolute inset-0 size-ds-icon-md text-current transition-[transform,opacity] motion-reduce:transition-none';
const PRIMARY_ACTION_ICON_MOTION_STYLE: React.CSSProperties = {
  transitionDuration: '160ms',
  transitionTimingFunction: 'cubic-bezier(0.77, 0, 0.175, 1)',
};

/**
 * File attachment object
 */
export interface FileAttachment {
  fileName: string;
  filePath: string;
  fileId?: string;
  source?: 'local' | 'upload';
}

/**
 * Inputbox Props
 */
export interface InputboxProps {
  /** Current text value */
  value?: string;
  /** Callback when text changes */
  onChange?: (value: string) => void;
  /** Callback when the send action is clicked. Text or attachments make it available. */
  onSend?: () => void;
  queuesFollowUp?: boolean;
  /** Task state shown by the primary action when the composer has no draft. */
  taskControlState?: 'idle' | 'running' | 'paused';
  onPauseTask?: () => void;
  onResumeTask?: () => void;
  taskControlLoading?: boolean;
  /**
   * Attached files. Each shows inline in the text as a chip (a thumbnail for
   * an image, an icon and name for a file or folder) at the `[name]` token
   * the composer keeps in `value`; removing the chip detaches the file.
   */
  files?: FileAttachment[];
  /** Input-required question, details, and non-file context (layer 1). */
  header?: BottomBoxHeaderContent;
  /** Callback when files are modified */
  onFilesChange?: (files: FileAttachment[]) => void;
  /** Callback when add file button is clicked */
  onAddFile?: () => void;
  /** Static placeholder when empty (no rotation). RichChatInput defaults to rotating product hints when omitted. */
  placeholder?: string;
  /** Rotating placeholders when empty; takes precedence over `placeholder` when non-empty. */
  placeholders?: readonly string[];
  /** Disable all interactions */
  disabled?: boolean;
  /** Additional CSS classes */
  className?: string;
  /** Ref for the rich text input surface (contenteditable) */
  textareaRef?: React.RefObject<HTMLDivElement | null>;
  /** Allow drag and drop */
  allowDragDrop?: boolean;
  /** Restricted execution surfaces disable every file ingestion path. */
  attachmentsEnabled?: boolean;
  onUnsupportedAttachment?: () => void;
  /** Privacy mode enabled */
  privacy?: boolean;
  /** Use cloud model in dev */
  useCloudModelInDev?: boolean;
  /**
   * The floating "add context" panel (files, skills, connectors) that the "+"
   * button opens. Omit it and "+" opens the file picker directly.
   */
  contextPanel?: ComposerContextPanelControl;
  /** Extra controls after the "+" button, for example Workforce's agents. */
  leadingActions?: React.ReactNode;
  /** Callback when trigger is being created (for placeholder) */
  onTriggerCreating?: (triggerData: TriggerInput) => void;
  /** Callback when trigger is created successfully */
  onTriggerCreated?: (triggerData: TriggerInput) => void;
}

/** How the composer drives the floating "add context" panel above it. */
export interface ComposerContextPanelControl {
  open: boolean;
  onToggle: () => void;
  /**
   * Panel keys typed in the text field, which doubles as the panel's search
   * box (arrows, Enter, Escape). Returns true when the panel consumed the key.
   */
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => boolean;
  /** DOM id of the panel's list. */
  listId: string;
  /** DOM id of the highlighted row, if any. */
  activeRowId?: string;
}

/**
 * Inputbox Component
 *
 * A multi-state input component with three stacked layers:
 * - **Layer 1**: Input-required question / details (when provided)
 * - **Layer 2**: Auto-expanding rich text input, with attached files, skills
 *   and connectors inline in the text as chips
 * - **Layer 3**: Action buttons ("+" menu for files, skills and connectors; send)
 * - Send button changes color based on content (gray when empty, green when has content)
 * - Arrow icon rotates when there's content
 * - Supports Enter to send, Shift+Enter for new line
 * - Drag and drop file support
 *
 * @example
 * ```tsx
 * const [message, setMessage] = useState("");
 * const [files, setFiles] = useState<FileAttachment[]>([]);
 *
 * <Inputbox
 *   value={message}
 *   onChange={setMessage}
 *   onSend={() => {
 *     console.log("Sending:", message);
 *     setMessage("");
 *   }}
 *   files={files}
 *   onFilesChange={setFiles}
 *   onAddFile={() => {
 *     // Open file picker
 *   }}
 *   placeholder="Ask a follow-up"
 *   allowDragDrop={true}
 * />
 * ```
 */

export const Inputbox = ({
  value = '',
  onChange,
  onSend,
  queuesFollowUp = false,
  taskControlState = 'idle',
  onPauseTask,
  onResumeTask,
  taskControlLoading = false,
  files = [],
  header,
  onFilesChange,
  onAddFile,
  placeholder,
  placeholders,
  disabled = false,
  className,
  textareaRef: externalTextareaRef,
  allowDragDrop = false,
  attachmentsEnabled = true,
  onUnsupportedAttachment,
  privacy = true,
  useCloudModelInDev = false,
  contextPanel,
  leadingActions,
  onTriggerCreating: _onTriggerCreating,
  onTriggerCreated: _onTriggerCreated,
}: InputboxProps) => {
  const { t } = useTranslation();
  const enterLabel = getEnterKeyLabel(useDesktopShortcutPlatform());
  const internalTextareaRef = useRef<HTMLDivElement>(null);
  const textareaRef = externalTextareaRef || internalTextareaRef;
  const [isFocused, setIsFocused] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const dragCounter = useRef(0);
  const [isComposing, setIsComposing] = useState(false);

  // Attached files live inline in the text as `[name]` chips.
  const inlineFiles = useInlineFileTokens({
    value,
    files,
    onChange,
    onFilesChange,
    editorRef: textareaRef,
  });
  const fileChips = useInlineFileChips(files);

  // Auto-resize textarea on value changes (hug content up to max height)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value, textareaRef]);

  // Determine if we're in the "Input" state (has content or files)
  const hasContent = value.trim().length > 0 || files.length > 0;

  const handleSend = () => {
    if (hasContent && !disabled) {
      onSend?.();
    } else if (!hasContent) {
      toast.error(t('chat.message-cannot-be-empty'), {
        closeButton: true,
      });
    }
  };

  const uploadDisabled =
    !attachmentsEnabled ||
    !privacy ||
    useCloudModelInDev ||
    typeof onAddFile !== 'function';
  const addContextLabel = contextPanel
    ? t('chat.input-add-context')
    : t('chat.input-attach-add-files-or-photos');

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isComposing && contextPanel?.onKeyDown(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !disabled && !isComposing) {
      e.preventDefault();
      handleSend();
    }
  };

  const primaryAction = hasContent
    ? 'send'
    : taskControlState === 'running'
      ? 'pause'
      : taskControlState === 'paused'
        ? 'resume'
        : 'idle';
  const showArrow = primaryAction === 'idle' || primaryAction === 'send';
  const primaryActionLabel =
    primaryAction === 'pause'
      ? t('chat.pause')
      : primaryAction === 'resume'
        ? t('layout.continue', { defaultValue: 'Continue' })
        : t(queuesFollowUp ? 'chat.queue-add' : 'chat.send-message');
  const primaryActionDisabled =
    primaryAction === 'idle' ||
    taskControlLoading ||
    (primaryAction === 'send' && disabled) ||
    (primaryAction === 'pause' && !onPauseTask) ||
    (primaryAction === 'resume' && !onResumeTask);

  const handlePrimaryAction = () => {
    if (primaryActionDisabled) return;
    if (primaryAction === 'send') handleSend();
    if (primaryAction === 'pause') onPauseTask?.();
    if (primaryAction === 'resume') onResumeTask?.();
  };

  // Drag & drop handlers
  const isFileDrag = (e: React.DragEvent) => {
    try {
      return Array.from(e.dataTransfer?.types || []).includes('Files');
    } catch {
      return false;
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!attachmentsEnabled || !allowDragDrop || !privacy || useCloudModelInDev)
      return;
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setIsDragging(true);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!attachmentsEnabled || !allowDragDrop || !privacy || useCloudModelInDev)
      return;
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current += 1;
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounter.current = 0;
    if (!attachmentsEnabled) {
      onUnsupportedAttachment?.();
      return;
    }
    if (!attachmentsEnabled || !allowDragDrop || !privacy || useCloudModelInDev)
      return;

    try {
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (dropped.length === 0) return;
      // Dropped files land where they were released in the text.
      inlineFiles.insertNextFilesAt(
        getRichInputOffsetFromPoint(textareaRef.current, e.clientX, e.clientY)
      );

      console.log('[Drag-Drop] Processing dropped files:', dropped.length);

      const result = await processDroppedFiles(dropped, files);

      if (result.success) {
        console.log('[Drag-Drop] Setting files:', result.files);
        onFilesChange?.(result.files);
        toast.success(
          t('chat.files-added', {
            count: result.added,
            defaultValue_one: 'Added {{count}} file',
            defaultValue_other: 'Added {{count}} files',
          })
        );
      } else {
        toast.error(result.error);
      }
    } catch (error) {
      console.error('[Drag-Drop] Error:', error);
      toast.error(
        t('chat.dropped-files-failed', {
          defaultValue: 'Failed to process dropped files',
        })
      );
    }
  };

  const handlePasteFiles = async (pasted: File[]) => {
    if (!attachmentsEnabled) {
      onUnsupportedAttachment?.();
      return;
    }
    // Mirror the drag-and-drop gating: attachments are unavailable in
    // privacy-off / cloud-model-in-dev states.
    if (!attachmentsEnabled || !privacy || useCloudModelInDev) return;
    // Pasted files land at the caret.
    inlineFiles.insertNextFilesAt(
      getRichInputSelection(textareaRef.current).end
    );
    try {
      const result = await processPastedFiles(pasted, files);
      if (result.success) {
        onFilesChange?.(result.files);
        toast.success(
          t('chat.files-added', {
            count: result.added,
            defaultValue_one: 'Added {{count}} file',
            defaultValue_other: 'Added {{count}} files',
          })
        );
      } else {
        toast.error(result.error);
      }
    } catch (error) {
      console.error('[Paste] Error:', error);
      toast.error(
        t('chat.pasted-files-failed', {
          defaultValue: 'Failed to process pasted files',
        })
      );
    }
  };

  return (
    <div
      data-bottom-box-input-surface
      className={cn(
        // The edge is a 1px inset ring rather than a border: it composites
        // with the soft shadow and follows the theme's hairline color.
        'relative flex w-full flex-col items-start rounded-ds-24 bg-ds-neutral-subtle-default px-ds-panel-inset py-ds-12 shadow-ds-elevation-card-subtle ring-1 ring-ds-hairline-subtle-default transition-[box-shadow,background-color] ring-inset',
        !disabled &&
          (isFocused || hasContent) &&
          'ring-ds-border-information-default-default',
        isDragging &&
          'bg-ds-bg-information-subtle-default ring-ds-hairline-strong-default',
        className
      )}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-ds-24 border-2 border-x-2 border-y-2 border-dashed border-ds-hairline-strong-default bg-ds-bg-information-subtle-default text-ds-ink-default-default backdrop-blur-sm">
          <DsIcon icon={UploadCloud} recipe="illustration" />
          <span className="block text-ds-text-base font-semibold">
            {t('chat.drop-files-to-attach')}
          </span>
        </div>
      )}
      {/* Layer 1: Input-required question / details */}
      {header && <BoxHeaderDisplay {...header} className="px-0 pt-0 pb-2" />}
      {/* Layer 2: Text input area, with files, skills and connectors inline */}
      <div
        data-text-input
        className="relative flex w-full flex-1 items-start justify-center gap-2.5 pb-3"
      >
        <RichChatInput
          ref={textareaRef as React.RefObject<HTMLDivElement>}
          value={value}
          onChange={(next) => inlineFiles.handleTextChange(next)}
          onKeyDown={handleKeyDown}
          ariaControls={contextPanel?.open ? contextPanel.listId : undefined}
          ariaActiveDescendant={
            contextPanel?.open ? contextPanel.activeRowId : undefined
          }
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            inlineFiles.rememberCaret();
            setIsFocused(false);
          }}
          onPasteFiles={handlePasteFiles}
          fileChips={fileChips}
          onRemoveFileChip={inlineFiles.removeFileChip}
          disabled={disabled}
          placeholder={placeholder}
          placeholders={placeholders}
          className={cn(
            'border-none shadow-none focus-visible:ring-0',
            'max-h-[200px] min-h-[40px]'
          )}
          textClassName="text-ds-ink-default-default"
          style={{
            fontFamily: 'Inter',
            fontSize: '13px',
            lineHeight: '20px',
          }}
          maxHeightPx={200}
        />
      </div>

      {/* Layer 3: Action buttons */}
      <div
        data-input-actions
        className="flex w-full flex-wrap items-center justify-between gap-y-2"
      >
        {/* Left: one "+" for files, skills and connectors */}
        <div className="flex min-w-0 items-center gap-1">
          <TooltipSimple content={addContextLabel} side="top">
            <Button
              type="button"
              data-context-panel-trigger
              variant="ghost"
              size="sm"
              buttonContent="icon-only"
              textWeight="bold"
              buttonRadius="lg"
              disabled={disabled || (!contextPanel && uploadDisabled)}
              aria-label={addContextLabel}
              aria-haspopup={contextPanel ? 'listbox' : undefined}
              aria-expanded={contextPanel ? contextPanel.open : undefined}
              aria-controls={
                contextPanel?.open ? contextPanel.listId : undefined
              }
              className={cn(
                contextPanel?.open &&
                  'bg-ds-neutral-strong-default hover:bg-ds-neutral-strong-default'
              )}
              onClick={() =>
                contextPanel ? contextPanel.onToggle() : onAddFile?.()
              }
            >
              <DsIcon icon={Plus} />
            </Button>
          </TooltipSimple>
          {leadingActions}
        </div>

        {/* Right: send or control the current task when the draft is empty. */}
        <div className="flex shrink-0 items-center gap-2">
          <TooltipSimple
            content={
              <ShortcutTooltipContent
                label={primaryActionLabel}
                shortcutLabel={
                  primaryAction === 'send' ? enterLabel : undefined
                }
              />
            }
            compact
            side="top"
            variant="instant"
          >
            <Button
              type="button"
              size="sm"
              buttonContent="icon-only"
              textWeight="bold"
              buttonRadius="full"
              variant="primary"
              tone={
                primaryAction === 'send' || primaryAction === 'resume'
                  ? 'success'
                  : 'default'
              }
              aria-label={primaryActionLabel}
              aria-busy={taskControlLoading || undefined}
              data-composer-primary-action={primaryAction}
              onClick={handlePrimaryAction}
              disabled={primaryActionDisabled}
            >
              <span
                className="relative grid size-ds-icon-md place-items-center leading-none"
                aria-hidden
              >
                <DsIcon
                  icon={ArrowRight}
                  data-composer-primary-icon="arrow"
                  style={PRIMARY_ACTION_ICON_MOTION_STYLE}
                  className={cn(
                    PRIMARY_ACTION_ICON_MOTION_CLASS,
                    showArrow
                      ? primaryAction === 'send'
                        ? '-rotate-90 opacity-100'
                        : 'rotate-0 opacity-100'
                      : 'rotate-0 opacity-0'
                  )}
                />
                <DsIcon
                  icon={Square}
                  data-composer-primary-icon="pause"
                  style={PRIMARY_ACTION_ICON_MOTION_STYLE}
                  className={cn(
                    PRIMARY_ACTION_ICON_MOTION_CLASS,
                    primaryAction === 'pause'
                      ? 'rotate-0 opacity-100'
                      : 'rotate-90 opacity-0'
                  )}
                />
                <DsIcon
                  icon={Play}
                  data-composer-primary-icon="play"
                  style={PRIMARY_ACTION_ICON_MOTION_STYLE}
                  className={cn(
                    PRIMARY_ACTION_ICON_MOTION_CLASS,
                    primaryAction === 'resume'
                      ? 'rotate-0 opacity-100'
                      : '-rotate-90 opacity-0'
                  )}
                />
              </span>
            </Button>
          </TooltipSimple>
        </div>
      </div>
    </div>
  );
};
