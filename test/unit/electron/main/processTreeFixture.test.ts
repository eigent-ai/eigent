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

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { expect, it } from 'vitest';
import { TerminalProcessTree } from '../../../../electron/main/terminalProcessTree';
import { terminateProcessTree } from '../../../../electron/main/utils/processTree';

// Real processes: a detached stand-in for the backend that ignores SIGTERM,
// and one worker that expires by itself. No shell, profile or inherited
// environment, and the fixture cleans up after itself even if this test fails.
for (const placement of ['group', 'session'] as const) {
  it.skipIf(process.platform === 'win32')(
    `stops a backend worker started in its own ${placement}`,
    async () => {
      const backend = spawn(
        process.execPath,
        [path.resolve('test/fixtures/backend-group-leader.cjs'), placement],
        {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          env: {},
          detached: true,
        }
      );
      let worker: TerminalProcessTree | undefined;
      try {
        const [message] = await once(backend, 'message');
        const workerPid = (message as { workerPid: number }).workerPid;
        worker = new TerminalProcessTree(workerPid);

        const stopped = await terminateProcessTree(backend, {
          gracePeriodMs: 300,
        });

        expect(stopped).toBe(true);
        expect(await worker.isRunning()).toBe(false);
      } finally {
        await worker?.signal('SIGKILL').catch(() => undefined);
        if (backend.exitCode === null && backend.signalCode === null)
          backend.kill('SIGKILL');
      }
    },
    15000
  );
}
