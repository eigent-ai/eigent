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

import fontStacks from '@/style/fontStacks.json';

export const DEFAULT_TEXT_FONT = 'Allo';
export const DEFAULT_CODE_FONT = 'default';
export const CODE_FONT_FAMILY = fontStacks.code.join(', ');

// Use stable setting values, independent of Fontsource's CSS family names.
const textFonts = new Map([
  [DEFAULT_TEXT_FONT, 'Allo'],
  ['system-ui', 'system-ui, sans-serif'],
  ['Geist', '"Geist Variable", Allo, system-ui, sans-serif'],
  ['Newsreader', '"Newsreader Variable", Allo, system-ui, sans-serif'],
  ['IBM Plex Serif', '"IBM Plex Serif", Allo, system-ui, sans-serif'],
]);
const codeFonts = new Map([
  [DEFAULT_CODE_FONT, CODE_FONT_FAMILY],
  ['JetBrains Mono', '"JetBrains Mono Variable"'],
  ['Fira Code', '"Fira Code Variable"'],
  ['Source Code Pro', '"Source Code Pro Variable"'],
  ['Geist Mono', '"Geist Mono Variable"'],
]);

export const INTERFACE_FONTS = Array.from(textFonts.keys());
export const CODE_FONTS = Array.from(codeFonts.keys());

export function textFontFamily(name: string) {
  if (name === DEFAULT_TEXT_FONT) return null;
  return textFonts.get(name) ?? null;
}

export function codeFontFamily(name: string) {
  const face = codeFonts.get(name);
  if (!face || name === DEFAULT_CODE_FONT) return CODE_FONT_FAMILY;
  return `${face}, ${CODE_FONT_FAMILY}`;
}

// Monaco and xterm cache character widths. Never measure a fallback face
// under a bundled font's name, even on first launch or a rapid switch.
export function whenCodeFontReady(
  name: string,
  apply: (family: string) => void
) {
  const family = codeFontFamily(name);
  const font = `13px ${codeFonts.get(name)}`;
  if (
    family === CODE_FONT_FAMILY ||
    !document.fonts ||
    document.fonts.check(font, 'M0')
  ) {
    apply(family);
    return;
  }

  let cancelled = false;
  void document.fonts.load(font, 'M0').then(
    (faces) => {
      if (!cancelled) apply(faces.length ? family : CODE_FONT_FAMILY);
    },
    () => {
      if (!cancelled) apply(CODE_FONT_FAMILY);
    }
  );
  return () => {
    cancelled = true;
  };
}
