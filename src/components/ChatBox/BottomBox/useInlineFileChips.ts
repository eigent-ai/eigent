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
  fileTokenLabel,
  isImageFileName,
  type InlineFile,
} from '@/lib/inlineFileTokens';
import { useEffect, useMemo, useState } from 'react';
import type { InlineFileChipView } from './fileChipHtml';

type AttachmentPreview =
  | { success: true; kind: 'file' | 'directory'; thumbnail?: string }
  | { success: false };

type GetAttachmentPreview = (filePath: string) => Promise<AttachmentPreview>;

type PreviewEntry =
  | { status: 'pending' }
  | { status: 'done'; kind?: 'file' | 'directory'; thumbnailUrl?: string };

/**
 * Previews by file path, shared by every composer. Bounded, oldest first out:
 * a thumbnail is a ~10 KB data URL.
 */
const previewCache = new Map<string, PreviewEntry>();
const PREVIEW_CACHE_LIMIT = 200;

function rememberPreview(filePath: string, entry: PreviewEntry) {
  previewCache.delete(filePath);
  previewCache.set(filePath, entry);
  while (previewCache.size > PREVIEW_CACHE_LIMIT) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
}

/** Mounted composers, told when a preview arrives. */
const previewListeners = new Set<() => void>();

function settlePreview(filePath: string, entry: PreviewEntry) {
  rememberPreview(filePath, entry);
  previewListeners.forEach((listener) => listener());
}

function viewFor(file: InlineFile): InlineFileChipView {
  const entry = previewCache.get(file.filePath);
  const done = entry?.status === 'done' ? entry : undefined;
  if (done?.kind === 'directory') return { kind: 'folder' };
  if (!isImageFileName(file.fileName)) return { kind: 'file' };
  return { kind: 'image', thumbnailUrl: done?.thumbnailUrl };
}

/**
 * How each attached file shows inline in the composer, by the label in its
 * `[label]` token: a thumbnail for an image, a folder icon for a folder,
 * otherwise a file icon. On desktop the main process reports folders and
 * makes image thumbnails; elsewhere the file name's extension decides.
 *
 * The map keeps its identity until a file, a name or a preview changes, so
 * owners that rebuild `files` on every render do not re-render the text.
 */
export function useInlineFileChips(
  files: readonly InlineFile[]
): ReadonlyMap<string, InlineFileChipView> {
  const host = useHost();
  const getAttachmentPreview: GetAttachmentPreview | undefined =
    host?.electronAPI?.getAttachmentPreview;
  const [version, setVersion] = useState(0);
  const pathsKey = files.map((file) => file.filePath).join('\n');

  useEffect(() => {
    const listener = () => setVersion((v) => v + 1);
    previewListeners.add(listener);
    return () => {
      previewListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!getAttachmentPreview || !pathsKey) return;
    for (const filePath of pathsKey.split('\n')) {
      if (previewCache.has(filePath)) continue;
      rememberPreview(filePath, { status: 'pending' });
      getAttachmentPreview(filePath)
        .then((result) =>
          settlePreview(
            filePath,
            result.success
              ? {
                  status: 'done',
                  kind: result.kind,
                  thumbnailUrl: result.thumbnail,
                }
              : { status: 'done' }
          )
        )
        .catch(() => settlePreview(filePath, { status: 'done' }));
    }
  }, [getAttachmentPreview, pathsKey]);

  const namesKey = files
    .map((file) => `${file.filePath}\u0000${file.fileName}`)
    .join('\n');
  return useMemo(() => {
    const chips = new Map<string, InlineFileChipView>();
    if (!namesKey) return chips;
    for (const line of namesKey.split('\n')) {
      const [filePath, fileName] = line.split('\u0000');
      const label = fileTokenLabel(fileName);
      if (!chips.has(label)) {
        chips.set(label, viewFor({ filePath, fileName }));
      }
    }
    return chips;
    // `version` re-reads the cache after a preview arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namesKey, version]);
}
