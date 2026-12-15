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
  countFileTokens,
  fileLabelSet,
  fileTokenLabel,
  insertFileTokens,
  removeFileTokens,
  withUniqueFileLabels,
  type InlineFile,
} from '@/lib/inlineFileTokens';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { getRichInputSelection, setRichInputCaret } from './RichChatInput';

/** A text offset, valid only while the text is still `value`. */
interface TextPoint {
  offset: number;
  value: string;
}

function selectionInside(el: HTMLElement | null): boolean {
  if (!el || el.ownerDocument.activeElement !== el) return false;
  const sel = window.getSelection();
  return Boolean(sel && sel.rangeCount > 0 && el.contains(sel.anchorNode));
}

interface UseInlineFileTokensOptions<T extends InlineFile> {
  value: string;
  files: readonly T[];
  onChange?: (value: string) => void;
  onFilesChange?: (files: T[]) => void;
  editorRef: RefObject<HTMLDivElement | null>;
}

/**
 * Keeps the composer's text and its attached files in step, so every
 * attached file shows as an inline `[name]` chip and removing a chip
 * detaches its file:
 *
 * - A newly attached file gets a token where it was dropped or pasted, else
 *   at the caret (or where the caret was before the file picker took focus),
 *   else at the end.
 * - A file detached elsewhere loses its tokens.
 * - When the user's own edit removes a file's last token (Backspace, a cut,
 *   typing over a selection), or its chip's remove button is pressed, the
 *   file is detached.
 * - When the owner replaces the text (a restored draft, a cleared composer)
 *   and an attached file has no token in it, the token is added at the end,
 *   so no attachment is ever sent without showing in the composer.
 */
export function useInlineFileTokens<T extends InlineFile>({
  value,
  files,
  onChange,
  onFilesChange,
  editorRef,
}: UseInlineFileTokensOptions<T>) {
  /** Attached paths and their labels as of the last sync. */
  const knownRef = useRef<Map<string, string>>(new Map());
  /** The text this hook or the user last produced; anything else is the owner's. */
  const ownValueRef = useRef<string | null>(null);
  /** Where the next attached files go (drop point or paste caret). */
  const insertAtRef = useRef<TextPoint | null>(null);
  /** The caret when the editor last lost focus, e.g. to the file picker. */
  const lastCaretRef = useRef<TextPoint | null>(null);

  const emitValue = useCallback(
    (next: string) => {
      ownValueRef.current = next;
      onChange?.(next);
    },
    [onChange]
  );

  useEffect(() => {
    const known = knownRef.current;
    const knownPaths = new Set(known.keys());

    // Two files with one name (two pasted screenshots) would share a token.
    const unique = withUniqueFileLabels(files, knownPaths);
    if (unique !== files && onFilesChange) {
      onFilesChange([...unique]);
      return;
    }

    const labels = fileLabelSet(files);
    const detachedLabels = new Set<string>();
    known.forEach((label, filePath) => {
      if (!labels.has(label) && !files.some((f) => f.filePath === filePath)) {
        detachedLabels.add(label);
      }
    });
    let next = removeFileTokens(value, detachedLabels);

    const ownersText = value !== ownValueRef.current;
    const counts = countFileTokens(next, labels);
    const missing = files.filter(
      (file) =>
        !counts.get(fileTokenLabel(file.fileName)) &&
        (!known.has(file.filePath) || ownersText)
    );

    knownRef.current = new Map(
      files.map((file) => [file.filePath, fileTokenLabel(file.fileName)])
    );

    let caretAfter: number | null = null;
    if (missing.length > 0) {
      const editor = editorRef.current;
      const focused = selectionInside(editor);
      const pending = insertAtRef.current;
      insertAtRef.current = null;
      let offset = next.length;
      if (next === value && pending?.value === value) {
        offset = pending.offset;
      } else if (focused) {
        offset = getRichInputSelection(editor).end;
      } else if (next === value && lastCaretRef.current?.value === value) {
        offset = lastCaretRef.current.offset;
      }
      const inserted = insertFileTokens(
        next,
        offset,
        missing.map((file) => file.fileName)
      );
      next = inserted.text;
      if (focused) caretAfter = inserted.caret;
    }

    if (next === value) {
      ownValueRef.current = value;
      return;
    }
    emitValue(next);
    if (caretAfter !== null) {
      const caret = caretAfter;
      requestAnimationFrame(() => {
        if (selectionInside(editorRef.current)) {
          setRichInputCaret(editorRef.current, caret);
        }
      });
    }
  }, [editorRef, emitValue, files, onFilesChange, value]);

  /** The user's own edit; detaches files whose last token it removed. */
  const handleTextChange = useCallback(
    (next: string) => {
      const labels = fileLabelSet(files);
      const before = countFileTokens(value, labels);
      const after = countFileTokens(next, labels);
      emitValue(next);
      const removed = new Set(
        [...before.keys()].filter((label) => !after.get(label))
      );
      if (removed.size > 0 && onFilesChange) {
        onFilesChange(
          files.filter((file) => !removed.has(fileTokenLabel(file.fileName)))
        );
      }
    },
    [emitValue, files, onFilesChange, value]
  );

  /** A chip's remove button: drop every token of that file and detach it. */
  const removeFileChip = useCallback(
    (label: string) => {
      const next = removeFileTokens(value, new Set([label]));
      if (next !== value) emitValue(next);
      onFilesChange?.(
        files.filter((file) => fileTokenLabel(file.fileName) !== label)
      );
    },
    [emitValue, files, onFilesChange, value]
  );

  /** Files about to arrive from a drop or paste go to this text offset. */
  const insertNextFilesAt = useCallback(
    (offset: number | null) => {
      insertAtRef.current = offset === null ? null : { offset, value: value };
    },
    [value]
  );

  /** Remember the caret as the editor loses focus (to the file picker). */
  const rememberCaret = useCallback(() => {
    const editor = editorRef.current;
    lastCaretRef.current = selectionInside(editor)
      ? { offset: getRichInputSelection(editor).end, value }
      : null;
  }, [editorRef, value]);

  return { handleTextChange, removeFileChip, insertNextFilesAt, rememberCaret };
}
