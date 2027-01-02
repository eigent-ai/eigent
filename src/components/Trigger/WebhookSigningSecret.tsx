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

import { Alert } from '@/components/ui/alert';
import AlertDialog from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import {
  supportsWebhookSecret,
  WEBHOOK_SECRET_HEADER,
  webhookNeedsSecret,
  webhookSecretChanges,
} from '@/lib/webhookSigningSecret';
import { proxyCreateWebhookSecret } from '@/service/triggerApi';
import { useTriggerStore } from '@/store/triggerStore';
import type { Trigger, WebhookSecret } from '@/types';
import { Copy } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { formatRunTime } from './automationSchedule';

type WebhookSigningSecretProps = {
  trigger: Trigger;
  /** The secret made along with the Automation, to show right away. */
  initialSecret?: WebhookSecret | null;
  /** Called when a new secret appears, so its window can stay open. */
  onSecretShown?: () => void;
};

/**
 * Creates, shows once and replaces the secret a webhook's callers must send.
 * Renders nothing on a server without signing secrets.
 */
export function WebhookSigningSecret({
  trigger,
  initialSecret = null,
  onSecretShown,
}: WebhookSigningSecretProps) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const { updateTrigger } = useTriggerStore();
  const [shownSecret, setShownSecret] = useState<WebhookSecret | null>(
    initialSecret
  );
  const [isCreating, setIsCreating] = useState(false);
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const createInFlightRef = useRef(false);

  if (!supportsWebhookSecret(trigger)) return null;

  const createSecret = async () => {
    if (createInFlightRef.current) return;
    createInFlightRef.current = true;
    setIsCreating(true);
    try {
      const secret = await proxyCreateWebhookSecret(trigger.id);
      setShownSecret(secret);
      onSecretShown?.();
      updateTrigger(trigger.id, webhookSecretChanges(secret));
    } catch (error) {
      console.error('Failed to create the signing secret:', error);
      toast.error(t('triggers.signing-secret.create-failed'));
    } finally {
      createInFlightRef.current = false;
      setIsCreating(false);
    }
  };

  const copySecret = async () => {
    if (!shownSecret) return;
    try {
      await navigator.clipboard.writeText(shownSecret.webhook_secret);
      toast.success(t('triggers.signing-secret.copied'));
    } catch {
      toast.error(t('triggers.signing-secret.copy-failed'));
    }
  };

  const createButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start"
      disabled={isCreating}
      onClick={() => void createSecret()}
    >
      {isCreating
        ? t('triggers.creating')
        : t('triggers.signing-secret.create')}
    </Button>
  );

  const renderMissing = () => {
    if (webhookNeedsSecret(trigger)) {
      return (
        <Alert tone="warning" role="status">
          <div className="flex flex-col gap-ds-stack-related">
            <DsText role="base">{t('triggers.signing-secret.required')}</DsText>
            {createButton}
          </div>
        </Alert>
      );
    }
    return (
      <>
        <DsText role="base" className="text-ds-ink-muted-default">
          {trigger.webhook_unsigned_calls_until
            ? t('triggers.signing-secret.required-from', {
                date: formatRunTime(
                  trigger.webhook_unsigned_calls_until,
                  i18n.language
                ),
              })
            : t('triggers.signing-secret.optional')}
        </DsText>
        {createButton}
      </>
    );
  };

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-ds-stack-related"
    >
      <DsText as="h3" id={titleId} role="base" weight="bold">
        {t('triggers.signing-secret.title')}
      </DsText>
      {shownSecret ? (
        <>
          <div className="flex items-center gap-ds-16 rounded-ds-field bg-ds-neutral-subtle-default p-ds-16">
            <DsText channel="code" className="min-w-0 flex-1 break-all">
              {shownSecret.webhook_secret}
            </DsText>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t('triggers.signing-secret.copy')}
              onClick={() => void copySecret()}
            >
              <DsIcon icon={Copy} aria-hidden />
              {t('triggers.copy')}
            </Button>
          </div>
          <DsText role="base" weight="semibold">
            {t('triggers.signing-secret.shown-once')}
          </DsText>
          <DsText role="base" className="text-ds-ink-muted-default">
            {t('triggers.signing-secret.how-to-send', {
              header: WEBHOOK_SECRET_HEADER,
            })}
          </DsText>
        </>
      ) : trigger.has_webhook_secret ? (
        <div className="flex items-center gap-ds-16 rounded-ds-field bg-ds-neutral-subtle-default p-ds-16">
          <DsText role="base" className="min-w-0 flex-1">
            {trigger.webhook_secret_hint
              ? t('triggers.signing-secret.ends-in', {
                  hint: trigger.webhook_secret_hint,
                })
              : t('triggers.signing-secret.saved')}
          </DsText>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isCreating}
            onClick={() => setIsReplaceOpen(true)}
          >
            {isCreating
              ? t('triggers.signing-secret.replacing')
              : t('triggers.signing-secret.replace')}
          </Button>
        </div>
      ) : (
        renderMissing()
      )}
      <AlertDialog
        isOpen={isReplaceOpen}
        onClose={() => setIsReplaceOpen(false)}
        onConfirm={() => void createSecret()}
        title={t('triggers.signing-secret.replace-title')}
        message={t('triggers.signing-secret.replace-message')}
        confirmText={t('triggers.signing-secret.replace-confirm')}
        cancelText={t('triggers.cancel')}
      />
    </section>
  );
}
