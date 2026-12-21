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

import { tokenizeRichPlainText } from '@/lib/richText';

/**
 * Attached files sit inline in the composer's text as `[label]` tokens, the
 * way skills sit there as `#skill` and connectors as `@connector`. The token
 * travels with the prompt, so the agent reads which file the user meant at
 * that point of the sentence, while the attachment list still carries the
 * file paths. A token only becomes a chip while a file with that label is
 * attached, so ordinary bracketed text stays text.
 */

export interface InlineFile {
  fileName: string;
  filePath: string;
}

export type InlineFileKind = 'image' | 'file' | 'folder';

const IMAGE_EXTENSIONS = new Set([
  'avif',
  'bmp',
  'gif',
  'heic',
  'heif',
  'jpeg',
  'jpg',
  'png',
  'svg',
  'tif',
  'tiff',
  'webp',
]);

/** Image files show a thumbnail chip; everything else an icon and a name. */
export function isImageFileName(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return false;
  return IMAGE_EXTENSIONS.has(fileName.slice(dot + 1).toLowerCase());
}

/**
 * The label inside a file's token: its name without brackets or line breaks,
 * which would end the token early.
 */
export function fileTokenLabel(fileName: string): string {
  const label = fileName
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
  return label || 'file';
}

/** `[label]`, the text a file's chip stands for in the prompt. */
export function fileToken(fileName: string): string {
  return `[${fileTokenLabel(fileName)}]`;
}

/** The label inside a `[label]` token. */
export function labelOfFileToken(token: string): string {
  return token.slice(1, -1);
}

export function fileLabelSet(files: readonly InlineFile[]): Set<string> {
  return new Set(files.map((file) => fileTokenLabel(file.fileName)));
}

/** How many tokens of each attached label the text holds. */
export function countFileTokens(
  text: string,
  fileLabels: ReadonlySet<string>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const seg of tokenizeRichPlainText(text, { fileLabels })) {
    if (seg.type !== 'file') continue;
    const label = labelOfFileToken(seg.text);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
}

/** `photo (2).png` for the second `photo.png`. */
function numberedName(fileName: string, n: number): string {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return `${fileName} (${n})`;
  return `${fileName.slice(0, dot)} (${n})${fileName.slice(dot)}`;
}

/**
 * Gives each newly attached file a label no other attached file has, so its
 * token names exactly one file (two pasted screenshots are both
 * `pasted-image.png`). Files already in `knownPaths` keep their names, since
 * their tokens are already in the text. Returns the same array when nothing
 * had to be renamed.
 */
export function withUniqueFileLabels<T extends InlineFile>(
  files: readonly T[],
  knownPaths: ReadonlySet<string>
): readonly T[] {
  const taken = new Set(
    files
      .filter((file) => knownPaths.has(file.filePath))
      .map((file) => fileTokenLabel(file.fileName))
  );
  let renamed = false;
  const next = files.map((file) => {
    if (knownPaths.has(file.filePath)) return file;
    let fileName = file.fileName;
    for (let n = 2; taken.has(fileTokenLabel(fileName)); n++) {
      fileName = numberedName(file.fileName, n);
    }
    taken.add(fileTokenLabel(fileName));
    if (fileName === file.fileName) return file;
    renamed = true;
    return { ...file, fileName };
  });
  return renamed ? next : files;
}

/**
 * Inserts the tokens of `fileNames` at `offset`, space-separated from the
 * text around them, and returns the new text and the offset just past the
 * inserted tokens (and the space after them).
 */
export function insertFileTokens(
  text: string,
  offset: number,
  fileNames: readonly string[]
): { text: string; caret: number } {
  if (fileNames.length === 0) return { text, caret: offset };
  const at = Math.max(0, Math.min(offset, text.length));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const tokens = fileNames.map(fileToken).join(' ');
  const trail = /^\s/.test(after) ? '' : ' ';
  const inserted = `${lead}${tokens}${trail}`;
  return {
    text: `${before}${inserted}${after}`,
    caret: before.length + inserted.length,
  };
}

/**
 * Removes every token of the given labels, with the single space that
 * separated each one from the text before it, so no double spaces remain.
 */
export function removeFileTokens(
  text: string,
  labels: ReadonlySet<string>
): string {
  if (labels.size === 0) return text;
  let out = '';
  let removedAny = false;
  for (const seg of tokenizeRichPlainText(text, { fileLabels: labels })) {
    if (seg.type === 'file') {
      removedAny = true;
      if (out.endsWith(' ')) out = out.slice(0, -1);
      continue;
    }
    // A token that started the text leaves the space after it behind.
    out +=
      out.length === 0 && removedAny ? seg.text.replace(/^ /, '') : seg.text;
  }
  return removedAny ? out : text;
}
