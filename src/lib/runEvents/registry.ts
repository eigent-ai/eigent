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
// Licensed under the Apache License, Version 2.0 (the "License");

import { fetchGet, sseTransport } from '@/api/http';
import { rememberRun } from '@/lib/connections/requestOwners';
import { normalizeLocalRunEvent } from '@/lib/projector';
import {
  isStoppedRunStatus,
  TERMINAL_RUN_STATUSES,
} from '@/lib/projector/runSummary';
import {
  RUN_RECONCILIATION_MARKERS,
  RunStateReconciler,
  TERMINAL_RUN_EVENTS,
} from '@/service/runStateReconciliation';
import { routeBrainRequest } from '@/store/connectionStore';
import { getProjectEventStore } from '@/store/projectEventStore';
import { RunEventIngress } from './ingress';
import {
  runProjectionStore,
  type DurableRunSummaryInput,
} from './projectionStore';
import type { RunEventDeliveryMode } from './types';

type ActiveIngress = {
  projectId: string;
  runId: string;
  controller: AbortController;
  ingress: RunEventIngress;
  promise: Promise<void>;
  reconciler: RunStateReconciler;
  /** Set while a stopped Run's stream finishes its last read before closing. */
  closing: symbol | null;
};

/** Events that start another Attempt of the same Run, e.g. after Resume. */
const NEW_ATTEMPT_EVENTS = new Set([
  'run.attempt_created',
  'run.attempt_started',
]);

/**
 * How long a Run stream may stay silent. Brain sends a heartbeat every 15
 * seconds, so a longer silence means the connection is dead without having
 * closed, which happens on a network between two machines.
 */
export const RUN_STREAM_IDLE_TIMEOUT_MS = 45_000;

/** Markers after which Brain ends the stream: nothing runs this Run there. */
const RUNTIME_ENDED_MARKERS = new Set(['runtime_detached', 'runtime_error']);

/** How one connection of a Run stream ended. */
type StreamEnd = {
  /** The failure the transport gave up on; undefined when it closed. */
  transportError?: unknown;
  /** A failure before anything was sent, e.g. the connection is not set up. */
  refused?: unknown;
  /** Frames of any kind received on this connection. */
  frames: number;
  runtimeEnded: boolean;
  idle: boolean;
};

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

class RunEventStreamError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/**
 * Application-level connection owner: at most one local SSE per Run.
 *
 * A Run's stream is held only while the Run can still produce lifecycle
 * facts. Once a caught-up stream observes the Run stopped, it closes after one
 * final reconciliation read; Brain keeps a finished Run's stream open while
 * its consumer stays warm, which would otherwise pin one of the renderer's
 * few connections per finished Run. A later Resume calls `ensureLocal` again,
 * which opens a fresh stream from the last projected sequence.
 */
export class RunEventIngressRegistry {
  private readonly active = new Map<string, ActiveIngress>();
  private readonly reconciliations = new Map<string, Promise<void>>();
  private readonly runReads = new Map<
    string,
    { reconciler: RunStateReconciler; promise: Promise<void> }
  >();
  private generation = 0;

  ensureLocal(
    projectId: string,
    runId: string,
    options: { reconnect?: boolean } = {}
  ): ActiveIngress {
    const current = this.active.get(runId);
    // A closing stream belongs to the stopped Attempt. A caller that needs
    // the Run again (Resume) gets a fresh stream instead of one about to end.
    if (
      current?.projectId === projectId &&
      current.reconciler.isCurrent() &&
      !current.closing
    )
      return current;
    if (current) this.disconnect(runId);

    const controller = new AbortController();
    const projectEventStore = getProjectEventStore(projectId);
    const incarnation = projectEventStore.getIncarnation();
    const isCurrent = () =>
      !controller.signal.aborted &&
      this.active.get(runId)?.controller === controller &&
      projectEventStore.isCurrentIncarnation(incarnation);
    const reconciler = new RunStateReconciler(
      projectId,
      runId,
      projectEventStore,
      isCurrent
    );
    const ingress = new RunEventIngress(projectId, runId);
    // One owned stream now feeds both RunProjectionStore and the Project event
    // timeline. Resume from the older watermark so neither consumer can miss a
    // prefix that the other one happened to hydrate first; both stores dedupe
    // replayed event IDs independently.
    const runProjectionSequence =
      runProjectionStore.getRun(projectId, runId)?.lastSequence || 0;
    const projectTimelineSequence =
      getProjectEventStore(projectId).getSnapshot().view.runs[runId]
        ?.lastSequence || 0;
    const lastSequence = Math.min(
      runProjectionSequence,
      projectTimelineSequence
    );
    let replaying = Boolean(options.reconnect || lastSequence > 0);
    let openCount = 0;
    let failures = 0;
    // Brain sends `replay_caught_up` once per connection, after replaying the
    // durable prefix. Only a caught-up stream knows that no later Attempt is
    // still waiting in that prefix.
    let caughtUp = false;
    // The latest lifecycle fact on this stream stopped the Run.
    let stopped = false;
    const entry: ActiveIngress = {
      projectId,
      runId,
      controller,
      ingress,
      reconciler,
      promise: Promise.resolve(),
      closing: null,
    };
    const closeAfterFinalRead = () => {
      if (entry.closing || !isCurrent()) return;
      const closing = Symbol(runId);
      entry.closing = closing;
      // Subscribers already received the terminal event from the ingress;
      // publish it to the Project timeline before the stream goes away.
      projectEventStore.flushAll();
      // The final read records elapsed time and Attempt facts. It also keeps
      // the stream if Brain reports the Run active again, e.g. resumed.
      void reconciler.request().finally(() => {
        if (entry.closing !== closing || !isCurrent()) return;
        const status = runProjectionStore.getRun(projectId, runId)?.status;
        if (!status || !isStoppedRunStatus(status)) {
          entry.closing = null;
          return;
        }
        this.disconnect(runId);
      });
    };
    this.active.set(runId, entry);
    // Requests that name only this Run then find the Brain it runs on.
    rememberRun(runId, projectId);
    let connectionId: string | undefined;
    // The last sequence this stream delivered. Every reopening continues
    // after it, so nothing is lost and nothing is read twice.
    let cursor = lastSequence;

    const openOnce = async (): Promise<StreamEnd> => {
      const attempt = new AbortController();
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const abortAttempt = () => {
        clearTimeout(idleTimer);
        attempt.abort();
      };
      controller.signal.addEventListener('abort', abortAttempt);
      const end: StreamEnd = { frames: 0, runtimeEnded: false, idle: false };
      const expectFrame = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          end.idle = true;
          attempt.abort();
        }, RUN_STREAM_IDLE_TIMEOUT_MS);
      };
      let delivered = false;
      let framesAtLastFailure = 0;
      try {
        // The stream belongs to the Brain it was opened on, for its whole life.
        if (connectionId === undefined) {
          const routed = routeBrainRequest(
            `/runs/${encodeURIComponent(runId)}`
          );
          connectionId = typeof routed === 'string' ? routed : await routed;
        }
        await sseTransport({
          connectionId,
          url: `/runs/${encodeURIComponent(runId)}/stream?after_sequence=${cursor}`,
          method: 'GET',
          signal: attempt.signal,
          openWhenHidden: true,
          async onopen(response) {
            delivered = true;
            if (!isCurrent()) return;
            const contentType = response.headers.get('content-type') || '';
            if (!response.ok || !contentType.startsWith('text/event-stream')) {
              throw new RunEventStreamError(
                response.status,
                `Run event stream returned HTTP ${response.status}`
              );
            }
            expectFrame();
            openCount += 1;
            caughtUp = false;
            if (openCount > 1) {
              replaying = true;
              void reconciler.request();
            }
          },
          async onmessage(message) {
            if (!isCurrent()) return;
            expectFrame();
            end.frames += 1;
            if (RUNTIME_ENDED_MARKERS.has(message.event))
              end.runtimeEnded = true;
            if (RUN_RECONCILIATION_MARKERS.has(message.event))
              void reconciler.request();
            if (message.event === 'replay_caught_up') {
              replaying = false;
              caughtUp = true;
              runProjectionStore.completeResync(projectId);
              // A stream (re)opened after its Run had already stopped, e.g. by
              // an observer attaching late, has nothing left to deliver.
              const status = runProjectionStore.getRun(
                projectId,
                runId
              )?.status;
              if (stopped || (status && TERMINAL_RUN_STATUSES.has(status)))
                closeAfterFinalRead();
              return;
            }
            if (message.event !== 'run_event') return;
            const raw = JSON.parse(message.data);
            const sequence = raw?.sequence ?? raw?.run_sequence;
            if (Number.isSafeInteger(sequence) && sequence > cursor)
              cursor = sequence;
            ingress.ingest(raw, replaying ? 'reconnect_catch_up' : 'live');

            // The application already owns this canonical Run stream. Feed the
            // same durable envelope into the Project event projection so
            // ChatBox can correlate approval:<toolCallId> with the prepared
            // Tool row while the approval is still pending. Previously this
            // stream updated only runProjectionStore, leaving Normal mode with
            // a legacy ASK and no canonical Tool identity until after the user
            // decided.
            const projectEvent = normalizeLocalRunEvent(raw, projectId);
            projectEventStore.enqueue({
              ...projectEvent,
              raw: null,
            });
            if (TERMINAL_RUN_EVENTS.has(projectEvent.eventType)) {
              stopped = true;
              void reconciler.request();
              if (caughtUp) closeAfterFinalRead();
            } else if (NEW_ATTEMPT_EVENTS.has(projectEvent.eventType)) {
              // Another Attempt of this Run started on this stream; keep it.
              stopped = false;
              entry.closing = null;
            }
          },
          onerror(error) {
            delivered = true;
            const giveUp = (): never => {
              end.transportError = error;
              throw error;
            };
            if (controller.signal.aborted || !isCurrent()) giveUp();
            void reconciler.request();
            // Progress since the last failure starts a new count.
            if (end.frames > framesAtLastFailure) failures = 0;
            framesAtLastFailure = end.frames;
            failures += 1;
            if (
              error instanceof RunEventStreamError &&
              error.status === 404 &&
              failures > 5
            ) {
              giveUp();
            }
            // The transport opens the same address again and sends the last
            // event id, so Brain continues after it.
            return Math.min(15_000, 250 * 2 ** Math.min(failures, 6));
          },
          onclose() {
            void reconciler.request();
          },
        });
      } catch (error) {
        if (!delivered) end.refused = error;
        else if (end.transportError === undefined) end.transportError = error;
      } finally {
        clearTimeout(idleTimer);
        controller.signal.removeEventListener('abort', abortAttempt);
      }
      return end;
    };

    const promise = (async () => {
      while (isCurrent()) {
        const end = await openOnce();
        if (controller.signal.aborted || !isCurrent()) return;
        if (end.refused !== undefined) throw end.refused;
        // The transport gave up, e.g. the Run does not exist on this Brain.
        if (end.transportError !== undefined) throw end.transportError;
        void reconciler.request();
        // Progress on this connection: the next failure starts a new count.
        if (end.frames > 0) failures = 0;
        if (end.idle) {
          // Nothing arrived for too long, not even a heartbeat: the
          // connection is dead without having closed. Open it again.
          failures += 1;
        } else {
          // The response ended without an error. Brain ends it when the Run
          // stopped or when nothing runs it there; a later reconciliation
          // opens it again if the Run becomes active. A stream that never
          // carried a frame was not a stream. Anything else was cut on the
          // way (a proxy, or this client fell behind): continue after the
          // cursor.
          if (end.runtimeEnded || end.frames === 0 || stopped) return;
          failures += 1;
        }
        await wait(
          Math.min(15_000, 250 * 2 ** Math.min(failures, 6)),
          controller.signal
        );
      }
    })()
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.warn('[RunEventIngressRegistry] stream stopped', {
            projectId,
            runId,
            error,
          });
        }
      })
      .finally(async () => {
        await reconciler.request();
        reconciler.dispose();
        if (this.active.get(runId)?.controller === controller) {
          this.active.delete(runId);
        }
      });

    entry.promise = promise;
    return entry;
  }

  ingest(
    projectId: string,
    runId: string,
    raw: unknown,
    deliveryMode: RunEventDeliveryMode
  ): { applied: boolean; gapDetected: boolean } {
    const current = this.active.get(runId);
    const ingress =
      current?.projectId === projectId
        ? current.ingress
        : new RunEventIngress(projectId, runId);
    return ingress.ingest(raw, deliveryMode);
  }

  disconnect(runId: string): void {
    const current = this.active.get(runId);
    if (!current) return;
    this.active.delete(runId);
    current.reconciler.dispose();
    current.controller.abort();
  }

  /** Compatibility stream boundaries share the canonical owner when present. */
  reconcileRun(projectId: string, runId: string): Promise<void> {
    const current = this.active.get(runId);
    if (current?.projectId === projectId && current.reconciler.isCurrent())
      return current.reconciler.request();
    const key = `${projectId}\u0000${runId}`;
    const pending = this.runReads.get(key);
    if (pending?.reconciler.isCurrent()) {
      // Keep the later boundary while sharing this owner's cleanup promise.
      void pending.reconciler.request();
      return pending.promise;
    }
    pending?.reconciler.dispose();
    const generation = this.generation;
    const reconciler = new RunStateReconciler(
      projectId,
      runId,
      getProjectEventStore(projectId),
      () => this.generation === generation
    );
    const promise = reconciler.request().finally(() => {
      reconciler.dispose();
      if (this.runReads.get(key)?.reconciler === reconciler)
        this.runReads.delete(key);
    });
    this.runReads.set(key, { reconciler, promise });
    return promise;
  }

  has(runId: string): boolean {
    return this.active.get(runId)?.reconciler.isCurrent() ?? false;
  }

  activeCount(): number {
    return this.active.size;
  }

  reconcileProject(projectId: string): Promise<void> {
    const existing = this.reconciliations.get(projectId);
    if (existing) return existing;
    const generation = this.generation;
    const store = getProjectEventStore(projectId);
    const incarnation = store.getIncarnation();
    const promise = (async () => {
      const response = await fetchGet('/runs', {
        project_id: projectId,
        limit: 100,
      });
      if (
        this.generation !== generation ||
        !store.isCurrentIncarnation(incarnation) ||
        (response?.project_id && response.project_id !== projectId)
      )
        return;
      const runs = Array.isArray(response?.runs)
        ? (response.runs as DurableRunSummaryInput[]).filter(
            (run) =>
              run &&
              run.project_id === projectId &&
              typeof run.run_id === 'string'
          )
        : [];
      store.flushAll();
      for (const run of runs) {
        if (run.project_id !== projectId) continue;
        const knownRuns = [
          store.getSnapshot().view.runs[run.run_id],
          runProjectionStore.getRun(projectId, run.run_id),
        ];
        if (
          knownRuns.some(
            (known) =>
              known &&
              (!Number.isSafeInteger(run.version) ||
                run.version! < known.runVersion ||
                (run.version === known.runVersion &&
                  known.status !== 'unknown' &&
                  run.status !== known.status))
          )
        )
          continue;
        store.reconcileRunSummary(run, incarnation);
        runProjectionStore.upsertRunSummaries(projectId, [run]);
        const latest = runProjectionStore.getRun(projectId, run.run_id);
        if (
          latest?.origin === 'local' &&
          !latest.resumeBlockedReason &&
          ['pending', 'running', 'waiting_for_user', 'cancelling'].includes(
            latest.status
          )
        ) {
          this.ensureLocal(projectId, run.run_id, { reconnect: true });
        } else this.disconnect(run.run_id);
      }
      // Absence from the bounded /runs listing is never evidence of termination.
    })().finally(() => {
      if (this.reconciliations.get(projectId) === promise) {
        this.reconciliations.delete(projectId);
      }
    });
    this.reconciliations.set(projectId, promise);
    return promise;
  }

  replayRun(projectId: string, runId: string): Promise<void> {
    const current = this.active.get(runId);
    if (current) this.disconnect(runId);
    return this.ensureLocal(projectId, runId, { reconnect: true }).promise;
  }

  clear(): void {
    this.generation += 1;
    for (const read of this.runReads.values()) read.reconciler.dispose();
    this.runReads.clear();
    for (const runId of [...this.active.keys()]) this.disconnect(runId);
    this.reconciliations.clear();
  }
}

export const runEventIngressRegistry = new RunEventIngressRegistry();
