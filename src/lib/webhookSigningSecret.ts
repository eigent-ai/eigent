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

import { Trigger, TriggerType, WebhookSecret } from '@/types';

/** The request header that carries a webhook's signing secret. */
export const WEBHOOK_SECRET_HEADER = 'X-Eigent-Webhook-Secret';

/**
 * Whether this webhook's server has signing secrets. A server without them
 * leaves `has_webhook_secret` out of its answers.
 */
export const supportsWebhookSecret = (trigger: Trigger): boolean =>
  trigger.trigger_type === TriggerType.Webhook &&
  typeof trigger.has_webhook_secret === 'boolean';

/** Whether the server refuses every request because there is no secret yet. */
export const webhookNeedsSecret = (trigger: Trigger): boolean =>
  supportsWebhookSecret(trigger) &&
  !trigger.has_webhook_secret &&
  Boolean(trigger.webhook_signature_required);

/**
 * What changes on an Automation once its webhook has a new secret. The secret
 * itself is left out: it is only ever shown where it was created.
 */
export const webhookSecretChanges = (
  secret: WebhookSecret
): Partial<Trigger> => ({
  has_webhook_secret: true,
  webhook_secret_hint: secret.webhook_secret_hint,
  webhook_signature_required: true,
  webhook_unsigned_calls_until: null,
});
