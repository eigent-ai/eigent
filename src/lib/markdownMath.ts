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
 * TeX math in Markdown answers.
 *
 * Models write formulas as `$…$`, `$$…$$`, `\(…\)` or `\[…\]`. Plain
 * Markdown turns `\(` into `(` and `\[` into `[`, so without this extension
 * a formula shows up as broken source text. The extension finds the formula
 * before Markdown touches it and hands it to KaTeX, which is loaded only once
 * a reply contains something that could be math.
 */

import { escapeHtml } from '@/lib/richText';
import type { MarkedExtension, Tokens } from 'marked';

/** Renders TeX to HTML. `displayMode` is true for a formula on its own line. */
export type RenderTex = (tex: string, displayMode: boolean) => string;

interface MathToken extends Tokens.Generic {
  type: 'inlineMath' | 'blockMath';
  raw: string;
  text: string;
  displayMode: boolean;
}

// Bodies stop at the first closing delimiter; a backslash always takes the
// next character with it, so `\$` and `\\` never end a formula.
const DOLLAR_DISPLAY_BODY = String.raw`((?:\\[\s\S]|[^\\$]|\$(?!\$))+?)`;
const BRACKET_BODY = String.raw`((?:\\(?!\])[\s\S]|[^\\])+?)`;
const PAREN_BODY = String.raw`((?:\\(?!\))[\s\S]|[^\\])+?)`;

/** A display formula alone on its lines, which then forms its own block. */
const BLOCK_RULES = [
  new RegExp(String.raw`^ {0,3}\$\$${DOLLAR_DISPLAY_BODY}\$\$[ \t]*(?:\n+|$)`),
  new RegExp(String.raw`^ {0,3}\\\[${BRACKET_BODY}\\\][ \t]*(?:\n+|$)`),
];

/**
 * Formulas inside a line of text. A single `$` follows Pandoc's rule so that
 * prices stay text: the opening `$` is followed by a non-space, the closing
 * `$` follows a non-space and is not followed by a digit ("$5 and $10").
 */
const INLINE_RULES: ReadonlyArray<readonly [RegExp, boolean]> = [
  [new RegExp(String.raw`^\$\$${DOLLAR_DISPLAY_BODY}\$\$`), true],
  [new RegExp(String.raw`^\\\[${BRACKET_BODY}\\\]`), true],
  [new RegExp(String.raw`^\\\(${PAREN_BODY}\\\)`), false],
  [
    new RegExp(
      String.raw`^\$(?![\s$])((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?!\d)`
    ),
    false,
  ],
];

/** The same dollar rules, unanchored, for hiding formulas from emphasis. */
const DOLLAR_MATH_ANYWHERE = new RegExp(
  String.raw`\$\$(?:\\[\s\S]|[^\\$]|\$(?!\$))+?\$\$|\$(?![\s$])(?:\\[\s\S]|[^\\$\n])+?(?<!\s)\$(?!\d)`,
  'g'
);

const BLANK_LINE = /\n[ \t]*\n/;
const BLOCK_CANDIDATE = /\n {0,3}(?:\$\$|\\\[)/g;
const INLINE_CANDIDATE = /\$|\\[([]/;

function matchBlockMath(src: string): { raw: string; tex: string } | null {
  for (const rule of BLOCK_RULES) {
    const match = rule.exec(src);
    // A blank line ends the formula, so a stray `$$` cannot swallow the
    // paragraphs after it.
    if (match && match[1].trim() && !BLANK_LINE.test(match[1])) {
      return { raw: match[0], tex: match[1] };
    }
  }
  return null;
}

function matchInlineMath(
  src: string
): { raw: string; tex: string; displayMode: boolean } | null {
  for (const [rule, displayMode] of INLINE_RULES) {
    const match = rule.exec(src);
    if (match && match[1].trim()) {
      return { raw: match[0], tex: match[1], displayMode };
    }
  }
  return null;
}

/** True when text has a delimiter that could open a formula. */
export function mayContainMath(src: string): boolean {
  return INLINE_CANDIDATE.test(src);
}

function mathHtml(
  tex: string,
  displayMode: boolean,
  block: boolean,
  renderTex: RenderTex
): string {
  const tag = block ? 'div' : 'span';
  const classes = ['markdown-math'];
  if (displayMode) {
    // Wide formulas scroll inside their own row, like tables.
    classes.push(
      block ? 'markdown-math-block' : 'markdown-math-display',
      'markdown-math-scroll',
      'scrollbar-always-visible'
    );
  }
  return `<${tag} class="${classes.join(' ')}" data-math-source="${escapeHtml(
    tex
  )}" data-math-display="${String(displayMode)}">${renderTex(
    tex,
    displayMode
  )}</${tag}>`;
}

export function markdownMathExtension(renderTex: RenderTex): MarkedExtension {
  return {
    extensions: [
      {
        name: 'blockMath',
        level: 'block',
        // Only a complete formula may end the paragraph above it; marked
        // passes the paragraph without its first character, so a match
        // always starts after a line break.
        start(src: string) {
          BLOCK_CANDIDATE.lastIndex = 0;
          for (
            let match = BLOCK_CANDIDATE.exec(src);
            match;
            match = BLOCK_CANDIDATE.exec(src)
          ) {
            const index = match.index + 1;
            if (matchBlockMath(src.slice(index))) return index;
          }
          return undefined;
        },
        tokenizer(src: string): MathToken | undefined {
          const match = matchBlockMath(src);
          if (!match) return undefined;
          return {
            type: 'blockMath',
            raw: match.raw,
            text: match.tex,
            displayMode: true,
          };
        },
        renderer(token) {
          return mathHtml(String(token.text), true, true, renderTex);
        },
      },
      {
        name: 'inlineMath',
        level: 'inline',
        start(src: string) {
          const index = src.search(INLINE_CANDIDATE);
          return index < 0 ? undefined : index;
        },
        tokenizer(src: string): MathToken | undefined {
          const match = matchInlineMath(src);
          if (!match) return undefined;
          return {
            type: 'inlineMath',
            raw: match.raw,
            text: match.tex,
            displayMode: match.displayMode,
          };
        },
        renderer(token) {
          return mathHtml(
            String(token.text),
            Boolean(token.displayMode),
            false,
            renderTex
          );
        },
      },
    ],
    hooks: {
      // `x_{i}` or `a*b` inside a formula must not close an emphasis that
      // opened before it. Escapes are already masked by marked at this point,
      // so only the dollar forms can be found here.
      emStrongMask(src: string) {
        return src.replace(DOLLAR_MATH_ANYWHERE, (formula) =>
          formula.replace(/[*_~]/g, 'a')
        );
      },
    },
  };
}

let loadedRenderer: RenderTex | null = null;
let loadingRenderer: Promise<RenderTex> | null = null;

/** The KaTeX renderer once it has loaded, so later replies parse in one go. */
export function loadedTexRenderer(): RenderTex | null {
  return loadedRenderer;
}

/** Loads KaTeX and its stylesheet on first use. Never rejects. */
export function loadTexRenderer(): Promise<RenderTex> {
  loadingRenderer ??= import('./markdownMathRenderer')
    .then(({ renderTex }) => {
      loadedRenderer = renderTex;
      installMathCopyHandler();
      return renderTex;
    })
    .catch((error: unknown) => {
      console.error('Failed to load the math renderer', error);
      loadingRenderer = null;
      // Show the formula source rather than lose the reply.
      return (tex: string) => `<code>${escapeHtml(tex)}</code>`;
    });
  return loadingRenderer;
}

/** A formula written back as Markdown math, for copying. */
export function mathSourceText(element: Element): string {
  const tex = element.getAttribute('data-math-source') ?? '';
  return element.getAttribute('data-math-display') === 'true'
    ? `$$${tex}$$`
    : `$${tex}$`;
}

/**
 * Copies rendered Markdown with each formula replaced by its TeX source.
 * The copy is laid out off-screen so `innerText` keeps line breaks.
 */
export function copyWithMathSource(content: Node): {
  text: string;
  html: string;
} {
  const holder = document.createElement('div');
  holder.setAttribute('aria-hidden', 'true');
  holder.style.position = 'fixed';
  holder.style.insetInlineStart = '-100000px';
  holder.style.insetBlockStart = '0';
  holder.style.pointerEvents = 'none';
  holder.append(content);
  for (const math of Array.from(
    holder.querySelectorAll('[data-math-source]')
  )) {
    math.replaceWith(mathSourceText(math));
  }
  // Copy and expand buttons are controls, not part of the answer.
  for (const button of Array.from(holder.querySelectorAll('button'))) {
    button.remove();
  }
  document.body.append(holder);
  try {
    return {
      text: holder.innerText ?? holder.textContent ?? '',
      html: holder.innerHTML,
    };
  } finally {
    holder.remove();
  }
}

/** Text of one rendered block, with formulas as TeX. */
export function blockTextWithMathSource(block: HTMLElement): string {
  if (!block.querySelector('[data-math-source]')) {
    return block.innerText || block.textContent || '';
  }
  return copyWithMathSource(block.cloneNode(true)).text;
}

function closestMath(node: Node): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest('[data-math-source]') ?? null;
}

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      'input, textarea, [contenteditable]:not([contenteditable="false"])'
    ) !== null
  );
}

/**
 * Selecting and copying a formula gives its TeX, not KaTeX's two hidden
 * copies of every symbol. Text outside formulas copies as usual.
 */
export function handleMathCopy(event: ClipboardEvent): void {
  if (!event.clipboardData || isEditable(event.target)) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return;
  }
  const range = selection.getRangeAt(0).cloneRange();
  const startMath = closestMath(range.startContainer);
  if (startMath) range.setStartBefore(startMath);
  const endMath = closestMath(range.endContainer);
  if (endMath) range.setEndAfter(endMath);
  const fragment = range.cloneContents();
  if (!fragment.querySelector('[data-math-source]')) return;

  const { text, html } = copyWithMathSource(fragment);
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData('text/html', html);
  event.preventDefault();
}

let copyHandlerInstalled = false;

function installMathCopyHandler(): void {
  if (copyHandlerInstalled || typeof document === 'undefined') return;
  copyHandlerInstalled = true;
  document.addEventListener('copy', handleMathCopy);
}
