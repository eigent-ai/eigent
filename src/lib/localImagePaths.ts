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

import { isImageFileName } from '@/lib/inlineFileTokens';

/**
 * Agents name the files they made by absolute path ("Output file:
 * `/Users/me/eigent/space_1/merged.png`"), in a link, or in a Markdown image.
 * These helpers turn such a reference into a local path the chat can open,
 * preview, or show as a thumbnail.
 */

const WINDOWS_ABSOLUTE_PATH = /^[a-zA-Z]:[\\/]/;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;

/**
 * The absolute local path a reference points to: a `file://` URL, a POSIX
 * path from the root, or a Windows drive path. Anything else (web URLs,
 * relative paths, templates, multi-line text) is not a local path.
 */
export function absoluteLocalPath(reference: string): string | null {
  const value = reference.trim();
  if (!value || /[\r\n]/.test(value) || value.includes('${')) return null;

  if (/^file:\/\//i.test(value)) {
    let path: string;
    try {
      path = decodeURIComponent(value.replace(/^file:\/\//i, ''));
    } catch {
      return null;
    }
    // file:///C:/Users/... carries the drive after the URL's own slash.
    if (/^\/[a-zA-Z]:[\\/]/.test(path)) path = path.slice(1);
    return path.startsWith('/') || WINDOWS_ABSOLUTE_PATH.test(path)
      ? path
      : null;
  }

  // `//host/share` is a network path, not something the app previews.
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  if (WINDOWS_ABSOLUTE_PATH.test(value)) return value;
  return null;
}

/**
 * The file an answer names in inline code, such as `/Users/me/out.png`: an
 * absolute path that ends in a file extension. Commands and bare folder
 * names stay plain code.
 */
export function inlineCodeFilePath(text: string): string | null {
  const path = absoluteLocalPath(text);
  if (!path || /\s{2,}|\t/.test(path)) return null;
  return FILE_EXTENSION.test(path) ? path : null;
}

/** The last segment of a POSIX or Windows path. */
export function fileNameOfPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Whether a path names an image the chat can show as a thumbnail. */
export function isImagePath(path: string): boolean {
  return isImageFileName(fileNameOfPath(path));
}
