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

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { TERMINAL_BASE_PACKAGES } from '../../../../electron/main/utils/process';

/** The list that the release build installs, read from its script. */
function readReleasePackages(): string[] {
  const script = fs.readFileSync(
    path.resolve(__dirname, '../../../../scripts/preinstall-deps.js'),
    'utf-8'
  );
  const list = script.match(/const TERMINAL_BASE_PACKAGES = \[([^\]]*)\]/)![1];
  return [...list.matchAll(/^\s*'([^']+)',$/gm)].map((match) => match[1]);
}

describe('packages for agent terminals', () => {
  it('are the same in a release and in a development setup', () => {
    expect(readReleasePackages()).toEqual(TERMINAL_BASE_PACKAGES);
  });

  it('include pip, which every Task venv uses for `pip install`', () => {
    expect(TERMINAL_BASE_PACKAGES).toContain('pip');
  });
});
