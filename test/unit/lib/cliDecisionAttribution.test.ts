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

import { presentChatSemanticEntities } from '@/components/ChatBox/EventTimeline/presentationPolicy';
import { normalizeLocalRunEvent } from '@/lib/projector';
import { adaptChatProjectionEvent } from '@/lib/projector/chat';
import { toTimelineCall } from '@/lib/projector/chat/presentation/timelineCalls';
import { describe, expect, it } from 'vitest';

import enChat from '@/i18n/locales/en-us/chat.json';

// Actor fields exactly as the Brain records them (run_controller.py
// decide_run_interaction): a decision sent with the command line token is
// stored as the system actor `cli`; the app and Remote Control send `user`.
const CLI_ACTOR = { actor_type: 'system', actor_id: 'cli', source: 'desktop' };
const APP_ACTOR = { actor_type: 'user', actor_id: null, source: 'desktop' };
const REMOTE_ACTOR = {
  actor_type: 'user',
  actor_id: null,
  source: 'remote_control',
};

const fact = (type: string, sequence: number, payload: object) =>
  normalizeLocalRunEvent(
    {
      event_id: `event-${sequence}`,
      run_id: 'run-1',
      sequence,
      run_version: sequence,
      event_type: type,
      payload,
      created_at: sequence,
    },
    'project-1'
  );

function receipts(...facts: ReturnType<typeof fact>[]) {
  const nodes = facts.flatMap((item) => {
    const projected = adaptChatProjectionEvent(item);
    return projected.kind === 'display' ? [projected.node] : [];
  });
  return presentChatSemanticEntities(nodes)
    .filter((node) => node.kind === 'interaction')
    .map((node) =>
      toTimelineCall({
        kind: 'node',
        id: node.id,
        runSequence: node.runSequence,
        node,
      })
    );
}

const questionRequested = fact('interaction.requested', 1, {
  interaction_id: 'interaction-1',
  version: 0,
  interaction_type: 'question',
  request: { question: 'Which folder should I use?', agent: 'single_agent' },
  options: [],
});

const approvalRequested = fact('approval.requested', 1, {
  approval_id: 'approval:tool-1',
  interaction_id: 'approval:tool-1',
  prompt: { question: 'Allow write_to_file?' },
});

const approvalDecided = (decision: string, actor: object) =>
  fact('approval.decided', 2, {
    approval_id: 'approval:tool-1',
    interaction_id: 'approval:tool-1',
    decision_request_id: 'cli-request-1',
    decision_scope: 'once',
    resolved_decision_scope: 'once',
    ...actor,
    decision,
  });

describe('who a decision is attributed to', () => {
  it('names the command line for an answer sent with eigent answer', () => {
    const [call] = receipts(
      questionRequested,
      fact('interaction.resolved', 2, {
        interaction_id: 'interaction-1',
        interaction_type: 'question',
        decision_request_id: 'cli-request-1',
        decision: { reply: 'Use the docs folder' },
        ...CLI_ACTOR,
      })
    );

    expect(call).toMatchObject({
      executor: 'human',
      status: 'completed',
      title: enChat['timeline-cli-answered'],
      input: 'Which folder should I use?',
      output: 'Use the docs folder',
    });
    expect(call?.title).toBe('Command line · Answered');
  });

  it('names the command line for eigent approve and eigent deny', () => {
    const [approved] = receipts(
      approvalRequested,
      approvalDecided('approved', CLI_ACTOR)
    );
    const [rejected] = receipts(
      approvalRequested,
      approvalDecided('rejected', CLI_ACTOR)
    );

    expect(approved).toMatchObject({
      title: 'Command line · Allowed',
      output: 'approved',
    });
    expect(rejected).toMatchObject({
      title: 'Command line · Rejected',
      output: 'rejected',
    });
  });

  it('names the command line for an option picked with eigent answer --option', () => {
    const [call] = receipts(
      fact('interaction.requested', 1, {
        interaction_id: 'interaction-2',
        version: 0,
        interaction_type: 'choice',
        request: { question: 'Pick a format' },
        options: [
          { option_id: 'csv', label: 'CSV' },
          { option_id: 'json', label: 'JSON' },
        ],
      }),
      fact('interaction.resolved', 2, {
        interaction_id: 'interaction-2',
        interaction_type: 'choice',
        decision: { option_id: 'json' },
        ...CLI_ACTOR,
      })
    );

    expect(call?.title).toBe('Command line · Selected');
  });

  it('names the command line when only the decision is loaded', () => {
    // A bounded history window can hold the decision without its request.
    const [call] = receipts(
      fact('interaction.resolved', 7, {
        interaction_id: 'interaction-1',
        interaction_type: 'question',
        decision: { reply: 'Yes' },
        ...CLI_ACTOR,
      })
    );

    expect(call?.title).toBe('Command line · Answered');
  });

  it('keeps "You" for decisions made in the app or on Remote Control', () => {
    const [approvedInApp] = receipts(
      approvalRequested,
      approvalDecided('approved', APP_ACTOR)
    );
    const [answeredRemotely] = receipts(
      questionRequested,
      fact('interaction.resolved', 2, {
        interaction_id: 'interaction-1',
        interaction_type: 'question',
        decision: { reply: 'From my phone' },
        ...REMOTE_ACTOR,
      })
    );

    expect(approvedInApp?.title).toBe('You · Allowed');
    expect(answeredRemotely?.title).toBe('You · Answered');
  });

  it('keeps "You" for history recorded before decisions named an actor', () => {
    const [call] = receipts(
      approvalRequested,
      fact('approval.decided', 2, {
        approval_id: 'approval:tool-1',
        interaction_id: 'approval:tool-1',
        decision: 'rejected',
      })
    );

    expect(call?.title).toBe('You · Rejected');
  });

  it('does not credit the command line for a system actor that is not it', () => {
    const [call] = receipts(
      approvalRequested,
      approvalDecided('approved', {
        actor_type: 'system',
        actor_id: 'scheduler',
        source: 'desktop',
      })
    );

    expect(call?.title).not.toContain('Command line');
  });
});
