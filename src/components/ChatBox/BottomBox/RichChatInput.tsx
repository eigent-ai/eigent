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

import { labelOfFileToken } from '@/lib/inlineFileTokens';
import {
  escapeHtml,
  httpUrlOrNull,
  segmentsToHtml,
  tokenizeRichPlainText,
  type RichSegment,
} from '@/lib/richText';
import { cn } from '@/lib/utils';
import { motion, useReducedMotion } from 'framer-motion';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { renderFileChipHtml, type InlineFileChipView } from './fileChipHtml';

export { tokenizeRichPlainText } from '@/lib/richText';

/** Attached files the editor shows as chips, by the label in their token. */
export type RichInputFileChips = ReadonlyMap<string, InlineFileChipView>;

const NO_FILE_CHIPS: RichInputFileChips = new Map();

function tokenizeWithFiles(
  plain: string,
  fileChips: RichInputFileChips
): RichSegment[] {
  return tokenizeRichPlainText(plain, {
    fileLabels: new Set(fileChips.keys()),
  });
}

function richInputHtml(
  plain: string,
  fileChips: RichInputFileChips,
  removeLabel: string
): string {
  return segmentsToHtml(tokenizeWithFiles(plain, fileChips), {
    renderFileChip: (token) => {
      const view = fileChips.get(labelOfFileToken(token));
      return view
        ? renderFileChipHtml(token, view, removeLabel)
        : escapeHtml(token);
    },
  });
}

const PLACEHOLDER_ROTATE_MS = 30_000;

/** Elements that render on lines of their own (`display: block` by default). */
const BLOCK_ELEMENT =
  /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIGCAPTION|FIGURE|FOOTER|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TR|UL)$/;

type PlainTextToken =
  | { kind: 'text'; text: string }
  | { kind: 'break' }
  | { kind: 'block' }
  | { kind: 'point' };

/**
 * Reads the plain text the editor shows by walking its DOM, without layout.
 *
 * Chromium turns each newline of inserted text (paste) into a new paragraph
 * (`one<div>two</div>`), while Shift+Enter inserts a `\n` or a `<br>`. A
 * `<br>`, a `\n` and a block boundary each end a line. A break that is the last
 * thing in a block only keeps that block's empty last line visible, so it adds
 * no line of its own (Chromium inserts one after Shift+Enter at the end of a
 * line and in every empty pasted line; applyHtml adds one after a trailing
 * newline).
 *
 * With `point`, also returns the plain-text offset of that DOM boundary point
 * under the same rules, so the caret offset always matches the text.
 */
function readPlainText(
  root: HTMLElement,
  point?: { node: Node; offset: number }
): { text: string; offset: number } {
  const tokens: PlainTextToken[] = [];
  const pushText = (data: string) => {
    data.split('\n').forEach((line, i) => {
      if (i > 0) tokens.push({ kind: 'break' });
      if (line) {
        tokens.push({ kind: 'text', text: line.replace(/\u00a0/g, ' ') });
      }
    });
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = node.textContent ?? '';
      if (point?.node === node) {
        pushText(data.slice(0, point.offset));
        tokens.push({ kind: 'point' });
        pushText(data.slice(point.offset));
      } else {
        pushText(data);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.nodeName === 'BR') {
      if (point?.node === node) tokens.push({ kind: 'point' });
      tokens.push({ kind: 'break' });
      return;
    }
    const isBlock = node !== root && BLOCK_ELEMENT.test(node.nodeName);
    if (isBlock) tokens.push({ kind: 'block' });
    const children = node.childNodes;
    for (let i = 0; i <= children.length; i++) {
      if (point?.node === node && point.offset === i) {
        tokens.push({ kind: 'point' });
      }
      if (i < children.length) visit(children[i]);
    }
    if (isBlock) tokens.push({ kind: 'block' });
  };
  visit(root);

  /** True when a block boundary or the end follows, with nothing rendered. */
  const endsBlock = (index: number) => {
    for (let i = index + 1; i < tokens.length; i++) {
      if (tokens[i].kind !== 'point') return tokens[i].kind === 'block';
    }
    return true;
  };

  let text = '';
  let offset = 0;
  // The current line holds text or was started by a break.
  let lineOpen = false;
  // A block boundary separates the current line from whatever follows.
  let blockBoundary = false;
  tokens.forEach((token, i) => {
    if (token.kind === 'block') {
      blockBoundary = true;
      return;
    }
    if (token.kind === 'point') {
      offset = text.length + (blockBoundary && lineOpen ? 1 : 0);
      return;
    }
    if (blockBoundary && lineOpen) text += '\n';
    blockBoundary = false;
    if (token.kind === 'text') {
      text += token.text;
    } else if (!endsBlock(i)) {
      text += '\n';
    }
    lineOpen = true;
  });
  return { text, offset: Math.min(offset, text.length) };
}

function getPlainTextFromRoot(root: HTMLElement): string {
  return readPlainText(root).text;
}

/**
 * Plain-text length from start of `root` to (container, offset), using the same
 * rules as getPlainTextFromRoot. Range#toString() is wrong for &lt;br&gt; and
 * block boundaries (e.g. Shift+Enter), which caused caret restore to jump.
 */
function plainTextLengthBefore(
  root: HTMLElement,
  endContainer: Node,
  endOffset: number
): number {
  if (!root.contains(endContainer)) return 0;
  return readPlainText(root, { node: endContainer, offset: endOffset }).offset;
}

function getCaretOffset(root: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  return plainTextLengthBefore(root, range.startContainer, range.startOffset);
}

function setCaretOffset(root: HTMLElement, offset: number): void {
  const sel = window.getSelection();
  if (!sel) return;

  const walk = (
    node: Node,
    remaining: { n: number }
  ): { node: Node; offset: number } | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent?.length ?? 0;
      if (remaining.n <= len) {
        return { node, offset: remaining.n };
      }
      remaining.n -= len;
      return null;
    }
    if (node.nodeName === 'BR') {
      if (remaining.n <= 0) {
        return { node, offset: 0 };
      }
      remaining.n -= 1;
      return null;
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      const found = walk(node.childNodes[i], remaining);
      if (found) return found;
    }
    return null;
  };

  const pos = walk(root, { n: offset });
  if (!pos) {
    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    return;
  }

  const range = document.createRange();
  // A chip is atomic (`contenteditable="false"`): an offset that falls on
  // its text means the edge of the chip, never a point inside it.
  const chip =
    pos.node.nodeType === Node.TEXT_NODE
      ? pos.node.parentElement?.closest('[contenteditable="false"]')
      : null;
  if (chip && chip !== root && root.contains(chip)) {
    const atChipStart =
      pos.offset === 0 &&
      plainTextLengthBefore(root, pos.node, 0) ===
        plainTextLengthBefore(root, chip, 0);
    if (atChipStart) range.setStartBefore(chip);
    else range.setStartAfter(chip);
    range.collapse(true);
  } else if (pos.node.nodeType === Node.TEXT_NODE) {
    range.setStart(
      pos.node,
      Math.min(pos.offset, pos.node.textContent?.length ?? 0)
    );
    range.collapse(true);
  } else if (pos.node.nodeName === 'BR') {
    range.setStartBefore(pos.node);
    range.collapse(true);
  } else {
    range.selectNodeContents(pos.node);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Keep the caret visible when content is taller than max height (overflow scroll). */
function scrollCaretIntoView(root: HTMLElement): void {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) {
    return;
  }
  const range = sel.getRangeAt(0);
  let rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const rects = range.getClientRects();
    const last = rects[rects.length - 1];
    if (last) rect = last;
  }
  if (rect.width === 0 && rect.height === 0) {
    root.scrollTop = root.scrollHeight - root.clientHeight;
    return;
  }

  const rootRect = root.getBoundingClientRect();
  const padding = 8;
  if (rect.bottom > rootRect.bottom - padding) {
    root.scrollTop += rect.bottom - rootRect.bottom + padding;
  } else if (rect.top < rootRect.top + padding) {
    root.scrollTop += rect.top - rootRect.top - padding;
  }
}

export interface RichChatInputProps {
  value: string;
  onChange: (value: string, cursorOffset?: number) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  /** List this field filters (the composer's "add context" panel). */
  ariaControls?: string;
  /** Highlighted option in that list, while the caret stays here. */
  ariaActiveDescendant?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
  /** Called with non-text clipboard items (e.g. pasted images/files). */
  onPasteFiles?: (files: File[]) => void;
  /**
   * Attached files, by the label of their `[label]` token. Those tokens show
   * as inline chips (a thumbnail for an image, an icon and name otherwise).
   */
  fileChips?: RichInputFileChips;
  /** The remove button of a file chip was pressed. */
  onRemoveFileChip?: (label: string) => void;
  disabled?: boolean;
  /** @deprecated Use `placeholders` for rotating copy. If set without `placeholders`, shown as a single static line when empty. */
  placeholder?: string;
  /** When empty, cycles through these every 30s. Defaults to product copy. */
  placeholders?: readonly string[];
  className?: string;
  textClassName?: string;
  style?: React.CSSProperties;
  maxHeightPx?: number;
}

export const RichChatInput = React.forwardRef<
  HTMLDivElement,
  RichChatInputProps
>(function RichChatInput(
  {
    value,
    onChange,
    onKeyDown,
    ariaControls,
    ariaActiveDescendant,
    onFocus,
    onBlur,
    onCompositionStart,
    onCompositionEnd,
    onPasteFiles,
    fileChips = NO_FILE_CHIPS,
    onRemoveFileChip,
    disabled,
    placeholder,
    placeholders: placeholdersProp,
    className,
    textClassName,
    style,
    maxHeightPx = 200,
  },
  ref
) {
  const { t } = useTranslation();
  const shouldReduceMotion = Boolean(useReducedMotion());
  const rootRef = useRef<HTMLDivElement | null>(null);
  const internalUpdate = useRef(false);
  const composingRef = useRef(false);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // applyHtml is stable; it reads the current chips and their remove label.
  const fileChipsRef = useRef(fileChips);
  fileChipsRef.current = fileChips;
  const removeFileLabel = t('chat.remove-file');
  const removeFileLabelRef = useRef(removeFileLabel);
  removeFileLabelRef.current = removeFileLabel;

  const setRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref && 'current' in ref) {
        (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [ref]
  );

  const applyHtml = useCallback((plain: string, restoreOffset?: number) => {
    const el = rootRef.current;
    if (!el) return;
    if (plain.length === 0) {
      el.scrollTop = 0;
    }
    const html =
      plain.length === 0
        ? ''
        : richInputHtml(
            plain,
            fileChipsRef.current,
            removeFileLabelRef.current
          );
    // A trailing newline needs a placeholder <br> after it, or its empty last
    // line (and the caret on it) does not render. readPlainText skips it.
    el.innerHTML = plain.endsWith('\n') ? `${html}<br />` : html || '<br />';
    if (restoreOffset !== undefined) {
      // Restore the caret synchronously. Reassigning innerHTML above collapses
      // the selection to offset 0; deferring the restore to requestAnimationFrame
      // left a full frame during which fast keystrokes were inserted at the
      // start (the "cursor jumps to the beginning" bug). Only the scroll, which
      // needs layout, stays deferred.
      setCaretOffset(el, Math.min(restoreOffset, plain.length));
      requestAnimationFrame(() => scrollCaretIntoView(el));
    }
  }, []);

  const resizeHeight = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, maxHeightPx)}px`;
  }, [maxHeightPx]);

  const handleBlur = useCallback(() => {
    const el = rootRef.current;
    if (!el || composingRef.current) {
      onBlur?.();
      return;
    }
    const plain = getPlainTextFromRoot(el);
    // Skip no-op syncs so blur from clicking elsewhere (e.g. example prompts)
    // does not set internalUpdate and block the incoming value prop update.
    if (plain !== value) {
      internalUpdate.current = true;
      onChange(plain, plain.length);
      applyHtml(plain);
    }
    resizeHeight();
    onBlur?.();
  }, [applyHtml, onBlur, onChange, resizeHeight, value]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const handleScroll = () => {
      el.classList.add('scrolling');
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
      scrollTimeoutRef.current = setTimeout(() => {
        el.classList.remove('scrolling');
      }, 1000);
    };
    el.addEventListener('scroll', handleScroll);
    return () => {
      el.removeEventListener('scroll', handleScroll);
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (internalUpdate.current) {
      internalUpdate.current = false;
      // External value may have changed in the same tick (e.g. example prompt click).
      if (el && getPlainTextFromRoot(el) !== value) {
        applyHtml(value);
      }
      resizeHeight();
      return;
    }
    if (!el) return;
    const current = getPlainTextFromRoot(el);
    if (current === value) {
      if (value === '' && el.innerHTML.replace(/\s/g, '') === '') {
        applyHtml('');
      }
      resizeHeight();
      return;
    }
    const sel = window.getSelection();
    const shouldRestoreCaret =
      document.activeElement === el &&
      sel &&
      sel.rangeCount > 0 &&
      el.contains(sel.anchorNode);
    const caretBefore = shouldRestoreCaret ? getCaretOffset(el) : undefined;
    applyHtml(value, caretBefore);
    resizeHeight();
  }, [value, applyHtml, resizeHeight]);

  // A file attached or removed, or a thumbnail that arrived, changes how the
  // same text renders. Rebuild it in place, keeping the caret where it was.
  const renderedChipsRef = useRef(fileChips);
  useEffect(() => {
    if (renderedChipsRef.current === fileChips) return;
    renderedChipsRef.current = fileChips;
    const el = rootRef.current;
    if (!el || composingRef.current) return;
    const plain = getPlainTextFromRoot(el);
    const sel = window.getSelection();
    const focused =
      document.activeElement === el &&
      sel &&
      sel.rangeCount > 0 &&
      el.contains(sel.anchorNode);
    applyHtml(plain, focused ? getCaretOffset(el) : undefined);
    resizeHeight();
  }, [applyHtml, fileChips, resizeHeight]);

  const handleInput = () => {
    const el = rootRef.current;
    if (!el || composingRef.current) return;
    const plain = getPlainTextFromRoot(el);
    const caret = getCaretOffset(el);
    internalUpdate.current = true;
    onChange(plain, caret);
    applyHtml(plain, caret);
    resizeHeight();
  };

  /**
   * `#skill` / `@connector` / `[file]` chips are atomic (`contenteditable="false"`), so the
   * caret can only sit immediately before or after one — never inside. Delete
   * the whole token in one keypress instead of falling through to the browser's
   * native "select the atomic node first" behavior, which can take two presses
   * (or none, depending on browser) to actually remove it.
   */
  const handleChipAwareDelete = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): boolean => {
      if (e.key !== 'Backspace' && e.key !== 'Delete') return false;
      const el = rootRef.current;
      if (!el) return false;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;

      const caret = getCaretOffset(el);
      const segments = tokenizeWithFiles(value, fileChipsRef.current);
      let offset = 0;
      for (const seg of segments) {
        const start = offset;
        const end = offset + seg.text.length;
        const isChip =
          seg.type === 'skill' ||
          seg.type === 'connector' ||
          seg.type === 'file';
        const hit =
          isChip &&
          ((e.key === 'Backspace' && end === caret) ||
            (e.key === 'Delete' && start === caret));
        if (hit) {
          e.preventDefault();
          const newValue = value.slice(0, start) + value.slice(end);
          internalUpdate.current = true;
          onChange(newValue, start);
          applyHtml(newValue, start);
          resizeHeight();
          return true;
        }
        offset = end;
      }
      return false;
    },
    [applyHtml, onChange, resizeHeight, value]
  );

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const pastedFiles = Array.from(e.clipboardData.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (pastedFiles.length > 0 && onPasteFiles) {
      onPasteFiles(pastedFiles);
      // Fall through: some sources put both a file and a text
      // representation on the clipboard; insert the text too if present.
    }
    // Windows clipboards use CRLF; the editor and the sent text use LF only.
    const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!text) return;
    const el = rootRef.current;
    if (!el) return;
    document.execCommand('insertText', false, text);
  };

  const placeholders = useMemo(() => {
    if (placeholdersProp && placeholdersProp.length > 0) {
      return Array.from(placeholdersProp);
    }
    if (placeholder && placeholder.length > 0) {
      return [placeholder];
    }
    return [
      t('chat.rich-input-rotate-1'),
      t('chat.rich-input-rotate-2'),
      t('chat.rich-input-rotate-3'),
    ];
  }, [placeholdersProp, placeholder, t]);

  const [isComposing, setIsComposing] = useState(false);
  const showPlaceholder =
    value.length === 0 && !isComposing && placeholders.length > 0;
  const [placeholderCycleIndex, setPlaceholderCycleIndex] = useState(0);

  useEffect(() => {
    setPlaceholderCycleIndex(0);
  }, [placeholders]);

  useEffect(() => {
    if (!showPlaceholder || placeholders.length <= 1) return;
    const id = window.setInterval(() => {
      setPlaceholderCycleIndex((i) => (i + 1) % placeholders.length);
    }, PLACEHOLDER_ROTATE_MS);
    return () => window.clearInterval(id);
  }, [showPlaceholder, placeholders.length]);

  const ariaPlaceholderLine = showPlaceholder
    ? placeholders[placeholderCycleIndex % placeholders.length]
    : undefined;

  return (
    <div className="relative isolate w-full min-w-0 flex-1">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 z-[1] select-none"
      >
        {showPlaceholder ? (
          <motion.span
            key={placeholders[placeholderCycleIndex % placeholders.length]}
            className="block w-full text-ds-text-base text-ds-ink-subtle-disabled"
            initial={{
              opacity: 0,
              y: shouldReduceMotion ? 0 : -4,
            }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: shouldReduceMotion ? 0.12 : 0.18,
              ease: [0.32, 0.72, 0, 1],
            }}
          >
            {placeholders[placeholderCycleIndex % placeholders.length]}
          </motion.span>
        ) : null}
      </div>
      <div
        ref={setRootRef}
        role="textbox"
        aria-multiline="true"
        aria-placeholder={ariaPlaceholderLine}
        aria-controls={ariaControls}
        aria-activedescendant={ariaActiveDescendant}
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={handleInput}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if (handleChipAwareDelete(e)) return;
          onKeyDown?.(e);
        }}
        onFocus={onFocus}
        onBlur={handleBlur}
        onCompositionStart={() => {
          composingRef.current = true;
          setIsComposing(true);
          onCompositionStart?.();
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          setIsComposing(false);
          onCompositionEnd?.();
          handleInput();
        }}
        className={cn(
          'w-full flex-1 resize-none overflow-auto outline-none',
          'scrollbar max-h-[200px] min-h-[40px] p-0',
          'relative break-words whitespace-pre-wrap',
          disabled && 'cursor-not-allowed opacity-60',
          // A disabled draft keeps its files; only an enabled one removes them.
          disabled && '[&_[data-rich-file-remove]]:!hidden',
          textClassName,
          className
        )}
        style={style}
        onMouseDown={(e) => {
          const t = e.target as HTMLElement | null;
          const remove = t?.closest<HTMLElement>('[data-rich-file-remove]');
          if (remove) {
            // Keep the caret and focus where they are; only the chip goes.
            e.preventDefault();
            e.stopPropagation();
            const label = remove.getAttribute('data-rich-file-remove');
            if (label !== null && !disabled) onRemoveFileChip?.(label);
            return;
          }
          const a = t?.closest(
            'a[data-rich-url="1"]'
          ) as HTMLAnchorElement | null;
          if (a) {
            e.preventDefault();
            const href = a.getAttribute('href');
            const safe = href ? httpUrlOrNull(href) : null;
            if (safe) {
              window.open(safe, '_blank', 'noopener,noreferrer');
            }
          }
        }}
      />
    </div>
  );
});

RichChatInput.displayName = 'RichChatInput';

/** Selection offsets for caret / backspace logic (same semantics as textarea). */
export function getRichInputSelection(el: HTMLElement | null): {
  start: number;
  end: number;
} {
  if (!el) return { start: 0, end: 0 };
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
    return { start: 0, end: 0 };
  }
  const range = sel.getRangeAt(0);
  const start = plainTextLengthBefore(
    el,
    range.startContainer,
    range.startOffset
  );
  const end = plainTextLengthBefore(el, range.endContainer, range.endOffset);
  return { start, end };
}

/** Places the caret at a plain-text offset of the editor. */
export function setRichInputCaret(el: HTMLElement | null, offset: number) {
  if (!el) return;
  setCaretOffset(el, offset);
}

/**
 * Plain-text offset of the point under the pointer, for dropping files where
 * they are released. Null when the point is not over the editor's text.
 */
export function getRichInputOffsetFromPoint(
  el: HTMLElement | null,
  clientX: number,
  clientY: number
): number | null {
  if (!el) return null;
  const doc = el.ownerDocument as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(clientX, clientY);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || !el.contains(node)) return null;
  // A point on a chip lands after it.
  const chip = (
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  )?.closest('[contenteditable="false"]');
  if (chip && chip !== el && el.contains(chip)) {
    return plainTextLengthBefore(el, chip, 0) + (chip.textContent?.length ?? 0);
  }
  return plainTextLengthBefore(el, node, offset);
}
