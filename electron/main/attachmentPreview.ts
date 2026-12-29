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

import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  authorizeRevealableLocalNode,
  type AuthorizedLocalNode,
} from './localPathActions';

/** IPC channel for the composer's inline attachment chips. */
export const ATTACHMENT_PREVIEW_CHANNEL = 'get-attachment-preview';

/** Longest edge of a composer thumbnail, in device pixels (2x the chip). */
export const ATTACHMENT_THUMBNAIL_EDGE_PX = 128;

/**
 * Longest edge of a sent message's thumbnail, in device pixels: 2x its
 * widest frame (160px), so it stays sharp on a Retina display.
 */
export const ATTACHMENT_MESSAGE_THUMBNAIL_EDGE_PX = 320;

/** Which thumbnail the renderer asks for: a composer chip or a sent message. */
export type AttachmentThumbnailSize = 'chip' | 'message';

/** The thumbnail edge for a renderer request; anything unknown is a chip. */
export function attachmentThumbnailEdge(options: unknown): number {
  const size =
    options && typeof options === 'object'
      ? (options as { size?: unknown }).size
      : undefined;
  return size === 'message'
    ? ATTACHMENT_MESSAGE_THUMBNAIL_EDGE_PX
    : ATTACHMENT_THUMBNAIL_EDGE_PX;
}

/** Larger images are not decoded for a thumbnail; the chip shows an icon. */
export const ATTACHMENT_THUMBNAIL_MAX_BYTES = 25 * 1024 * 1024;

const THUMBNAIL_EXTENSIONS = new Set([
  '.bmp',
  '.gif',
  '.heic',
  '.heif',
  '.jpeg',
  '.jpg',
  '.png',
  '.tif',
  '.tiff',
  '.webp',
]);

export type AttachmentPreviewResult =
  | { success: true; kind: 'file' | 'directory'; thumbnail?: string }
  | { success: false };

/** The parts of Electron's NativeImage a thumbnail needs. */
export interface ThumbnailImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number }): ThumbnailImage;
  toDataURL(): string;
}

export interface ThumbnailImageFactory {
  createFromPath(filePath: string): ThumbnailImage;
  /** macOS and Windows only: the system's own preview, which reads more formats. */
  createThumbnailFromPath?(
    filePath: string,
    size: { width: number; height: number }
  ): Promise<ThumbnailImage>;
}

function fitWithin(image: ThumbnailImage, edge: number): ThumbnailImage {
  const { width, height } = image.getSize();
  if (width <= edge && height <= edge) return image;
  return width >= height
    ? image.resize({ width: edge })
    : image.resize({ height: edge });
}

/**
 * A small PNG/JPEG data URL of an image file, or undefined when the file is
 * not an image this platform can decode. Only a downscaled render leaves the
 * main process, never the file's own bytes.
 */
export async function attachmentThumbnailDataUrl(
  filePath: string,
  images: ThumbnailImageFactory,
  platform: NodeJS.Platform = process.platform,
  edge: number = ATTACHMENT_THUMBNAIL_EDGE_PX
): Promise<string | undefined> {
  if (!THUMBNAIL_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    return undefined;
  }
  const stats = await fsp.stat(filePath).catch(() => null);
  if (!stats?.isFile() || stats.size > ATTACHMENT_THUMBNAIL_MAX_BYTES) {
    return undefined;
  }

  if (
    images.createThumbnailFromPath &&
    (platform === 'darwin' || platform === 'win32')
  ) {
    try {
      const thumbnail = await images.createThumbnailFromPath(filePath, {
        width: edge,
        height: edge,
      });
      if (!thumbnail.isEmpty()) return fitWithin(thumbnail, edge).toDataURL();
    } catch {
      // Fall back to decoding PNG and JPEG directly.
    }
  }

  try {
    const image = images.createFromPath(filePath);
    if (image.isEmpty()) return undefined;
    return fitWithin(image, edge).toDataURL();
  } catch {
    return undefined;
  }
}

/**
 * Kind and thumbnail of a chat attachment. Only paths the renderer may already
 * reveal are described: files inside an active Space, and exact paths the user
 * picked, dropped or pasted into the composer this session.
 */
export async function describeAttachment(
  filePath: unknown,
  workspaceRoots: Iterable<string>,
  userSelectedPaths: ReadonlySet<string>,
  images: ThumbnailImageFactory,
  platform: NodeJS.Platform = process.platform,
  edge: number = ATTACHMENT_THUMBNAIL_EDGE_PX
): Promise<AttachmentPreviewResult> {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return { success: false };
  }
  const node = await authorizeRevealableLocalNode(
    filePath,
    workspaceRoots,
    userSelectedPaths
  );
  if (!node.success) return { success: false };
  return describeAuthorizedAttachment(node, images, platform, edge);
}

async function describeAuthorizedAttachment(
  node: AuthorizedLocalNode,
  images: ThumbnailImageFactory,
  platform: NodeJS.Platform,
  edge: number
): Promise<AttachmentPreviewResult> {
  if (node.kind === 'directory') return { success: true, kind: 'directory' };
  const thumbnail = await attachmentThumbnailDataUrl(
    node.path,
    images,
    platform,
    edge
  );
  return thumbnail
    ? { success: true, kind: 'file', thumbnail }
    : { success: true, kind: 'file' };
}

/** IPC channel for the image viewer opened from a sent message's thumbnail. */
export const ATTACHMENT_IMAGE_CHANNEL = 'get-attachment-image';

/** Largest attachment the viewer loads; the same bound as a thumbnail. */
export const ATTACHMENT_IMAGE_MAX_BYTES = ATTACHMENT_THUMBNAIL_MAX_BYTES;

/** Image types Chromium shows from a data URL as they are. */
const VIEWABLE_IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export type AttachmentImageResult =
  { success: true; dataUrl: string } | { success: false };

/**
 * The full image of a chat attachment, for the chat's image viewer. Only the
 * paths a thumbnail may be made for are read (Space files, and exact paths
 * the user picked, dropped or pasted), only image types the renderer can
 * show, and only up to {@link ATTACHMENT_IMAGE_MAX_BYTES}. Anything else
 * fails, and the viewer keeps the thumbnail it already has.
 */
export async function readAttachmentImage(
  filePath: unknown,
  workspaceRoots: Iterable<string>,
  userSelectedPaths: ReadonlySet<string>,
  maxBytes: number = ATTACHMENT_IMAGE_MAX_BYTES
): Promise<AttachmentImageResult> {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return { success: false };
  }
  const node = await authorizeRevealableLocalNode(
    filePath,
    workspaceRoots,
    userSelectedPaths
  );
  if (!node.success || node.kind !== 'file') return { success: false };

  const mimeType = VIEWABLE_IMAGE_TYPES[path.extname(node.path).toLowerCase()];
  if (!mimeType) return { success: false };
  const stats = await fsp.stat(node.path).catch(() => null);
  if (!stats?.isFile() || stats.size > maxBytes) return { success: false };

  const bytes = await fsp.readFile(node.path).catch(() => null);
  if (!bytes) return { success: false };
  return {
    success: true,
    dataUrl: `data:${mimeType};base64,${bytes.toString('base64')}`,
  };
}
