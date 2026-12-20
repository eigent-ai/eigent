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
import { describe, expect, it } from 'vitest';

type FileSet = { from: string; to: string; filter?: string[] };

const config = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'electron-builder.json'), 'utf-8')
) as { files: string[]; extraResources: FileSet[] };

describe('bundled runtime packaging', () => {
  it('ships the prebuilt runtime once, next to app.asar', () => {
    const prebuilt = config.extraResources.find(
      (entry) => entry.from === 'resources/prebuilt'
    );
    expect(prebuilt?.to).toBe('prebuilt');
    expect(prebuilt?.filter).toContain('!cache/**/*');
  });

  it('keeps the prebuilt runtime and its download cache out of app.asar', () => {
    // `files` includes `resources` for the scripts and example skills. The app
    // only reads the runtime from process.resourcesPath/prebuilt, so a copy in
    // app.asar is dead weight. electron-builder 24 drops it on macOS and Linux
    // but not on Windows, where v1.0.9 packed about 2.2 GB of it (uv cache
    // included) into app.asar. Exclude it explicitly for every platform.
    expect(config.files).toContain('resources');
    expect(config.files).toContain('!resources/prebuilt');
    expect(config.files.indexOf('!resources/prebuilt')).toBeGreaterThan(
      config.files.indexOf('resources')
    );
  });
});
