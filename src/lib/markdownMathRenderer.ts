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
 * KaTeX, loaded on demand by `markdownMath.ts` so replies without math never
 * pay for it.
 */

import { escapeHtml } from '@/lib/richText';
import katex from 'katex';
import 'katex/dist/katex.min.css';

/** Streaming re-parses the reply on every character; reuse finished output. */
const MAX_CACHED_FORMULAS = 500;
const renderedFormulas = new Map<string, string>();

export function renderTex(tex: string, displayMode: boolean): string {
  const key = `${displayMode ? 'display' : 'inline'}\n${tex}`;
  const cached = renderedFormulas.get(key);
  if (cached !== undefined) return cached;

  let html: string;
  try {
    html = katex.renderToString(tex, {
      displayMode,
      output: 'htmlAndMathml',
      // Invalid TeX shows as its source with the error on hover.
      throwOnError: false,
      errorColor: 'var(--ds-text-error-default-default)',
      strict: 'ignore',
      // Model output is untrusted: no links, classes, ids, styles or
      // images from TeX, and no giant boxes or runaway macros.
      trust: false,
      maxSize: 20,
      maxExpand: 1000,
    });
  } catch {
    html = `<span class="katex-error">${escapeHtml(tex)}</span>`;
  }

  renderedFormulas.set(key, html);
  if (renderedFormulas.size > MAX_CACHED_FORMULAS) {
    const oldest = renderedFormulas.keys().next().value;
    if (oldest !== undefined) renderedFormulas.delete(oldest);
  }
  return html;
}
