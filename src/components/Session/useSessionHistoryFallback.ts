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

import { ensureProjectRuntimeLoaded } from '@/lib/projectRuntimeHydration';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { useEffect } from 'react';

/**
 * How long a selected Session may wait for its history before the Session
 * page reads it itself. Long enough for the caller's own load to start first.
 */
export const SESSION_HISTORY_FALLBACK_DELAY_MS = 1_000;

/**
 * Every way into a Session should read its history. One that only selects it
 * would leave the Session page waiting for a chat store that never comes, so
 * after a moment with no load under way, read the history from here.
 */
export function useSessionHistoryFallback(
  projectId: string | null | undefined,
  waitingForChatStore: boolean
): void {
  const historyLoading = useProjectRuntimeStore((state) =>
    projectId ? Boolean(state.historyLoadingProjectIds[projectId]) : false
  );
  useEffect(() => {
    if (!projectId || !waitingForChatStore || historyLoading) return;
    const timer = setTimeout(() => {
      const runtime = useProjectRuntimeStore.getState();
      if (
        runtime.activeProjectId !== projectId ||
        runtime.peekActiveChatStore(projectId) ||
        runtime.historyLoadingProjectIds[projectId]
      )
        return;
      void ensureProjectRuntimeLoaded(runtime, projectId, {
        requireActiveSelection: true,
      }).catch(() => undefined);
    }, SESSION_HISTORY_FALLBACK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [historyLoading, projectId, waitingForChatStore]);
}
