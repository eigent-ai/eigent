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

import { DS_FOCUS_RING } from '@/components/ui/semanticProps';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';

/**
 * Thumbnail sizes (registered `media-frames` exception): `attachment` sits in
 * a sent message above its text; `result` is an image an answer
 * points to, large enough to read before opening it.
 */
const THUMBNAIL_SIZE_CLASSES = {
  attachment: {
    button: 'h-ds-64',
    image: 'h-full min-w-ds-40 max-w-40 object-cover',
  },
  result: {
    button: 'max-w-[min(100%,20rem)]',
    image: 'h-auto max-h-60 min-h-ds-48 min-w-ds-48 max-w-full object-contain',
  },
} as const;

export type ChatImageThumbnailSize = keyof typeof THUMBNAIL_SIZE_CLASSES;

/**
 * A chat image as a button: it shows the picture and opens it in the image
 * viewer. A thumbnail that cannot load tells its owner through `onError`, so
 * the owner can fall back to a name chip or drop it.
 */
export function ChatImageThumbnail({
  src,
  name,
  size,
  onOpen,
  onError,
  className,
}: {
  src: string;
  name: string;
  size: ChatImageThumbnailSize;
  onOpen: () => void;
  onError?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      title={name}
      aria-label={t('chat.image-open', { name })}
      data-chat-image-thumbnail={size}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      className={cn(
        'relative block shrink-0 cursor-zoom-in overflow-hidden rounded-ds-media border border-x border-y border-solid border-ds-hairline-subtle-default bg-ds-neutral-default-default p-0 transition-opacity hover:opacity-90',
        DS_FOCUS_RING,
        THUMBNAIL_SIZE_CLASSES[size].button,
        className
      )}
    >
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        onError={onError}
        className={cn('block w-auto', THUMBNAIL_SIZE_CLASSES[size].image)}
      />
    </button>
  );
}
