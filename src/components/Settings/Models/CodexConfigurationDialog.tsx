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

import ConfirmModal from '@/components/ui/alertDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import { Progress } from '@/components/ui/progress';
import { useConfiguredModels } from '@/hooks/useConfiguredModels';
import { createHost } from '@/host/createHost';
import {
  codexPlanName,
  codexUsagePercentTone,
  codexUsageWindowName,
  codexUsageWindows,
  formatCodexReset,
  type CodexUsageTone,
} from '@/lib/codexUsage';
import {
  codexModelChoices,
  defaultModelWithoutCodex,
  notifyModelConfigurationsChanged,
  selectableConfiguredModels,
  setConfiguredProviderDefault,
} from '@/lib/configuredModels';
import { useAuthStore } from '@/store/authStore';
import { useCloudModelStore } from '@/store/cloudModelStore';
import {
  codexUsageKey,
  useCodexSubscriptionStore,
} from '@/store/codexSubscriptionStore';
import { useUsageNoticeStore } from '@/store/usageNoticeStore';
import type { CodexAccount } from '@/types/codexSubscription';
import { ArrowLeft, MoreHorizontal, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ProviderModelCombobox } from './components/ProviderModelCombobox';

type Props = {
  onClose: () => void;
  onBack?: () => void;
};

type ContentProps = Props & {
  onBusyChange?: (busy: boolean) => void;
};

const LOGIN_ERRORS: Record<string, string> = {
  oauth_callback_port_in_use: 'codex-port-in-use',
  oauth_callback_unavailable: 'codex-callback-unavailable',
  oauth_open_browser_failed: 'codex-open-browser-failed',
  oauth_state_expired: 'codex-state-expired',
  oauth_state_mismatch: 'codex-state-mismatch',
  access_denied: 'codex-access-denied',
};

const USAGE_FILL: Record<CodexUsageTone, string> = {
  neutral: 'bg-ds-accent-default-default',
  warning: 'bg-ds-bg-warning-default-default',
  error: 'bg-ds-bg-error-default-default',
};

function CodexAccountUsage({
  email,
  account,
}: {
  email: string;
  account: CodexAccount;
}) {
  const { t, i18n } = useTranslation();
  const entry = useCodexSubscriptionStore(
    (state) => state.usageByAccount[codexUsageKey(email, account.id)]
  );
  const windows = codexUsageWindows(entry?.usage);
  const label = account.account_label || t('setting.codex.account');
  if (!account.connected) return null;
  if (!entry?.usage) {
    return (
      <DsText role="meta" className="text-ds-ink-muted-default">
        {entry?.errorCode
          ? t('setting.codex.usage-unavailable')
          : t('setting.codex.usage-loading')}
      </DsText>
    );
  }
  if (!windows.length) {
    return (
      <DsText role="meta" className="text-ds-ink-muted-default">
        {entry.usage.limit_reached
          ? t('setting.codex.usage-limit-reached')
          : t('setting.codex.usage-unavailable')}
      </DsText>
    );
  }
  return (
    <div className="flex flex-col gap-ds-8">
      {windows.map((window, index) => {
        const name = codexUsageWindowName(window.window_minutes, t);
        const percent = Math.round(window.used_percent);
        const reset = formatCodexReset(window.resets_at, i18n.language);
        const tone = codexUsagePercentTone(percent);
        return (
          <div key={index}>
            <div className="flex items-center justify-between gap-ds-8">
              <DsText role="meta" className="text-ds-ink-muted-default">
                {t('setting.codex.usage-window-limit', { window: name })}
              </DsText>
              <DsText role="meta" className="text-ds-ink-muted-default">
                {[
                  t('setting.codex.usage-percent-used', { percent }),
                  reset ? t('setting.codex.usage-resets', { time: reset }) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </DsText>
            </div>
            <Progress
              value={percent}
              aria-label={t('setting.codex.usage-meter-label', {
                account: label,
                window: name,
              })}
              className="mt-ds-4 bg-ds-neutral-subtle-default"
              indicatorClassName={USAGE_FILL[tone]}
            />
          </div>
        );
      })}
    </div>
  );
}

export function CodexConfigurationContent({
  onClose,
  onBack,
  onBusyChange,
}: ContentProps) {
  const { t } = useTranslation();
  const {
    email,
    cloud_model_type,
    codex_model_type,
    modelType,
    setCloudModelType,
    setCodexModelType,
    setModelType,
  } = useAuthStore();
  const inventory = useConfiguredModels();
  const planKey = useUsageNoticeStore((state) => state.subscription?.plan_key);
  const effectiveCloudModel = useCloudModelStore((state) =>
    state.getEffectiveModelId(cloud_model_type)
  );
  const fetchUsage = useCodexSubscriptionStore((state) => state.fetchUsage);
  const forgetAccount = useCodexSubscriptionStore(
    (state) => state.forgetAccount
  );
  const accounts = inventory.codexAccounts;
  const connected = inventory.codexConnected;
  // The account stays set while the confirmation closes, so its text does too.
  const [disconnecting, setDisconnecting] = useState<CodexAccount | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [model, setModel] = useState(codex_model_type);
  const [busy, setBusy] = useState(false);
  const [waitingForBrowser, setWaitingForBrowser] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  // A finished sign-in in the browser updates the account list.
  useEffect(() => {
    setWaitingForBrowser(false);
  }, [accounts]);
  useEffect(() => {
    if (!email) return;
    for (const account of accounts)
      if (account.connected) void fetchUsage(email, account.id);
  }, [accounts, email, fetchUsage]);

  const choices = codexModelChoices(inventory.codexModels, model);

  async function run(action: () => Promise<{ success: boolean } | undefined>) {
    setBusy(true);
    setError('');
    try {
      if (!email) throw new Error(t('setting.login-required'));
      const result = await action();
      if (!result?.success) throw new Error(t('setting.save-failed'));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t('setting.save-failed')
      );
    } finally {
      setBusy(false);
    }
  }

  async function signIn(addAccount: boolean) {
    setBusy(true);
    setError('');
    try {
      if (!email) throw new Error(t('setting.login-required'));
      const result = await createHost().electronAPI?.codexSubscriptionLogin?.(
        email,
        addAccount ? { add_account: true } : undefined
      );
      if (!result?.success) {
        throw new Error(
          t(
            `setting.${LOGIN_ERRORS[result?.error_code ?? ''] ?? 'codex-login-failed'}`
          )
        );
      }
      setWaitingForBrowser(true);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t('setting.save-failed')
      );
    } finally {
      setBusy(false);
    }
  }

  // Runs only change when the account in use goes: they move to the next one
  // or, without one, Codex stops and another model becomes the default.
  const nextAccount = disconnecting?.active
    ? accounts.find(
        (account) => account.connected && account.id !== disconnecting.id
      )
    : undefined;
  const stopsCodex = Boolean(disconnecting?.active) && !nextAccount;
  const losesDefault = stopsCodex && modelType === 'codex_subscription';
  const nextDefault = losesDefault
    ? defaultModelWithoutCodex(
        selectableConfiguredModels({
          ...inventory,
          codexConnected: false,
          codexModelType: '',
          planKey,
        }),
        effectiveCloudModel
      )
    : null;

  const disconnect = (account: CodexAccount) =>
    run(async () => {
      const result =
        await createHost().electronAPI?.codexSubscriptionDisconnect?.(
          email,
          account.id
        );
      if (!result?.success) return result;
      forgetAccount(email!, account.id);
      if (nextDefault) {
        if ('record' in nextDefault) {
          await setConfiguredProviderDefault(nextDefault.record);
        } else {
          setCloudModelType(nextDefault.cloudModel.id);
          setModelType('cloud');
        }
      }
      notifyModelConfigurationsChanged();
      if (stopsCodex) toast.success(t('setting.codex-disconnected'));
      return result;
    });

  const switchToAccount = (account: CodexAccount) =>
    run(async () => {
      const result =
        await createHost().electronAPI?.codexSubscriptionSetActive?.(
          email,
          account.id
        );
      if (result?.success) notifyModelConfigurationsChanged();
      return result;
    });

  return (
    <>
      <DialogHeader
        title="Codex"
        subtitle={t('setting.provider-configuration-description', {
          provider: 'Codex',
        })}
      />
      <div className="flex min-h-0 flex-col">
        <div className="scrollbar-always-visible min-h-0 overflow-y-auto">
          <div className="flex flex-col gap-ds-stack-section p-ds-panel-inset">
            <section
              aria-labelledby="codex-accounts-heading"
              className="flex flex-col gap-ds-stack-related"
            >
              <div className="flex flex-wrap items-center justify-between gap-ds-control-gap">
                <DsText as="h3" id="codex-accounts-heading" weight="medium">
                  {t('setting.codex.accounts')}
                </DsText>
                {accounts.length > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => signIn(true)}
                  >
                    <DsIcon icon={Plus} />
                    {t('setting.codex.add-account')}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => signIn(false)}
                  >
                    {t('layout.login')}
                  </Button>
                )}
              </div>
              {accounts.length === 0 ? (
                <DsText className="text-ds-ink-muted-default">
                  {t('setting.not-configured')}
                </DsText>
              ) : (
                <ul
                  aria-labelledby="codex-accounts-heading"
                  className="m-0 flex list-none flex-col divide-y divide-ds-hairline-subtle-disabled rounded-ds-card bg-ds-neutral-default-default p-0"
                >
                  {accounts.map((account) => {
                    const label =
                      account.account_label || t('setting.codex.account');
                    const plan = codexPlanName(account.plan_type);
                    return (
                      <li
                        key={account.id}
                        className="flex flex-col gap-ds-8 px-ds-16 py-ds-12"
                      >
                        <div className="flex min-w-0 items-center gap-ds-8">
                          <DsText
                            weight="medium"
                            className="min-w-0 flex-1 truncate"
                            title={label}
                          >
                            {label}
                          </DsText>
                          {plan && (
                            <Badge variant="secondary" size="xs">
                              {plan}
                            </Badge>
                          )}
                          {account.active && (
                            <Badge variant="secondary" size="xs" tone="success">
                              {t('setting.codex.in-use')}
                            </Badge>
                          )}
                          {!account.connected && (
                            <Badge variant="secondary" size="xs" tone="error">
                              {t('setting.codex.sign-in-needed')}
                            </Badge>
                          )}
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            aria-label={t('setting.codex.disconnect-account', {
                              account: label,
                            })}
                            onClick={() => {
                              setDisconnecting(account);
                              setConfirmingDisconnect(true);
                            }}
                          >
                            {t('setting.disconnect')}
                          </Button>
                          {!(account.active && account.connected) && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  buttonContent="icon-only"
                                  disabled={busy}
                                  aria-label={t(
                                    'setting.codex.account-actions',
                                    { account: label }
                                  )}
                                >
                                  <DsIcon icon={MoreHorizontal} />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="z-52">
                                {account.connected ? (
                                  <DropdownMenuItem
                                    onSelect={() => switchToAccount(account)}
                                  >
                                    {t('setting.codex.use-account')}
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem
                                    onSelect={() => signIn(true)}
                                  >
                                    {t('setting.codex.sign-in-again')}
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </div>
                        <CodexAccountUsage
                          email={email ?? ''}
                          account={account}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
              <div aria-live="polite">
                {waitingForBrowser && (
                  <DsText role="meta" className="text-ds-ink-muted-default">
                    {t('setting.codex.finish-in-browser')}
                  </DsText>
                )}
              </div>
              {accounts.length > 0 && (
                <DsText role="meta" className="text-ds-ink-muted-default">
                  {accounts.length > 1
                    ? t('setting.codex.accounts-hint')
                    : t('setting.codex.add-account-hint')}
                </DsText>
              )}
            </section>
            {connected && (
              <ProviderModelCombobox
                providerName="Codex"
                title={t('setting.codex.model')}
                value={model}
                onChange={setModel}
                groups={[
                  {
                    provider: '',
                    models: choices.map((choice) => ({
                      id: choice.slug,
                      label: choice.name,
                    })),
                  },
                ]}
                loading={inventory.codexModelsLoading}
                error={null}
                fetchError={
                  inventory.codexModelsError
                    ? t('setting.codex.models-error')
                    : null
                }
                disabled={false}
                onRefresh={() => void inventory.refreshCodexModels()}
              />
            )}
            {error && (
              <div role="alert">
                <DsText className="text-ds-text-error-default-default">
                  {error}
                </DsText>
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-ds-control-gap border-x-0 border-y-0 border-t border-solid border-ds-hairline-default-default p-ds-panel-inset">
          {onBack && (
            <Button variant="ghost" disabled={busy} onClick={onBack}>
              <DsIcon icon={ArrowLeft} />
              {t('layout.back')}
            </Button>
          )}
          <div className="ml-auto flex items-center gap-ds-control-gap">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t('setting.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy || !model.trim()}
              onClick={() => {
                setCodexModelType(model.trim());
                notifyModelConfigurationsChanged();
                onClose();
              }}
            >
              {t('setting.save')}
            </Button>
          </div>
        </div>
      </div>
      <ConfirmModal
        isOpen={confirmingDisconnect}
        onClose={() => setConfirmingDisconnect(false)}
        onConfirm={() => {
          if (disconnecting) void disconnect(disconnecting);
        }}
        title={t('setting.codex.disconnect-title', {
          account: disconnecting?.account_label || t('setting.codex.account'),
        })}
        confirmText={t('setting.disconnect')}
        cancelText={t('setting.cancel')}
        confirmVariant="primary"
        confirmTone="error"
      >
        <div className="flex flex-col gap-ds-8">
          <DsText className="text-ds-ink-muted-default">
            {t('setting.codex.disconnect-message')}
          </DsText>
          {disconnecting?.active && (
            <DsText className="text-ds-ink-muted-default">
              {nextAccount
                ? t('setting.codex.disconnect-next-account', {
                    account:
                      nextAccount.account_label || t('setting.codex.account'),
                  })
                : t('setting.codex.disconnect-last')}
            </DsText>
          )}
          {losesDefault && (
            <DsText className="text-ds-ink-default-default">
              {!nextDefault
                ? t('setting.codex.disconnect-default-none')
                : t(
                    'cloudModel' in nextDefault
                      ? 'setting.codex.disconnect-default-eigent'
                      : 'setting.codex.disconnect-default',
                    { model: nextDefault.name }
                  )}
            </DsText>
          )}
        </div>
      </ConfirmModal>
    </>
  );
}

export function CodexConfigurationDialog(props: Props) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogContent size="md" overlayVariant="dimmed" showCloseButton={!busy}>
        <CodexConfigurationContent {...props} onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  );
}
