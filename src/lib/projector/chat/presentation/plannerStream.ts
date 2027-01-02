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

import type { ChatProjectionNode } from '../types';

/**
 * The Workforce planner streams its raw output while it splits a request: its
 * own notes, then the subtasks in CAMEL's `<tasks><task>…</task></tasks>`
 * envelope. The plan event that follows carries the same subtasks as data.
 */
export function isPlannerStreamNode(node: ChatProjectionNode): boolean {
  return (
    node.kind === 'activity' &&
    node.activityType === 'work_log' &&
    (node.legacyStep === 'decompose_text' ||
      node.semantic?.provenance?.source === 'legacy.decompose_text')
  );
}

const ENVELOPE_TAGS = /\s*<\/?tasks?(?:\s[^>]*)?>\s*/gi;
/** A tag that is still arriving, such as `</tas`. */
const PARTIAL_ENVELOPE_TAG = /<\/?(?:t(?:a(?:s(?:ks?)?)?)?)?$/i;

/** The planner's words without the envelope around the subtasks. */
export function plannerStreamText(stream: string): string {
  const text = stream
    .replace(ENVELOPE_TAGS, '\n\n')
    .replace(PARTIAL_ENVELOPE_TAG, '');
  // Without tags the stream stays exact, including its outer whitespace.
  return text === stream ? stream : text.replace(/\n{3,}/g, '\n\n').trim();
}

const XML_ENTITY = /&(?:(amp|lt|gt|quot|apos)|#(\d+)|#[xX]([0-9a-fA-F]+));/g;
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};
/** Escaped XML text has no `<`, and every `&` starts an escape. */
const BARE_CHARACTER = /<|&(?!(?:amp|lt|gt|quot|apos|#\d+|#[xX][0-9a-fA-F]+);)/;
/** An escape or a closing tag that is still arriving, such as `&am` or `</ta`. */
const ARRIVING_TAIL = /(?:&#?[0-9a-zA-Z]*|<\/?[a-zA-Z]*)$/;

/**
 * Decode the XML escapes the planner writes inside `<task>` (`&amp;` and
 * friends), as the backend does when it parses the plan. Only XML's own
 * escapes, in one pass, so `&copy=2` in a URL and `&amp;lt;` stay as meant.
 * Text that also holds a bare `&` or `<` was not written as escaped XML, so
 * its `&amp;` is meant as written and it is left alone. `arriving` is for
 * text still streaming in, whose end can be half an escape or a tag.
 */
export function decodePlannerText(
  text: string,
  { arriving = false }: { arriving?: boolean } = {}
): string {
  if (!text.includes('&')) return text;
  const settled = arriving ? text.replace(ARRIVING_TAIL, '') : text;
  if (BARE_CHARACTER.test(settled)) return text;
  return text.replace(
    XML_ENTITY,
    (entity, name?: string, decimal?: string, hex?: string) => {
      if (name) return NAMED_ENTITIES[name];
      const codePoint = decimal ? Number(decimal) : parseInt(hex ?? '', 16);
      const isCharacter =
        codePoint > 0 &&
        codePoint <= 0x10ffff &&
        !(codePoint >= 0xd800 && codePoint <= 0xdfff);
      return isCharacter ? String.fromCodePoint(codePoint) : entity;
    }
  );
}

const TASK_TAG = /<(\/?)task(?:\s[^>]*)?>/gi;

/**
 * The planner stream as the trajectory shows it: each subtask's text decoded
 * like the plan card's, then the envelope taken off. The planner's own notes
 * around the subtasks are plain text and stay as written.
 */
export function plannerStreamDisplayText(stream: string): string {
  if (!stream.includes('&')) return plannerStreamText(stream);
  let decoded = '';
  let inTask = false;
  let last = 0;
  for (const tag of stream.matchAll(TASK_TAG)) {
    const piece = stream.slice(last, tag.index);
    decoded += inTask ? decodePlannerText(piece) : piece;
    decoded += tag[0];
    inTask = tag[1] !== '/';
    last = tag.index + tag[0].length;
  }
  const tail = stream.slice(last);
  decoded += inTask ? decodePlannerText(tail, { arriving: true }) : tail;
  return plannerStreamText(decoded);
}
