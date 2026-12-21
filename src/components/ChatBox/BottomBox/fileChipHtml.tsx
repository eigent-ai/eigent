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

import { DsIcon } from '@/components/ui/ds-icon';
import type { InlineFileKind } from '@/lib/inlineFileTokens';
import { labelOfFileToken } from '@/lib/inlineFileTokens';
import { escapeHtml } from '@/lib/richText';
import { FileText, Folder, Image, X, type LucideIcon } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';

/** What a file chip in the composer shows for one attached file. */
export interface InlineFileChipView {
  kind: InlineFileKind;
  /** Small preview of an image file, when one could be made. */
  thumbnailUrl?: string;
}

/**
 * The composer's text is a contenteditable whose HTML is rebuilt from its
 * plain value, so chips are HTML strings. Icons still come from `DsIcon`,
 * rendered once to markup, so they keep the design system's compact recipe.
 */
const iconMarkup = new Map<LucideIcon, string>();
function compactIconHtml(icon: LucideIcon): string {
  let html = iconMarkup.get(icon);
  if (html === undefined) {
    html = renderToStaticMarkup(<DsIcon icon={icon} recipe="main-compact" />);
    iconMarkup.set(icon, html);
  }
  return html;
}

const KIND_ICON: Record<InlineFileKind, LucideIcon> = {
  file: FileText,
  folder: Folder,
  image: Image,
};

/**
 * The chip's text content is the token itself (`[name]`), visually hidden or
 * shown as the name, so the editor's plain value and caret offsets match the
 * text. The remove button holds only an icon, which adds no text.
 */
function removeButtonHtml(
  label: string,
  removeLabel: string,
  className: string
): string {
  return `<button type="button" tabindex="-1" data-rich-file-remove="${escapeHtml(
    label
  )}" aria-label="${escapeHtml(`${removeLabel}: ${label}`)}" title="${escapeHtml(
    removeLabel
  )}" class="${className}">${compactIconHtml(X)}</button>`;
}

/** HTML for the chip of one `[label]` token in the composer. */
export function renderFileChipHtml(
  token: string,
  view: InlineFileChipView,
  removeLabel: string
): string {
  const label = labelOfFileToken(token);
  const safeLabel = escapeHtml(label);

  if (view.kind === 'image' && view.thumbnailUrl) {
    return (
      `<span data-rich-file="1" data-rich-file-kind="image" contenteditable="false" title="${safeLabel}" ` +
      `class="group/file relative mx-px inline-flex align-middle">` +
      `<img src="${escapeHtml(view.thumbnailUrl)}" alt="" aria-hidden="true" draggable="false" ` +
      `class="block h-ds-40 w-auto max-w-ds-64 min-w-ds-24 rounded-ds-media border border-x border-y border-ds-hairline-subtle-default object-cover" />` +
      `<span class="sr-only">${escapeHtml(token)}</span>` +
      removeButtonHtml(
        label,
        removeLabel,
        'absolute top-1/2 left-1/2 hidden size-ds-control-xs -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-ds-full bg-ds-neutral-default-default text-ds-ink-default-default shadow-ds-elevation-control group-hover/file:flex hover:bg-ds-neutral-default-hover'
      ) +
      `</span>`
    );
  }

  const kind: InlineFileKind = view.kind;
  return (
    `<span data-rich-file="1" data-rich-file-kind="${kind}" contenteditable="false" title="${safeLabel}" ` +
    `class="group/file mx-px inline-flex h-ds-control-xs max-w-48 items-center rounded-ds-compact-control bg-ds-neutral-default-default pr-ds-6 align-baseline !text-ds-text-base !font-normal text-ds-ink-default-default">` +
    `<span class="relative flex size-ds-control-xs shrink-0 items-center justify-center text-ds-ink-muted-default">` +
    `<span class="flex group-hover/file:invisible">${compactIconHtml(KIND_ICON[kind])}</span>` +
    removeButtonHtml(
      label,
      removeLabel,
      'absolute inset-0 hidden cursor-pointer items-center justify-center rounded-ds-compact-control text-ds-ink-muted-default group-hover/file:flex hover:bg-ds-neutral-default-hover hover:text-ds-ink-default-default'
    ) +
    `</span>` +
    // The name is the chip's baseline item, so it sits on the line's baseline.
    `<span class="sr-only">[</span><span class="min-w-0 self-baseline truncate py-ds-2">${safeLabel}</span><span class="sr-only">]</span>` +
    `</span>`
  );
}
