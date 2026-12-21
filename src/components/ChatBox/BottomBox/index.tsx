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
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { openSettings } from '@/store/settingsStore';
import { type SessionModeType } from '@/types/constants';
import { motion, useReducedMotion } from 'framer-motion';
import { TriangleAlert } from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { BoxFooter } from './BoxFooter';
import { BoxHeaderConfirm, BoxHeaderDisplay, BoxHeaderSave } from './BoxHeader';
import {
  ContextPanel,
  type ContextAction,
  type ContextItem,
  type ContextPanelHandle,
} from './ContextPanel';
import { ControlInputRouter } from './ControlInput';
import type { FileAttachment, InputboxProps } from './InputBox';
import { QueuedBox, type QueueContext, type QueuedMessage } from './QueuedBox';
import type { BottomBoxVariant, LegacyBottomBoxVariant } from './types';
import {
  UsageLimitBanner,
  type UsageLimitBannerProps,
} from './UsageLimitBanner';

export type BottomBoxState =
  'input' | 'confirm' | 'save' | 'running' | 'finished';

/** Appends a `#skill` / `@connector` token, space-separated. */
function appendToken(text: string, token: string): string {
  const trimmed = text.replace(/\s+$/, '');
  return (trimmed.length ? `${trimmed} ` : '') + `${token} `;
}

/** Removes a token (and one adjacent space) from the text. */
function stripToken(text: string, token: string): string {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text
    .replace(new RegExp(`\\s?${escaped}`), '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s+/, '');
}

const VARIANT_EASE: [number, number, number, number] = [0.32, 0.72, 0, 1];
const VARIANT_ENTER_TRANSITION = {
  duration: 0.18,
  ease: VARIANT_EASE,
} as const;
const REDUCED_ENTER_TRANSITION = {
  duration: 0.12,
  ease: VARIANT_EASE,
} as const;
const LAYOUT_TRANSITION = { duration: 0.22, ease: VARIANT_EASE } as const;
const INSTANT_TRANSITION = { duration: 0 } as const;

/** Accordion-style disclosure: measure natural content so additions retarget
 * from the current height without scaling text or moving the composer. */
function QueueReveal({
  children,
  reducedMotion,
}: {
  children: ReactNode;
  reducedMotion: boolean | null;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setHeight(content.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return (
    <motion.div
      data-bottom-box-query
      data-queue-reveal={reducedMotion ? 'reduced' : 'smooth'}
      className="queued-task-composer-inset overflow-clip"
      initial={{ opacity: 0, height: reducedMotion ? 'auto' : 0 }}
      animate={{ opacity: 1, height: height ?? 'auto' }}
      transition={{
        height: reducedMotion ? INSTANT_TRANSITION : LAYOUT_TRANSITION,
        opacity: reducedMotion
          ? REDUCED_ENTER_TRANSITION
          : VARIANT_ENTER_TRANSITION,
      }}
    >
      <div ref={contentRef} className="flow-root" data-queue-reveal-content>
        {children}
      </div>
    </motion.div>
  );
}

/**
 * BoxMain's natural height, and whether its latest change came with a width
 * change. A width change means the column resized (a panel opened, the window
 * moved): BoxMain follows it at once, so the composer never lags behind or
 * overflows its column. Only height changes of its own animate.
 */
function useBoxMainHeight() {
  const contentRef = useRef<HTMLDivElement>(null);
  const [measure, setMeasure] = useState<{
    height?: number;
    resized: boolean;
  }>({ resized: false });
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    let width = content.getBoundingClientRect().width;
    const read = () => {
      const rect = content.getBoundingClientRect();
      const resized = rect.width !== width;
      width = rect.width;
      setMeasure((current) =>
        current.height === rect.height && current.resized === resized
          ? current
          : { height: rect.height, resized }
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return { contentRef, ...measure };
}

interface BottomBoxCommonProps {
  // General state
  state: BottomBoxState;

  // Queue-related props
  queuedMessages?: QueuedMessage[];
  queueContext?: QueueContext;
  onRemoveQueuedMessage?: (id: string) => void | Promise<void>;
  onSendQueuedMessageNow?: (id: string, expectedTaskId?: string) => void;
  onReorderQueuedMessage?: (id: string, targetId: string) => void;

  // Subtask-related props (confirm/save state)
  subtitle?: string;
  autoStartDeadline?: number | null;

  // Action buttons
  onStartTask?: () => void;
  onSavePlan?: () => void;
  onEdit?: () => void;

  usageLimitBanner?: UsageLimitBannerProps | null;

  // BoxFooter (mode, approval, thinking effort, model); omit sessionMode to hide the row.
  sessionMode?: SessionModeType;
  onSessionModeChange?: (mode: SessionModeType) => void;
  /** When true, session mode can be switched (Workspace / New session). */
  sessionModeSelectInteractive?: boolean;
  /** Project whose pinned model and thinking effort the footer selectors read and write. */
  modelSelectProjectId?: string | null;
  /** Override input disablement for model recovery; controlled variants stay locked. */
  modelSelectDisabled?: boolean;
  /** Restricted file workflows do not offer connector or skill pickers. */
  resourcePickersEnabled?: boolean;
  /** First control in the footer, for example New session's Space chip. */
  footerLeading?: ReactNode;
  /**
   * Without `modelSelectProjectId`, the Space whose access and default model
   * the footer edits. Defaults to the active Space.
   */
  footerSpaceId?: string | null;
  /**
   * `docked` (default): the composer at the foot of a chat surface, with
   * picker panels and banners opening above it.
   * `inline`: the same composer placed in page content, such as a Space's
   * page. It looks the same and opens its panels below, into the page.
   */
  layout?: 'docked' | 'inline';
  /** Override the picker direction without moving the usage banner. */
  contextPanelSide?: 'top' | 'bottom';

  // Loading states
  loading?: boolean;

  /** Full-area warning overlay on the input card when no model is configured. */
  noModelOverlay?: boolean;
  /** The model is set up; only its key has to be entered on this device. */
  modelKeyNeeded?: boolean;
  onSelectModel?: () => void;
}

export type BottomBoxProps = BottomBoxCommonProps & {
  /** Defaults to the composer; event-derived variants contain display data and callbacks. */
  variant?: LegacyBottomBoxVariant | BottomBoxVariant;
  /** Required by composer owners and safely ignored by controlled variants. */
  inputProps?: Omit<InputboxProps, 'className'> & { className?: string };
};

export default function BottomBox({
  state,
  variant = 'input',
  queuedMessages = [],
  queueContext,
  onRemoveQueuedMessage,
  onSendQueuedMessageNow,
  onReorderQueuedMessage,
  subtitle,
  autoStartDeadline,
  onStartTask,
  onSavePlan,
  onEdit,
  inputProps: providedInputProps,
  usageLimitBanner,
  sessionMode,
  onSessionModeChange,
  sessionModeSelectInteractive = false,
  modelSelectProjectId,
  modelSelectDisabled,
  resourcePickersEnabled = true,
  footerLeading,
  footerSpaceId,
  layout = 'docked',
  contextPanelSide = layout === 'inline' ? 'bottom' : 'top',
  loading = false,
  noModelOverlay = false,
  modelKeyNeeded = false,
  onSelectModel,
}: BottomBoxProps) {
  const { t } = useTranslation();
  const shouldReduceMotion = Boolean(useReducedMotion());
  const enableQueuedBox = true; //TODO: Fix the reason of queued box disable in https://github.com/eigent-ai/eigent/issues/684
  const inputProps: InputboxProps = providedInputProps ?? {};
  const normalizedVariant: BottomBoxVariant =
    variant === 'input' ? { kind: 'input' } : variant;

  // Replacing the composer with an agent request is a mode change. Assistive
  // technology only learns about it if the new region is announced and focus
  // follows it, otherwise the caret is left on a control that no longer exists.
  const variantRegionRef = useRef<HTMLDivElement>(null);
  const previousVariantKindRef = useRef(normalizedVariant.kind);
  useEffect(() => {
    const previousKind = previousVariantKindRef.current;
    previousVariantKindRef.current = normalizedVariant.kind;
    if (
      normalizedVariant.kind === 'input' ||
      normalizedVariant.kind === 'approval' ||
      previousKind === normalizedVariant.kind
    ) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const firstAction = variantRegionRef.current?.querySelector<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled])'
      );
      firstAction?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [normalizedVariant.kind]);

  const inputValue = inputProps.value ?? '';

  /** Focus the input and drop the caret at the end after a programmatic edit. */
  const focusInputEnd = () => {
    requestAnimationFrame(() => {
      const el = inputProps.textareaRef?.current;
      if (!el) return;
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
  };

  // "Add context" panel (files, skills, connectors) anchored to the composer.
  // The composer's text field is its search box: whatever is typed after the
  // panel opens (the text past `contextAnchor`) filters it, and choosing a row
  // replaces that search text with the row's token.
  const contextPanelEnabled =
    resourcePickersEnabled && normalizedVariant.kind === 'input';
  const [contextPanelOpen, setContextPanelOpen] = useState(false);
  const [contextAnchor, setContextAnchor] = useState('');
  const [contextActiveRowId, setContextActiveRowId] = useState<string>();
  const contextPanelRef = useRef<ContextPanelHandle>(null);
  const contextListId = useId();
  const contextOpen = contextPanelEnabled && contextPanelOpen;
  const contextBase = inputValue.startsWith(contextAnchor)
    ? contextAnchor
    : inputValue;
  const contextQuery = contextOpen
    ? inputValue.slice(contextBase.length).trim()
    : '';

  const closeContextPanel = () => {
    setContextPanelOpen(false);
    setContextActiveRowId(undefined);
  };

  const toggleContextPanel = () => {
    if (contextOpen) {
      closeContextPanel();
      return;
    }
    setContextAnchor(inputValue);
    setContextPanelOpen(true);
    focusInputEnd();
  };

  // Editing back into the text that was there when the panel opened starts
  // a fresh search from what is left.
  useEffect(() => {
    if (contextOpen && !inputValue.startsWith(contextAnchor)) {
      setContextAnchor(inputValue);
    }
  }, [contextAnchor, contextOpen, inputValue]);

  useEffect(() => {
    if (contextPanelEnabled) return;
    setContextPanelOpen(false);
    setContextActiveRowId(undefined);
  }, [contextPanelEnabled]);

  /** Adds the item's token in place of the search text, or removes it. */
  const pickContextItem = (item: ContextItem) => {
    const next = contextBase.includes(item.token)
      ? stripToken(contextBase, item.token)
      : appendToken(contextBase, item.token);
    inputProps.onChange?.(next);
    closeContextPanel();
    focusInputEnd();
  };

  const handleContextAction = (action: ContextAction) => {
    if (contextBase !== inputValue) inputProps.onChange?.(contextBase);
    closeContextPanel();
    if (action === 'upload') inputProps.onAddFile?.();
    else openSettings(action);
  };

  const handleContextPanelKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>
  ): boolean => {
    if (!contextOpen || e.nativeEvent.isComposing) return false;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        contextPanelRef.current?.move(e.key === 'ArrowDown' ? 1 : -1);
        return true;
      case 'Enter':
        if (e.shiftKey || !contextPanelRef.current?.pick()) return false;
        e.preventDefault();
        return true;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        closeContextPanel();
        return true;
      default:
        return false;
    }
  };

  const contextUploadDisabled =
    inputProps.attachmentsEnabled === false ||
    inputProps.privacy === false ||
    inputProps.useCloudModelInDev === true ||
    typeof inputProps.onAddFile !== 'function';

  // Background color reflects current state only. The composer tray matches
  // the chat canvas so its footer row reads as part of the background; the
  // queued list keeps its own surface, which is the only outline it has.
  const isPlanState = state === 'confirm' || state === 'save';
  const backgroundClass = isPlanState
    ? 'bg-ds-bg-status-completed-subtle-default'
    : 'bg-ds-neutral-subtle-default';
  const queuedBackgroundClass = isPlanState
    ? 'bg-ds-bg-status-completed-subtle-default'
    : 'bg-ds-neutral-default-default';

  const showQueuedBox = enableQueuedBox && queuedMessages.length > 0;
  const usageNotice = usageLimitBanner && (
    <UsageLimitBanner {...usageLimitBanner} />
  );

  const variantHeader = normalizedVariant.header;
  // Composer and approval question/details live inside their input surfaces.
  // Other controlled variants keep the display header above their controls.
  const externalHeader =
    normalizedVariant.kind === 'input' || normalizedVariant.kind === 'approval'
      ? undefined
      : variantHeader;

  const variantDisabled =
    normalizedVariant.kind === 'input'
      ? inputProps.disabled
      : normalizedVariant.disabled || normalizedVariant.submitting;
  const showFooter =
    sessionMode !== undefined && normalizedVariant.kind !== 'approval';
  // Approval removes the footer and its space synchronously. Other variants
  // can interpolate their height unless the user prefers reduced motion.
  const instantLayout =
    shouldReduceMotion || normalizedVariant.kind === 'approval';
  const enterTransition = shouldReduceMotion
    ? REDUCED_ENTER_TRANSITION
    : VARIANT_ENTER_TRANSITION;
  const enterOffset = shouldReduceMotion ? 0 : 6;
  const overlayOffset = shouldReduceMotion ? 0 : 4;
  const inline = layout === 'inline';
  const {
    contentRef: boxMainContentRef,
    height: boxMainHeight,
    resized: boxMainResized,
  } = useBoxMainHeight();
  // Clip only while the height moves, so focus rings stay visible at rest.
  const [boxMainMoving, setBoxMainMoving] = useState(false);

  return (
    <div
      data-bottom-box
      data-bottom-box-layout={layout}
      className={cn(
        'relative flex w-full flex-col',
        // Inline, the card sits under the page's sticky tabs, so it must not
        // lift above them while it scrolls past.
        inline ? 'z-10' : 'z-50',
        showQueuedBox
          ? 'gap-0'
          : 'gap-1 rounded-ds-24 bg-ds-neutral-subtle-default'
      )}
    >
      {/* QueryBox — queued user requests remain separate from BoxMain. */}
      {showQueuedBox && (
        <QueueReveal reducedMotion={shouldReduceMotion}>
          <QueuedBox
            className={queuedBackgroundClass}
            queuedMessages={queuedMessages}
            queueContext={queueContext}
            onRemoveQueuedMessage={onRemoveQueuedMessage}
            onSendQueuedMessageNow={onSendQueuedMessageNow}
            onReorderQueuedMessage={onReorderQueuedMessage}
          />
        </QueueReveal>
      )}

      {/* Portal the list out of clipped pages and above sticky Space tabs.
          Downward panels start at the input edge and cover the footer. */}
      {contextOpen ? (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) closeContextPanel();
          }}
        >
          {contextPanelSide === 'bottom' ? (
            <PopoverAnchor virtualRef={variantRegionRef} />
          ) : (
            <PopoverAnchor className="pointer-events-none absolute inset-0" />
          )}
          <PopoverContent
            role="presentation"
            side={contextPanelSide}
            // Page pickers scroll in the space below the field instead of flipping.
            avoidCollisions={contextPanelSide === 'top'}
            // Leave the draggable window title bar clear in short windows.
            collisionPadding={{ top: 48, right: 12, bottom: 12, left: 12 }}
            hideWhenDetached
            className="flex max-h-[var(--radix-popover-content-available-height)] flex-col gap-1 border-ds-hairline-default-default bg-ds-neutral-subtle-default motion-reduce:animate-none"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              // The editor filters this list and the + button toggles it.
              if (
                event.target instanceof Element &&
                variantRegionRef.current?.contains(event.target) &&
                event.target.closest(
                  '[data-context-panel-trigger], [data-text-input]'
                )
              ) {
                event.preventDefault();
              }
            }}
          >
            {usageNotice}
            <ContextPanel
              ref={contextPanelRef}
              listId={contextListId}
              query={contextQuery}
              inputValue={inputValue}
              uploadDisabled={contextUploadDisabled}
              onAction={handleContextAction}
              onPickItem={pickContextItem}
              onActiveRowChange={setContextActiveRowId}
            />
          </PopoverContent>
        </Popover>
      ) : usageNotice ? (
        <motion.div
          data-bottom-box-overlay={inline ? 'below' : 'above'}
          className={cn(
            'pointer-events-auto absolute inset-x-0 z-[60] flex flex-col gap-1',
            inline ? 'top-full mt-1' : 'bottom-full mb-1'
          )}
          initial={{ opacity: 0, y: inline ? -overlayOffset : overlayOffset }}
          animate={{ opacity: 1, y: 0 }}
          transition={enterTransition}
        >
          {usageNotice}
        </motion.div>
      ) : null}

      {/* BoxMain */}
      {/* Width always follows the column; only height animates, from a
          measurement, so nothing inside is scaled or stretched. */}
      <motion.div
        data-bottom-box-main
        data-layout-motion={instantLayout ? 'instant' : 'smooth'}
        data-height-motion={
          instantLayout || boxMainResized ? 'follow' : 'animate'
        }
        className={cn(
          'relative z-[1] flex w-full flex-col rounded-ds-24',
          backgroundClass,
          boxMainMoving && 'overflow-clip'
        )}
        initial={false}
        animate={{ height: boxMainHeight ?? 'auto' }}
        transition={{
          height:
            instantLayout || boxMainResized
              ? INSTANT_TRANSITION
              : LAYOUT_TRANSITION,
        }}
        onAnimationStart={() => setBoxMainMoving(true)}
        onAnimationComplete={() => setBoxMainMoving(false)}
      >
        <div
          ref={boxMainContentRef}
          data-bottom-box-main-content
          className="flex w-full flex-col"
        >
          {/* BoxHeader — context/question display only. */}
          {state === 'confirm' && (
            <BoxHeaderConfirm
              subtitle={subtitle}
              onStartTask={onStartTask}
              onEdit={onEdit}
              loading={loading}
              autoStartDeadline={autoStartDeadline}
            />
          )}
          {state === 'save' && (
            <BoxHeaderSave
              subtitle={subtitle}
              onSave={onSavePlan}
              onEdit={onEdit}
              loading={loading}
            />
          )}
          <motion.div
            key={normalizedVariant.kind}
            ref={variantRegionRef}
            data-bottom-box-variant-transition
            data-variant={normalizedVariant.kind}
            className="w-full"
            role={normalizedVariant.kind === 'input' ? undefined : 'region'}
            aria-label={
              normalizedVariant.kind === 'input'
                ? undefined
                : t('chat.control-region-label')
            }
            aria-live={
              normalizedVariant.kind === 'approval' ? 'assertive' : 'polite'
            }
            initial={{ opacity: 0, y: enterOffset }}
            animate={{ opacity: 1, y: 0 }}
            transition={enterTransition}
          >
            {externalHeader && (
              <BoxHeaderDisplay
                {...externalHeader}
                className="px-3"
                descriptionAsTitle={
                  normalizedVariant.kind === 'feedback' &&
                  normalizedVariant.presentation === 'question'
                }
                descriptionAsMarkdown={
                  normalizedVariant.kind === 'feedback' &&
                  normalizedVariant.presentation === 'question'
                }
                showQuestionIcon={
                  normalizedVariant.kind === 'feedback' &&
                  normalizedVariant.presentation === 'question'
                }
              />
            )}

            {/* InputBox — controlled router selected by event-derived variant. */}
            <ControlInputRouter
              variant={normalizedVariant}
              inputProps={inputProps}
              contextPanel={
                contextPanelEnabled
                  ? {
                      open: contextOpen,
                      onToggle: toggleContextPanel,
                      onKeyDown: handleContextPanelKeyDown,
                      listId: contextListId,
                      activeRowId: contextActiveRowId,
                    }
                  : undefined
              }
            />
          </motion.div>

          {showFooter ? (
            <div data-bottom-box-footer>
              <BoxFooter
                sessionMode={sessionMode!}
                onSessionModeChange={onSessionModeChange}
                projectId={modelSelectProjectId}
                spaceId={footerSpaceId}
                leading={footerLeading}
                interactive={sessionModeSelectInteractive}
                disabled={variantDisabled}
                modelSelectDisabled={
                  normalizedVariant.kind === 'input'
                    ? modelSelectDisabled
                    : undefined
                }
              />
            </div>
          ) : null}
        </div>

        {noModelOverlay &&
        onSelectModel &&
        normalizedVariant.kind === 'input' ? (
          <motion.div
            key="no-model-overlay"
            className="absolute inset-0 z-[15] flex flex-row items-center justify-center gap-3 rounded-ds-24 bg-ds-bg-warning-subtle-default px-4 py-5 backdrop-blur-lg"
            role="alert"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={enterTransition}
          >
            <DsIcon
              icon={TriangleAlert}
              className="shrink-0 text-ds-icon-warning-default-default"
              aria-hidden
            />
            <span className="block text-ds-text-base font-normal text-ds-text-warning-default-default">
              {t(
                modelKeyNeeded
                  ? 'layout.enter-model-key-again'
                  : 'layout.please-select-model'
              )}
            </span>
            <Button
              type="button"
              variant="primary"
              tone="warning"
              size="sm"
              buttonRadius="full"
              onClick={onSelectModel}
            >
              {modelKeyNeeded
                ? t('layout.enter-model-key-cta')
                : t('layout.select-model-cta', {
                    defaultValue: 'Select a model',
                  })}
            </Button>
          </motion.div>
        ) : null}
      </motion.div>
    </div>
  );
}

export type {
  BottomBoxApprovalOption,
  BottomBoxApprovalScope,
  BottomBoxApprovalVariant,
  BottomBoxBlockedVariant,
  BottomBoxConfirmationVariant,
  BottomBoxContextItem,
  BottomBoxFeedbackVariant,
  BottomBoxFormField,
  BottomBoxFormVariant,
  BottomBoxHeaderContent,
  BottomBoxHeaderDetail,
  BottomBoxInputVariant,
  BottomBoxSelectionOption,
  BottomBoxSelectionVariant,
  BottomBoxVariant,
} from './types';
export { type FileAttachment, type QueueContext, type QueuedMessage };
