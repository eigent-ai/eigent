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

import type { Plugin } from 'vite';

const KATEX_STYLESHEET = /[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css(?:\?|$)/;
const LEGACY_FONT_SOURCE =
  /,\s*url\([^)]*\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g;

/** Drop KaTeX's woff and ttf fallbacks from its stylesheet. */
export function stripKatexLegacyFonts(css: string): string {
  return css.replace(LEGACY_FONT_SOURCE, '');
}

/**
 * KaTeX's stylesheet offers every math font as woff2, woff and ttf, and Vite
 * copies every file a stylesheet names. Chromium, in Electron and in every
 * browser the web build supports, always takes woff2, so the other two would
 * only make the download about 0.9 MB bigger.
 */
export function katexWoff2Fonts(): Plugin {
  return {
    name: 'eigent-katex-woff2-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!KATEX_STYLESHEET.test(id)) return null;
      return { code: stripKatexLegacyFonts(code), map: null };
    },
  };
}
