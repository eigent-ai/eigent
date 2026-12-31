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
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  collectMainExtensions,
  registerMainExtensions,
  type MainExtensionContext,
} from '../../../electron/main/extensions';
import {
  getAppExtensionMenuEntries,
  getAppExtensionMenuLabel,
  getAppExtensionRoutes,
  getAppExtensions,
  registerAppExtension,
  registerAppExtensionModules,
  resetAppExtensions,
} from '../../../src/extensions/registry';

const read = (file: string) =>
  fs.readFileSync(path.resolve(process.cwd(), file), 'utf-8');

describe('app extensions in the window', () => {
  beforeEach(() => resetAppExtensions());

  it('ships none', async () => {
    await import('../../../src/extensions');
    expect(getAppExtensions()).toEqual([]);
    expect(getAppExtensionRoutes()).toEqual([]);
    expect(getAppExtensionMenuEntries()).toEqual([]);
  });

  it('adds the pages and menu entries of a new file', () => {
    const page = createElement('div');
    const onSelect = vi.fn();
    const setup = vi.fn();

    // What `import.meta.glob` returns for one new folder.
    registerAppExtensionModules({
      './reports/index.tsx': {
        default: {
          id: 'reports',
          routes: [{ path: '/reports', element: page }],
          userMenuEntries: [
            { id: 'open-reports', label: () => 'Reports', onSelect },
          ],
          setup,
        },
      },
    });

    expect(getAppExtensionRoutes()).toEqual([
      { path: '/reports', element: page },
    ]);
    const [entry] = getAppExtensionMenuEntries();
    expect(entry.label()).toBe('Reports');
    expect(setup).toHaveBeenCalledTimes(1);
  });

  it('accepts a list, keeps a stable order and skips other exports', () => {
    registerAppExtensionModules({
      './b/index.ts': { default: [{ id: 'b1' }, { id: 'b2' }] },
      './a/index.ts': { default: { id: 'a' } },
      './c/index.ts': { default: 'not an extension' },
      './d/index.ts': {},
    });

    expect(getAppExtensions().map((extension) => extension.id)).toEqual([
      'a',
      'b1',
      'b2',
    ]);
  });

  it('refuses two extensions with one id', () => {
    registerAppExtension({ id: 'once' });
    expect(() => registerAppExtension({ id: 'once' })).toThrow(
      'already registered'
    );
    expect(() => registerAppExtension({ id: '' })).toThrow('needs an id');
  });

  it('starts the app without an extension that fails', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    registerAppExtensionModules({
      './a/index.ts': {
        default: {
          id: 'broken',
          routes: [{ path: '/broken', element: createElement('div') }],
          setup: () => {
            throw new Error('boom');
          },
        },
      },
      './b/index.ts': { default: { id: 'later' } },
      './c/index.ts': { default: { id: 'later' } },
      './d/index.ts': { default: { id: '' } },
    });

    expect(getAppExtensions().map(({ id }) => id)).toEqual(['later']);
    expect(getAppExtensionRoutes()).toEqual([]);
    expect(logged).toHaveBeenCalledTimes(3);
    logged.mockRestore();
  });

  it('shows a menu entry by its id when its label fails', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const entry = {
      id: 'open-reports',
      label: () => {
        throw new Error('boom');
      },
      onSelect: vi.fn(),
    };

    expect(getAppExtensionMenuLabel(entry)).toBe('open-reports');
    logged.mockRestore();
  });

  it('is found by folder, and mounted in the router and the user menu', () => {
    expect(read('src/extensions/index.ts')).toContain(
      "import.meta.glob('./*/index.{ts,tsx}', { eager: true })"
    );
    expect(read('src/routers/index.tsx')).toContain(
      'getAppExtensionRoutes().map('
    );
    // A page that throws shows the error page in its place.
    expect(read('src/routers/index.tsx')).toContain(
      '<ErrorBoundary>{route.element}</ErrorBoundary>'
    );
    expect(read('src/components/TopBar/UserMenu.tsx')).toContain(
      'getAppExtensionMenuEntries().map('
    );
  });
});

describe('app extensions in the main process', () => {
  const context = (): MainExtensionContext => ({
    app: {} as MainExtensionContext['app'],
    ipcMain: {} as MainExtensionContext['ipcMain'],
    getMainWindow: () => null,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });

  it('ships none', async () => {
    expect(await registerMainExtensions(context())).toEqual([]);
  });

  it('registers the extension of a new file with the app context', async () => {
    const register = vi.fn();
    const ctx = context();
    const extensions = collectMainExtensions({
      './sync/index.ts': { default: { id: 'sync', register } },
    });

    expect(await registerMainExtensions(ctx, extensions)).toEqual(['sync']);
    expect(register).toHaveBeenCalledWith(ctx);
  });

  it('skips a broken extension and still registers the others', async () => {
    const ctx = context();
    const later = vi.fn();
    const extensions = collectMainExtensions({
      './a/index.ts': {
        default: {
          id: 'broken',
          register: () => {
            throw new Error('boom');
          },
        },
      },
      './b/index.ts': { default: { id: 'later', register: later } },
      './c/index.ts': { default: { id: 'later', register: vi.fn() } },
      './d/index.ts': { default: { id: 'no-register' } },
    });

    expect(await registerMainExtensions(ctx, extensions)).toEqual(['later']);
    expect(later).toHaveBeenCalledTimes(1);
    expect(ctx.log.error).toHaveBeenCalledTimes(1);
  });

  it('is found by folder and registered when the app is ready', () => {
    expect(read('electron/main/extensions/index.ts')).toContain(
      "import.meta.glob('./*/index.ts', { eager: true })"
    );
    const startup = read('electron/main/index.ts');
    expect(startup.indexOf('await registerMainExtensions({')).toBeGreaterThan(
      startup.indexOf('  registerIpcHandlers();')
    );
  });
});
