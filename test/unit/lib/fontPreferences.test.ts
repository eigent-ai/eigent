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
  CODE_FONT_FAMILY,
  codeFontFamily,
  textFontFamily,
  whenCodeFontReady,
} from '@/lib/fontPreferences';
import { afterEach, expect, it, vi } from 'vitest';

const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');

afterEach(() => {
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});

function mockFonts(load: () => Promise<unknown[]>) {
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { check: () => false, load },
  });
}

it('ignores removed options and unknown font names', () => {
  expect(textFontFamily('Inter')).toBeNull();
  expect(textFontFamily('DM Sans')).toBeNull();
  expect(textFontFamily('system-ui')).toBe('system-ui, sans-serif');
  expect(codeFontFamily('monospace')).toBe(CODE_FONT_FAMILY);
  expect(codeFontFamily('arbitrary font')).toBe(CODE_FONT_FAMILY);
});

it('ignores a pending font load after the user switches back to system', async () => {
  mockFonts(async () => [{}]);
  const apply = vi.fn();
  const cancel = whenCodeFontReady('JetBrains Mono', apply);
  expect(apply).not.toHaveBeenCalled();
  cancel?.();
  whenCodeFontReady('default', apply);
  await Promise.resolve();
  expect(apply.mock.calls).toEqual([[CODE_FONT_FAMILY]]);
});

it('waits for the bundled face and falls back to system if it fails', async () => {
  const apply = vi.fn();
  mockFonts(async () => [{}]);
  whenCodeFontReady('Fira Code', apply);
  expect(apply).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(apply).toHaveBeenLastCalledWith(codeFontFamily('Fira Code'));
  mockFonts(async () => {
    throw new Error('Font unavailable');
  });
  whenCodeFontReady('Geist Mono', apply);
  await Promise.resolve();
  expect(apply).toHaveBeenLastCalledWith(CODE_FONT_FAMILY);
});
