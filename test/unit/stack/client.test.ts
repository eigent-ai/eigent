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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const StackClientApp = vi.hoisted(() => vi.fn());

vi.mock('@stackframe/react', () => ({ StackClientApp }));

const loadClient = async () => (await import('@/stack/client')).stackClientApp;

describe('stackClientApp', () => {
  beforeEach(() => {
    vi.resetModules();
    StackClientApp.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('starts sign-in with the project the build was configured with', async () => {
    vi.stubEnv('VITE_STACK_PROJECT_ID', 'project-one');
    vi.stubEnv('VITE_STACK_PUBLISHABLE_CLIENT_KEY', 'publishable-one');
    vi.stubEnv('VITE_STACK_SECRET_SERVER_KEY', 'placeholder');

    expect(await loadClient()).not.toBeNull();
    expect(StackClientApp).toHaveBeenCalledTimes(1);
    expect(StackClientApp.mock.calls[0][0]).toMatchObject({
      projectId: 'project-one',
      publishableClientKey: 'publishable-one',
    });
  });

  it('stays off when the build has no sign-in project', async () => {
    vi.stubEnv('VITE_STACK_PROJECT_ID', '');
    vi.stubEnv('VITE_STACK_PUBLISHABLE_CLIENT_KEY', '');
    vi.stubEnv('VITE_STACK_SECRET_SERVER_KEY', '');

    expect(await loadClient()).toBeNull();
    expect(StackClientApp).not.toHaveBeenCalled();
  });
});
