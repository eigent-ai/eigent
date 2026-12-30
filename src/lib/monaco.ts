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
 * Monaco with every editor feature and language grammar, but without the CSS,
 * HTML and TypeScript language services.
 *
 * The `monaco-editor` entry point also registers those services, and since
 * Monaco 0.56 that makes the bundler emit a separate worker for each one, about
 * 9 MB that no surface uses (see `monacoWorkers.ts`). JSON stays because its
 * service is the only one that also provides the grammar.
 *
 * Import Monaco from here, not from `monaco-editor`, unless only its types are
 * needed.
 */
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/register.all.js';
import 'monaco-editor/languages/features/json/register.js';

export * from 'monaco-editor/editor.js';
