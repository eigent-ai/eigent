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
  copyWithMathSource,
  handleMathCopy,
  markdownMathExtension,
  mathSourceText,
  mayContainMath,
} from '@/lib/markdownMath';
import { renderTex } from '@/lib/markdownMathRenderer';
import { Marked } from 'marked';
import { afterEach, describe, expect, it } from 'vitest';
import { stripKatexLegacyFonts } from '../../../scripts/vite-katex-fonts';

/** Marks each formula so tests can read what reached the renderer. */
const fakeTex = (tex: string, displayMode: boolean) =>
  `<x-tex data-display="${displayMode}">${tex
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')}</x-tex>`;

function parse(markdown: string, render = fakeTex): HTMLElement {
  const parser = new Marked({ gfm: true, breaks: true, async: false });
  parser.use(markdownMathExtension(render));
  const root = document.createElement('div');
  root.innerHTML = parser.parse(markdown) as string;
  return root;
}

function formulas(root: HTMLElement) {
  return Array.from(root.querySelectorAll('x-tex')).map((node) => ({
    tex: node.textContent,
    display: node.getAttribute('data-display') === 'true',
  }));
}

describe('markdown math extension', () => {
  it('renders the \\( \\) and \\[ \\] forms that Markdown used to unescape', () => {
    const root = parse(
      'Let \\(\\eta_m\\) be the fraction with \\(k_{x,m}=2\\pi m/\\Lambda\\).\n\n\\[\nF_x=-\\frac{P_{\\rm inc}}{c}\\frac{\\lambda_0}{\\Lambda}\\sum_m m\\,\\eta_m ,\n\\]'
    );

    expect(formulas(root)).toEqual([
      { tex: '\\eta_m', display: false },
      { tex: 'k_{x,m}=2\\pi m/\\Lambda', display: false },
      {
        tex: '\nF_x=-\\frac{P_{\\rm inc}}{c}\\frac{\\lambda_0}{\\Lambda}\\sum_m m\\,\\eta_m ,\n',
        display: true,
      },
    ]);
    // The display formula is its own block, not a paragraph of brackets.
    expect(root.querySelector('div.markdown-math-block')).not.toBeNull();
    expect(root.textContent).not.toContain('(\\eta_m)');
  });

  it('keeps a display formula inside a paragraph as display math', () => {
    const root = parse(
      'reduces to one observable:\n\\[\nD=\\eta_{-1}-\\eta_{+1},\n\\]\nMore light leaving toward \\(-x\\).'
    );

    expect(formulas(root).map((f) => f.display)).toEqual([true, false]);
    expect(root.querySelectorAll('p')).toHaveLength(2);
    expect(root.textContent).toContain('More light leaving toward');
  });

  it('renders dollar forms inline and as blocks', () => {
    const root = parse(
      'Energy is $E=mc^2$, and\n\n$$\n\\int_0^1 x\\,dx = \\tfrac12\n$$\n\nwith inline display $$a+b$$ too.'
    );

    expect(formulas(root)).toEqual([
      { tex: 'E=mc^2', display: false },
      { tex: '\n\\int_0^1 x\\,dx = \\tfrac12\n', display: true },
      { tex: 'a+b', display: true },
    ]);
  });

  it('leaves prices, shell variables and code as text', () => {
    const root = parse(
      'It costs $5 and $10, or $1.5M-$2M a year. Run `echo $HOME $x$` and set $PATH.\n\n```sh\necho "$a$"\n```'
    );

    expect(formulas(root)).toEqual([]);
    expect(root.textContent).toContain('$5 and $10');
    expect(root.querySelector('code')?.textContent).toBe('echo $HOME $x$');
  });

  it('keeps escaped dollars literal', () => {
    const root = parse('A \\$5 fee and \\$x\\$ stay text.');
    expect(formulas(root)).toEqual([]);
    expect(root.textContent?.trim()).toBe('A $5 fee and $x$ stay text.');
  });

  it('shows an unfinished formula as text while it streams in', () => {
    const streaming = parse('The force is \\(F_x = \\frac{P');
    expect(formulas(streaming)).toEqual([]);
    expect(streaming.textContent).toContain('F_x = \\frac{P');

    const finished = parse('The force is \\(F_x = \\frac{P}{c}\\).');
    expect(formulas(finished)).toEqual([
      { tex: 'F_x = \\frac{P}{c}', display: false },
    ]);
  });

  it('does not let a stray $$ swallow the paragraphs after it', () => {
    const root = parse('$$\nnot closed\n\nNext paragraph $$ here.');
    expect(formulas(root)).toEqual([]);
    expect(root.textContent).toContain('Next paragraph');
  });

  it('does not let subscripts inside a formula close emphasis', () => {
    const root = parse('_where $x_{i}$ is the input_ and **bold $a*b$ end**');

    expect(root.querySelector('em')?.textContent).toBe(
      'where x_{i} is the input'
    );
    expect(root.querySelector('strong')?.textContent).toBe('bold a*b end');
    expect(formulas(root).map((f) => f.tex)).toEqual(['x_{i}', 'a*b']);
  });

  it('renders math in lists, headings and table cells', () => {
    const root = parse(
      '## Energy $E$\n\n- item $a^2$\n\n| x | value |\n| --- | --- |\n| 1 | $\\sqrt{2}$ |'
    );
    expect(formulas(root).map((f) => f.tex)).toEqual(['E', 'a^2', '\\sqrt{2}']);
    expect(root.querySelector('td x-tex')).not.toBeNull();
  });

  it('stores the TeX source for copying', () => {
    const root = parse('Inline $a<b$ and\n\n$$\nc\n$$');
    const [inline, block] = Array.from(
      root.querySelectorAll('[data-math-source]')
    );
    expect(mathSourceText(inline)).toBe('$a<b$');
    expect(mathSourceText(block)).toBe('$$\nc\n$$');
  });

  it('detects possible math cheaply', () => {
    expect(mayContainMath('plain text')).toBe(false);
    expect(mayContainMath('costs $5')).toBe(true);
    expect(mayContainMath('see \\(x\\)')).toBe(true);
    expect(mayContainMath('see \\[x\\]')).toBe(true);
  });
});

describe('KaTeX renderer', () => {
  it('renders TeX with hidden MathML that keeps the source', () => {
    const html = renderTex('\\frac{a}{b}', false);
    expect(html).toContain('class="katex"');
    expect(html).toContain('<annotation encoding="application/x-tex">');
    expect(renderTex('x', true)).toContain('katex-display');
  });

  it('shows invalid TeX as source instead of throwing', () => {
    const html = renderTex('\\frac{a}{', false);
    expect(html).toContain('katex-error');
    expect(html).toContain('\\frac{a}{');
  });

  it('does not turn TeX links or HTML into live markup', () => {
    const root = parse(
      'Click $\\href{javascript:alert(1)}{here}$ or $\\url{https://example.com}$ or $<img src=x onerror=alert(1)>$',
      renderTex
    );
    expect(root.querySelector('a')).toBeNull();
    expect(root.querySelector('img')).toBeNull();
  });

  it('caps sizes a formula can ask for', () => {
    expect(renderTex('\\rule{9999em}{9999em}', false)).toContain('20em');
  });
});

describe('copying rendered math', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  it('writes formulas back as TeX and leaves controls out', () => {
    const root = parse('Area is $\\pi r^2$ here.', renderTex);
    root.querySelector('p')?.append(
      Object.assign(document.createElement('button'), {
        textContent: 'Copy text',
      })
    );

    const { text, html } = copyWithMathSource(root);
    expect(text.trim()).toBe('Area is $\\pi r^2$ here.');
    expect(html).not.toContain('katex');
    expect(html).not.toContain('button');
  });

  it('replaces a selected formula with its TeX on copy', () => {
    const root = parse('Area is $\\pi r^2$ here.', renderTex);
    document.body.append(root);
    const paragraph = root.querySelector('p')!;
    const range = document.createRange();
    // Start inside the formula: the whole formula is copied.
    range.setStart(root.querySelector('.katex-html')!, 0);
    range.setEnd(
      paragraph.lastChild!,
      paragraph.lastChild!.textContent!.length
    );
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    const data = new Map<string, string>();
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: {
        setData: (type: string, value: string) => data.set(type, value),
      },
    });
    Object.defineProperty(event, 'target', { value: paragraph });

    handleMathCopy(event);
    expect(event.defaultPrevented).toBe(true);
    expect(data.get('text/plain')).toBe('$\\pi r^2$ here.');
  });

  it('leaves copies from text fields alone', () => {
    const textarea = document.createElement('textarea');
    document.body.append(textarea);
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData() {} } });
    Object.defineProperty(event, 'target', { value: textarea });
    handleMathCopy(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('KaTeX font build step', () => {
  it('keeps only woff2 sources', () => {
    const css =
      '@font-face{font-family:KaTeX_AMS;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}';
    expect(stripKatexLegacyFonts(css)).toBe(
      '@font-face{font-family:KaTeX_AMS;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2")}'
    );
  });
});
