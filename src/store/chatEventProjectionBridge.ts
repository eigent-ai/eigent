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
  normalizeLegacyChatStep,
  normalizeLocalRunEvent,
} from '@/lib/projector';
import { getProjectEventStore } from './projectEventStore';

export type ChatEventProjectionInput = {
  raw: unknown;
  projectId: string | null | undefined;
  runId: string;
  sequence: number;
  sourceId: string;
  transport: 'legacy_chat' | 'local_run';
  /** Finite cloud/share playback; live canonical catch-up keeps its own lane. */
  historical?: boolean;
};

/**
 * The Session side panel is event-native, so the migration bridge is enabled
 * by default even while the ChatBox renderer remains behind its own cutover
 * flag. Set VITE_SESSION_SIDE_PANEL_EVENT_BUS=false only for emergency rollback.
 */
export function isChatEventProjectionEnabled(): boolean {
  return (
    import.meta.env.VITE_SESSION_SIDE_PANEL_EVENT_BUS !== 'false' ||
    import.meta.env.VITE_CHATBOX_EVENT_SHADOW === 'true' ||
    // The visible read path still needs not-yet-migrated legacy families.
    // Canonical-owned families are filtered below before they can become a
    // second durable writer.
    isChatEventTimelineEnabled()
  );
}

/**
 * The event-native ChatBox timeline is the default renderer. Build with
 * VITE_CHATBOX_EVENT_BUS=false only for an emergency rollback to the legacy
 * renderer, which also remains the fallback for Sessions whose history has no
 * durable events yet.
 */
export function isChatEventTimelineEnabled(): boolean {
  return import.meta.env.VITE_CHATBOX_EVENT_BUS !== 'false';
}

/**
 * Outcome of one ingest attempt.
 *
 * `overflowed` is deliberately distinct from `disabled`/`rejected`: it means
 * the store dropped its queue and entered needsResync, which also suspends the
 * canonical live streams until a fresh snapshot commits. Collapsing it into a
 * bare `false` hides a recoverable-but-degraded state behind the same value as
 * "the feature is switched off".
 */
export type ChatEventProjectionOutcome =
  'accepted' | 'disabled' | 'filtered' | 'rejected' | 'overflowed';

const CANONICAL_OWNED_LIVE_LEGACY_STEPS = new Set([
  'confirmed',
  'end',
  'decompose_text',
  'write_file',
  // Local Run events carry the durable sequence and toolkit lifecycle. A
  // /chat mirror has only a connection-local sequence; mixing both can move
  // an already-rendered tool row above earlier work.
  'activate_toolkit',
  'deactivate_toolkit',
  // The Brain journals every terminal line too. Lines from both streams have
  // different IDs, so a row listed each command and its output twice.
  'terminal',
]);

export function shouldProjectLegacyChatStep(
  step: string,
  timelineEnabled = isChatEventTimelineEnabled(),
  historical = false
): boolean {
  return (
    historical ||
    !timelineEnabled ||
    !CANONICAL_OWNED_LIVE_LEGACY_STEPS.has(step.trim().toLowerCase())
  );
}

/** Never allow projection failures to affect the source chat transport. */
export function enqueueChatEventProjection(
  input: ChatEventProjectionInput,
  enabled = isChatEventProjectionEnabled(),
  timelineEnabled = isChatEventTimelineEnabled()
): ChatEventProjectionOutcome {
  if (!enabled || !input.projectId) return 'disabled';
  if (
    input.transport === 'legacy_chat' &&
    (!input.raw ||
      typeof input.raw !== 'object' ||
      typeof (input.raw as { step?: unknown }).step !== 'string')
  ) {
    return 'rejected';
  }
  if (
    input.transport === 'legacy_chat' &&
    !shouldProjectLegacyChatStep(
      (input.raw as { step: string }).step,
      timelineEnabled,
      input.historical
    )
  ) {
    return 'filtered';
  }

  try {
    const event =
      input.transport === 'local_run'
        ? normalizeLocalRunEvent(input.raw, input.projectId)
        : normalizeLegacyChatStep(input.raw, {
            projectId: input.projectId,
            runId: input.runId,
            sequence: input.sequence,
            sourceId: input.sourceId,
          });
    const store = getProjectEventStore(input.projectId);
    if (store.enqueue(event)) return 'accepted';
    return store.getSnapshot().overflowed ? 'overflowed' : 'rejected';
  } catch (error) {
    if (import.meta.env.DEV) {
      console.warn('[ChatEventProjection] Shadow event was rejected', error);
    }
    return 'rejected';
  }
}
