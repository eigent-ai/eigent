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
  CONNECTOR_CHIP_ICON_CLASSES,
  connectorChipIconUrl,
  connectorChipLabel,
} from '@/lib/connectorChipIcon';

/**
 * Shared by `RichChatInput` and `UserMessageRichContent` (URLs, #skills,
 * @connectors). `file` segments are `[name]` tokens of attached files; they
 * are only recognized when the caller passes the attached files' labels.
 */
export type RichSegment = {
  type: 'text' | 'url' | 'skill' | 'connector' | 'file';
  text: string;
};

export interface RichTokenizeOptions {
  /**
   * Labels of the files attached to the draft. `[label]` becomes a `file`
   * segment only for these, so ordinary bracketed text stays text.
   */
  fileLabels?: ReadonlySet<string>;
}

/** Chip styling shared by the input HTML and the message-body renderer. */
export const RICH_CONNECTOR_STYLE_CLASSES =
  'text-ds-text-information-default-default bg-ds-neutral-default-default';

/**
 * Inline tag geometry shared by editable and rendered chat text.
 *
 * Tags deliberately keep the surrounding 13px / 20px body rhythm. Important
 * typography utilities prevent contenteditable and button defaults from
 * shifting the label, while zero vertical padding keeps the baseline aligned
 * with adjacent text.
 */
export const RICH_TAG_BASE_STYLE_CLASSES =
  'inline rounded px-0.5 align-baseline !text-ds-text-base !font-normal';

/** `@token` inserted into the input for a connector; spaces collapse to `_`. */
export function connectorNameToToken(name: string): string {
  const slug = name
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '');
  return `@${slug || 'connector'}`;
}

/** Hash-stable palette: semantic “other” tones (not default body text). Shared by input + message body. */
export const RICH_SKILL_STYLE_CLASSES = [
  'text-ds-text-success-default-default bg-ds-neutral-default-default',
  'text-ds-text-warning-default-default bg-ds-neutral-default-default',
  'text-ds-text-terminal-default-default bg-ds-neutral-default-default',
  'text-ds-text-document-default-default bg-ds-neutral-default-default',
] as const;

export function hashSkillLabel(label: string): number {
  let h = 0;
  for (let i = 0; i < label.length; i++) {
    h = (h << 5) - h + label.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

/** Strip trailing punctuation often typed after pasted URLs. */
export function trimUrlTail(raw: string): string {
  return raw.replace(/[`'".,;:!?)\]]+$/g, '');
}

const URL_AT_START = /^(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/i;
const SKILL_AT_START = /^#([a-zA-Z0-9_-]+)/;
const CONNECTOR_AT_START = /^@([A-Za-z0-9_-]+)/;
const FILE_AT_START = /^\[([^[\]\n]+)\]/;

/** The `[label]` file token at the start of `slice`, when it names a known file. */
function fileTokenAtStart(
  slice: string,
  fileLabels: ReadonlySet<string> | undefined
): string | null {
  if (!fileLabels?.size || slice[0] !== '[') return null;
  const match = slice.match(FILE_AT_START);
  return match && fileLabels.has(match[1]) ? match[0] : null;
}

/** True when `@` here begins a connector token rather than an email tail (`me@host`). */
function isConnectorStart(text: string, at: number): boolean {
  const prev = text[at - 1];
  if (prev && /[A-Za-z0-9_]/.test(prev)) return false;
  return CONNECTOR_AT_START.test(text.slice(at));
}

/** Plain-text tokenizer: URLs, #skill, @connector and `[file]` tokens. */
export function tokenizeRichPlainText(
  text: string,
  options: RichTokenizeOptions = {}
): RichSegment[] {
  const { fileLabels } = options;
  const out: RichSegment[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const slice = text.slice(i);
    const urlMatch = slice.match(URL_AT_START);
    if (urlMatch) {
      const full = urlMatch[0];
      const trimmed = trimUrlTail(full);
      if (trimmed.length > 0) {
        out.push({ type: 'url', text: trimmed });
        if (full.length > trimmed.length) {
          out.push({ type: 'text', text: full.slice(trimmed.length) });
        }
        i += full.length;
        continue;
      }
    }

    const fileToken = fileTokenAtStart(slice, fileLabels);
    if (fileToken) {
      out.push({ type: 'file', text: fileToken });
      i += fileToken.length;
      continue;
    }

    if (slice[0] === '#') {
      const skillMatch = slice.match(SKILL_AT_START);
      if (skillMatch) {
        out.push({ type: 'skill', text: skillMatch[0] });
        i += skillMatch[0].length;
        continue;
      }
    }

    if (slice[0] === '@' && isConnectorStart(text, i)) {
      const connMatch = slice.match(CONNECTOR_AT_START);
      if (connMatch) {
        out.push({ type: 'connector', text: connMatch[0] });
        i += connMatch[0].length;
        continue;
      }
    }

    let j = i + 1;
    while (j < len) {
      const tail = text.slice(j);
      if (URL_AT_START.test(tail)) break;
      if (text[j] === '#' && SKILL_AT_START.test(tail)) break;
      if (text[j] === '@' && isConnectorStart(text, j)) break;
      if (text[j] === '[' && fileTokenAtStart(tail, fileLabels)) break;
      j++;
    }
    out.push({ type: 'text', text: text.slice(i, j) });
    i = j;
  }

  return out;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function httpUrlOrNull(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
  } catch {
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    if (/^www\./i.test(trimmed)) {
      return `https://${trimmed}`;
    }
    return null;
  }
}

export interface RichHtmlOptions {
  /**
   * HTML for one `[label]` file token. Its text content must equal the token
   * exactly, so the editor's plain value and caret offsets stay aligned.
   * Without it, file tokens render as plain text.
   */
  renderFileChip?: (token: string) => string;
}

export function segmentsToHtml(
  segments: RichSegment[],
  options: RichHtmlOptions = {}
): string {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.type === 'file') {
      parts.push(
        options.renderFileChip
          ? options.renderFileChip(seg.text)
          : escapeHtml(seg.text)
      );
    } else if (seg.type === 'text') {
      parts.push(escapeHtml(seg.text).replace(/\n/g, '<br />'));
    } else if (seg.type === 'url') {
      const href = httpUrlOrNull(seg.text);
      const safe = escapeHtml(seg.text);
      if (href) {
        parts.push(
          `<a href="${escapeHtml(href)}" data-rich-url="1" class="text-ds-text-information-default-default underline underline-offset-2 decoration-ds-border-information-default-default">${safe}</a>`
        );
      } else {
        parts.push(safe);
      }
    } else if (seg.type === 'connector') {
      // The `@` stays in the text (visually hidden) so the plain value and
      // caret offsets still match the token; the logo stands in for it.
      parts.push(
        `<span data-rich-connector="1" contenteditable="false" class="${RICH_TAG_BASE_STYLE_CLASSES} ${RICH_CONNECTOR_STYLE_CLASSES}"><img src="${escapeHtml(
          connectorChipIconUrl(seg.text)
        )}" alt="" aria-hidden="true" draggable="false" class="${CONNECTOR_CHIP_ICON_CLASSES}" /><span class="sr-only">@</span>${escapeHtml(
          connectorChipLabel(seg.text)
        )}</span>`
      );
    } else {
      const idx = hashSkillLabel(seg.text) % RICH_SKILL_STYLE_CLASSES.length;
      const cls = RICH_SKILL_STYLE_CLASSES[idx];
      parts.push(
        `<span data-rich-skill="1" contenteditable="false" class="${RICH_TAG_BASE_STYLE_CLASSES} ${cls}">${escapeHtml(seg.text)}</span>`
      );
    }
  }
  return parts.join('');
}

/** Skill name from `{{...}}` tags — safe for IPC when it matches this pattern. */
export const SAFE_SKILL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

export function isSafeSkillFolderName(name: string): boolean {
  return SAFE_SKILL_NAME_PATTERN.test(name);
}
