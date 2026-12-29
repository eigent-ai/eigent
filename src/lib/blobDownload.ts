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

/**
 * Save a blob through the browser's download flow. On the desktop host the
 * download goes through Electron, which asks where to save the file.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

/**
 * Fetch an image the renderer can already load (a `localfile:`, `data:`,
 * `blob:` or web URL) and save a copy of it under `filename`.
 */
export async function downloadImageSource(
  src: string,
  filename: string
): Promise<void> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
  triggerBlobDownload(await response.blob(), filename || 'image');
}

async function pngBlobOf(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is not available');
    context.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (png) => (png ? resolve(png) : reject(new Error('PNG encode failed'))),
        'image/png'
      )
    );
  } finally {
    bitmap.close();
  }
}

/**
 * Put an image on the clipboard. Chromium accepts only PNG for images, so
 * other formats are re-encoded first.
 */
export async function copyImageSource(src: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Image clipboard is not available');
  }
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
  const png = await pngBlobOf(await response.blob());
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}
