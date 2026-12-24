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

import { useSessionPageTabStore } from '@/hooks/useSessionPageTabStore';
import { selectProjectWorkspaceRoot } from '@/lib/projectWorkspaceRoot';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { useSpaceStore } from '@/store/spaceStore';

/**
 * The Space folder of a project: the one given, or else the Session shown in
 * this pane. Null until the project's Space is known.
 */
export function useProjectWorkspaceRoot(
  projectId?: string | null
): string | null {
  const previewProjectId = useSessionPageTabStore(
    (state) => state.sessionPreviewProjectId
  );
  const resolvedProjectId = projectId ?? previewProjectId;
  const runtimeSpaceId = useProjectRuntimeStore((state) =>
    resolvedProjectId ? state.projects[resolvedProjectId]?.spaceId : undefined
  );
  return useSpaceStore((state) =>
    selectProjectWorkspaceRoot(state, resolvedProjectId, runtimeSpaceId)
  );
}
