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

// @ts-check
import fs from 'fs';
import * as tar from 'tar';
import { gunzipSync } from 'zlib';

/**
 * Extracts a .tar.gz file.
 *
 * tar writes files while it is still reading the archive, so a damaged
 * download could leave a broken file behind, or even pass without an error.
 * Unzipping it first checks the whole download before anything is written.
 * @param {string} file Path of the .tar.gz file
 * @param {import('tar').ExtractOptions} options Options for tar.x
 */
export async function extractTarGz(file, options) {
  await tar.x({ ...options, input: gunzipSync(fs.readFileSync(file)) });
}
