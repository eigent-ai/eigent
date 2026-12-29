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
import { useEffect, useMemo, useRef, useState } from 'react';
import type { InlineFileChipView } from './fileChipHtml';

type AttachmentPreview =
  | { success: true; kind: 'file' | 'directory'; thumbnail?: string }
  | { success: false };

type GetAttachmentPreview = (
  filePath: string,
  options?: { size?: 'chip' | 'message' }
) => Promise<AttachmentPreview>;

function viewFor(
  file: InlineFile,
  preview?: AttachmentPreview
): InlineFileChipView {
  const done = preview?.success ? preview : undefined;
  if (done?.kind === 'directory') return { kind: 'folder' };
  if (!isImageFileName(file.fileName)) return { kind: 'file' };
  return { kind: 'image', thumbnailUrl: done?.thumbnail };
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
  files: readonly InlineFile[],
  /** `message` asks for thumbnails large enough for a sent message's frame. */
  thumbnailSize: 'chip' | 'message' = 'chip'
): ReadonlyMap<string, InlineFileChipView> {
  const host = useHost();
  const getAttachmentPreview: GetAttachmentPreview | undefined =
    host?.electronAPI?.getAttachmentPreview;
  // A path can be overwritten between two attachments. Keep its request
  // only while it stays attached to this composer.
  const requests = useRef(new Map<string, Promise<AttachmentPreview>>());
  const [previews, setPreviews] = useState(
    () => new Map<string, AttachmentPreview>()
  );
  const pathsKey = files.map((file) => file.filePath).join('\0');

  useEffect(() => {
    const active = new Set(pathsKey ? pathsKey.split('\0') : []);
    const pending = requests.current;
    const removed = [...pending.keys()].filter((path) => !active.has(path));
    if (removed.length) {
      for (const path of removed) pending.delete(path);
      setPreviews((previous) => {
        const next = new Map(previous);
        for (const path of removed) next.delete(path);
        return next;
      });
    }
    if (!getAttachmentPreview) return;
    for (const path of active) {
      if (pending.has(path)) continue;
      const request =
        thumbnailSize === 'chip'
          ? getAttachmentPreview(path)
          : getAttachmentPreview(path, { size: thumbnailSize });
      pending.set(path, request);
      request
        .then((preview) => {
          if (pending.get(path) !== request || !preview.success) return;
          setPreviews((previous) => new Map(previous).set(path, preview));
        })
        .catch(() => {
          // A failed preview keeps the generic file icon.
        });
    }
  }, [getAttachmentPreview, pathsKey, thumbnailSize]);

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
        chips.set(
          label,
          viewFor({ filePath, fileName }, previews.get(filePath))
        );
      }
    }
    return chips;
  }, [namesKey, previews]);
}
