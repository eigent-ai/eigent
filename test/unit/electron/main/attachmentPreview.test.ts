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
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENT_MESSAGE_THUMBNAIL_EDGE_PX,
  ATTACHMENT_THUMBNAIL_EDGE_PX,
  ATTACHMENT_THUMBNAIL_MAX_BYTES,
  attachmentThumbnailDataUrl,
  attachmentThumbnailEdge,
  describeAttachment,
  readAttachmentImage,
  type ThumbnailImage,
  type ThumbnailImageFactory,
} from '../../../../electron/main/attachmentPreview';

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await fsp.realpath(
    await fsp.mkdtemp(path.join(os.tmpdir(), 'eigent-attachment-preview-'))
  );
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => fsp.rm(directory, { recursive: true, force: true }))
  );
});

function fakeImage(width: number, height: number): ThumbnailImage {
  return {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    resize: vi.fn(({ width: w, height: h }) =>
      fakeImage(
        w ?? Math.round((width * (h ?? height)) / height),
        h ?? Math.round((height * (w ?? width)) / width)
      )
    ),
    toDataURL: () => `data:image/png;base64,${width}x${height}`,
  };
}

function imageFactory(
  image: ThumbnailImage = fakeImage(1600, 1200)
): ThumbnailImageFactory & {
  createFromPath: ReturnType<typeof vi.fn>;
} {
  return { createFromPath: vi.fn(() => image) };
}

describe('attachment thumbnails', () => {
  it('downscales an image to the thumbnail edge', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'lamp.JPG');
    await fsp.writeFile(file, 'jpeg bytes');

    const url = await attachmentThumbnailDataUrl(file, imageFactory(), 'linux');

    expect(url).toBe(
      `data:image/png;base64,${ATTACHMENT_THUMBNAIL_EDGE_PX}x96`
    );
  });

  it('makes the larger thumbnail a sent message asks for', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'lamp.png');
    await fsp.writeFile(file, 'png bytes');

    expect(attachmentThumbnailEdge({ size: 'message' })).toBe(
      ATTACHMENT_MESSAGE_THUMBNAIL_EDGE_PX
    );
    for (const options of [undefined, null, 'message', { size: 'huge' }]) {
      expect(attachmentThumbnailEdge(options)).toBe(
        ATTACHMENT_THUMBNAIL_EDGE_PX
      );
    }
    await expect(
      describeAttachment(
        file,
        [dir],
        new Set(),
        imageFactory(),
        'linux',
        attachmentThumbnailEdge({ size: 'message' })
      )
    ).resolves.toEqual({
      success: true,
      kind: 'file',
      thumbnail: `data:image/png;base64,${ATTACHMENT_MESSAGE_THUMBNAIL_EDGE_PX}x240`,
    });
  });

  it('prefers the system thumbnail on macOS and Windows', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'photo.heic');
    await fsp.writeFile(file, 'heic bytes');
    const images = {
      ...imageFactory(),
      createThumbnailFromPath: vi.fn(async () => fakeImage(96, 128)),
    };

    const url = await attachmentThumbnailDataUrl(file, images, 'darwin');

    expect(url).toBe('data:image/png;base64,96x128');
    expect(images.createThumbnailFromPath).toHaveBeenCalledWith(file, {
      width: ATTACHMENT_THUMBNAIL_EDGE_PX,
      height: ATTACHMENT_THUMBNAIL_EDGE_PX,
    });
    expect(images.createFromPath).not.toHaveBeenCalled();
  });

  it('makes no thumbnail for other files, undecodable or oversized images', async () => {
    const dir = await temporaryDirectory();
    const pdf = path.join(dir, 'brief.pdf');
    const broken = path.join(dir, 'broken.png');
    const huge = path.join(dir, 'huge.png');
    await fsp.writeFile(pdf, 'pdf');
    await fsp.writeFile(broken, 'not a png');
    await fsp.writeFile(huge, '');
    await fsp.truncate(huge, ATTACHMENT_THUMBNAIL_MAX_BYTES + 1);

    const images = imageFactory();
    expect(await attachmentThumbnailDataUrl(pdf, images, 'linux')).toBe(
      undefined
    );
    expect(await attachmentThumbnailDataUrl(huge, images, 'linux')).toBe(
      undefined
    );
    expect(images.createFromPath).not.toHaveBeenCalled();
    expect(
      await attachmentThumbnailDataUrl(
        broken,
        imageFactory(fakeImage(0, 0)),
        'linux'
      )
    ).toBe(undefined);
  });
});

describe('describeAttachment', () => {
  it('reports a folder the user picked', async () => {
    const dir = await temporaryDirectory();
    const folder = path.join(dir, 'references');
    await fsp.mkdir(folder);

    await expect(
      describeAttachment(folder, [], new Set([folder]), imageFactory())
    ).resolves.toEqual({ success: true, kind: 'directory' });
  });

  it('describes a Space file with its thumbnail', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'shot.png');
    await fsp.writeFile(file, 'png');

    await expect(
      describeAttachment(file, [dir], new Set(), imageFactory(), 'linux')
    ).resolves.toEqual({
      success: true,
      kind: 'file',
      thumbnail: `data:image/png;base64,${ATTACHMENT_THUMBNAIL_EDGE_PX}x96`,
    });
  });

  it('refuses a path that is neither in a Space nor chosen by the user', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'secret.png');
    await fsp.writeFile(file, 'png');
    const images = imageFactory();

    await expect(
      describeAttachment(file, [], new Set(), images)
    ).resolves.toEqual({ success: false });
    await expect(
      describeAttachment(42, [dir], new Set(), images)
    ).resolves.toEqual({ success: false });
    expect(images.createFromPath).not.toHaveBeenCalled();
  });
});

describe('readAttachmentImage', () => {
  it('returns the full image of a file the user picked', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'pasted-chart.png');
    await fsp.writeFile(file, 'png bytes');

    await expect(
      readAttachmentImage(file, [], new Set([file]))
    ).resolves.toEqual({
      success: true,
      dataUrl: `data:image/png;base64,${Buffer.from('png bytes').toString('base64')}`,
    });
  });

  it('reads a Space image with its own type', async () => {
    const dir = await temporaryDirectory();
    const file = path.join(dir, 'photo.JPEG');
    await fsp.writeFile(file, 'jpeg');

    const result = await readAttachmentImage(file, [dir], new Set());
    expect(result.success && result.dataUrl).toMatch(/^data:image\/jpeg;/);
  });

  it('refuses ungranted paths, folders, non-images and oversized files', async () => {
    const dir = await temporaryDirectory();
    const secret = path.join(dir, 'secret.png');
    const pdf = path.join(dir, 'brief.pdf');
    const heic = path.join(dir, 'photo.heic');
    const big = path.join(dir, 'big.png');
    const folder = path.join(dir, 'images.png');
    await fsp.writeFile(secret, 'png');
    await fsp.writeFile(pdf, 'pdf');
    await fsp.writeFile(heic, 'heic');
    await fsp.writeFile(big, '0123456789');
    await fsp.mkdir(folder);
    const picked = new Set([pdf, heic, big, folder]);

    for (const target of [secret, pdf, heic, folder, 42, '']) {
      await expect(readAttachmentImage(target, [], picked)).resolves.toEqual({
        success: false,
      });
    }
    await expect(readAttachmentImage(big, [], picked, 4)).resolves.toEqual({
      success: false,
    });
  });
});
