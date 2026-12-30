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

import SearchInput from '@/components/Dashboard/SearchInput';
import CollectionToolbar, {
  COLLECTION_RAIL_CLASS,
  COLLECTION_TOOLBAR_SEARCH_CLASS,
} from '@/components/Layout/CollectionToolbar';
import { useFocusContentHeading } from '@/components/Layout/ContentHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import { Input } from '@/components/ui/input';
import { itemFadeMotion } from '@/components/ui/motion';
import { Switch } from '@/components/ui/switch';
import { useConfiguredModels } from '@/hooks/useConfiguredModels';
import { SITE_URL } from '@/lib';
import {
  cloudModelAvailabilityStatus,
  isCloudModelAvailable,
} from '@/lib/cloudModelAvailability';
import {
  codexPlanName,
  codexUsageSummary,
  codexUsageTone,
} from '@/lib/codexUsage';
import {
  codexChoiceId,
  codexModelChoices,
  configurationHint,
  deleteConfiguredProvider,
  modelProviders,
  providerCategory,
  providerDefinition,
  selectableConfiguredModels,
  setConfiguredProviderDefault,
  type ConfiguredProvider,
} from '@/lib/configuredModels';
import { getProviderValid } from '@/lib/providerStatus';
import {
  getModelImage,
  needsInvertModelImage,
} from '@/shared/modelProviderImages';
import { useAuthStore } from '@/store/authStore';
import { useCloudModelStore, type CloudModel } from '@/store/cloudModelStore';
import {
  codexUsageKey,
  useCodexSubscriptionStore,
} from '@/store/codexSubscriptionStore';
import { refreshUsage, useUsageNoticeStore } from '@/store/usageNoticeStore';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowUpRight,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  MoreHorizontal,
  Plus,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import SettingsContentShell from '../SettingsContentShell';
import { SettingsRow, SettingsRowGroup } from '../SettingsRowGroup';
import SettingsSectionPage from '../SettingsSectionPage';
import {
  CodexConfigurationContent,
  CodexConfigurationDialog,
} from './CodexConfigurationDialog';
import {
  ModelConfigurationContent,
  ModelConfigurationDialog,
} from './ModelConfigurationDialog';

const UNAVAILABLE_TOGGLE_PREVIEW_MS = 320;

export default function SettingModels() {
  const { user_id, email } = useAuthStore();
  return <ModelsContent key={String(user_id || email || 'local')} />;
}

function ModelsContent() {
  const { t } = useTranslation();
  const headingRef = useFocusContentHeading();
  const inventory = useConfiguredModels();
  const shouldReduceMotion = Boolean(useReducedMotion());
  const auth = useAuthStore();
  const credits = useUsageNoticeStore((state) => state.credits);
  const creditsLoading = useUsageNoticeStore((state) => state.refreshing);
  const planKey = useUsageNoticeStore((state) => state.subscription?.plan_key);
  const effectiveCloud = useCloudModelStore((state) =>
    state.getEffectiveModelId(auth.cloud_model_type)
  );
  const [query, setQuery] = useState('');
  const [providerQuery, setProviderQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [showAllEigent, setShowAllEigent] = useState(false);
  const [editing, setEditing] = useState<{
    provider: string;
    record?: ConfiguredProvider;
    returnToProviderSelection?: boolean;
  } | null>(null);
  const [deleting, setDeleting] = useState<ConfiguredProvider | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [configurationBusy, setConfigurationBusy] = useState(false);
  const [previewEnabledModelId, setPreviewEnabledModelId] = useState<
    string | null
  >(null);
  const unavailableToggleTimer = useRef<number | null>(null);
  const [error, setError] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const target = searchParams.get('provider');
    if (!target) return;
    if (target === 'cloud' || target === 'eigent')
      setCollapsed((current) => current.filter((id) => id !== 'eigent'));
    else if (modelProviders.some((provider) => provider.id === target))
      setEditing({ provider: target });
    const next = new URLSearchParams(searchParams);
    next.delete('provider');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  useEffect(() => {
    if (inventory.cloudAvailable) void refreshUsage();
  }, [inventory.cloudAvailable]);
  const fetchCodexUsage = useCodexSubscriptionStore(
    (state) => state.fetchUsage
  );
  const codexActiveAccount = inventory.codexAccounts.find(
    (account) => account.id === inventory.codexActiveAccountId
  );
  const codexUsage = useCodexSubscriptionStore((state) =>
    auth.email && inventory.codexActiveAccountId
      ? state.usageByAccount[
          codexUsageKey(auth.email, inventory.codexActiveAccountId)
        ]
      : undefined
  );
  useEffect(() => {
    if (
      auth.email &&
      inventory.codexConnected &&
      inventory.codexActiveAccountId
    )
      void fetchCodexUsage(auth.email, inventory.codexActiveAccountId);
  }, [
    auth.email,
    inventory.codexConnected,
    inventory.codexActiveAccountId,
    fetchCodexUsage,
  ]);
  useEffect(
    () => () => {
      if (unavailableToggleTimer.current !== null)
        window.clearTimeout(unavailableToggleTimer.current);
    },
    []
  );

  const isDefault = (record: ConfiguredProvider) =>
    auth.modelType === providerCategory(record.provider_name) &&
    Boolean(record.prefer);
  const cloudDefault = (id: string) =>
    auth.modelType === 'cloud' && effectiveCloud === id;
  const groups = [
    'eigent',
    ...new Set(inventory.records.map((record) => record.provider_name)),
    ...(inventory.codexConnected ? ['codex-subscription'] : []),
  ];
  const matches = (value: string) =>
    value.toLowerCase().includes(query.trim().toLowerCase());
  const availableProviders = modelProviders.filter((provider) =>
    provider.name.toLowerCase().includes(providerQuery.trim().toLowerCase())
  );
  const matchingRecords = inventory.records.filter((record) =>
    matches(
      `${providerDefinition(record.provider_name).name} ${record.model_type} ${record.id}`
    )
  );
  const visibleRecordCount = matchingRecords.filter(getProviderValid).length;
  const invalidRecordCount = inventory.records.filter(
    (record) => !getProviderValid(record)
  ).length;
  const matchingVisibleCloudCount = inventory.cloudAvailable
    ? inventory.cloudModels.filter(
        (model) =>
          !inventory.hidden.includes(model.id) &&
          matches(`Eigent ${model.display_name}`)
      ).length
    : 0;
  const visibleCloudCount = inventory.cloudAvailable
    ? inventory.cloudModels.filter(
        (model) =>
          !inventory.hidden.includes(model.id) &&
          isCloudModelAvailable(model, planKey) &&
          matches(`Eigent ${model.display_name}`)
      ).length
    : 0;
  const codexChoices = inventory.codexConnected
    ? codexModelChoices(inventory.codexModels, auth.codex_model_type)
    : [];
  const visibleCodexChoices = codexChoices.filter((choice) =>
    matches(`Codex ${choice.name} ${choice.slug}`)
  );
  const visibleCodexCount = visibleCodexChoices.length;
  // Until the account's list is here, only the saved model shows. Say why.
  const codexListNote = query.trim()
    ? null
    : inventory.codexModelsLoading &&
        (inventory.codexModelsError || !inventory.codexModels.length)
      ? t('setting.loading-models')
      : inventory.codexModelsError
        ? t('setting.codex.models-error')
        : null;
  const codexDefault = (slug: string) =>
    auth.modelType === 'codex_subscription' && auth.codex_model_type === slug;
  const visibleCount =
    visibleRecordCount + visibleCloudCount + visibleCodexCount;
  const matchingHiddenCloudCount = inventory.cloudAvailable
    ? inventory.cloudModels.filter(
        (model) =>
          inventory.hidden.includes(model.id) &&
          matches(`Eigent ${model.display_name}`)
      ).length
    : 0;
  const hasMatches =
    matchingRecords.length +
      matchingVisibleCloudCount +
      matchingHiddenCloudCount +
      visibleCodexCount >
    0;
  const formattedCredits =
    credits === null ? '—' : new Intl.NumberFormat().format(credits);
  const providerIcons = modelProviders.map((provider) => ({
    id: provider.id,
    name: provider.name,
  }));
  const providerRowLength = Math.ceil(providerIcons.length / 2);
  const providerIconRows = [
    providerIcons.slice(0, providerRowLength),
    providerIcons.slice(providerRowLength),
  ].filter((row) => row.length);
  const defaultModelOptions = selectableConfiguredModels({
    ...inventory,
    codexModelType: auth.codex_model_type,
    planKey,
  });
  const preferredRecord = inventory.records.find(
    (record) =>
      record.prefer && providerCategory(record.provider_name) === auth.modelType
  );
  const selectedDefaultId =
    auth.modelType === 'cloud'
      ? `cloud:${effectiveCloud}`
      : auth.modelType === 'codex_subscription'
        ? codexChoiceId(auth.codex_model_type)
        : preferredRecord
          ? `provider:${preferredRecord.id}`
          : undefined;
  const selectedDefaultValue = defaultModelOptions.some(
    (option) => option.id === selectedDefaultId
  )
    ? selectedDefaultId
    : undefined;
  const selectedDefaultOption = defaultModelOptions.find(
    (option) => option.id === selectedDefaultValue
  );
  const optionHint = (option: (typeof defaultModelOptions)[number]) =>
    'record' in option
      ? configurationHint(option.record, inventory.records)
      : '';
  const selectedDefaultLabel = selectedDefaultOption
    ? [selectedDefaultOption.name, optionHint(selectedDefaultOption)]
        .filter(Boolean)
        .join(' · ')
    : t('setting.select-default-model');
  const defaultModelGroups = [
    ...new Set(defaultModelOptions.map((option) => option.group)),
  ];
  function logo(provider: string, sizeClass = 'size-ds-24') {
    const id = provider === 'eigent' ? 'cloud' : provider;
    const src = getModelImage(id);
    return src ? (
      <img
        src={src}
        alt=""
        className={`${sizeClass} shrink-0 object-contain ${needsInvertModelImage(id, auth.appearance) ? 'invert' : ''}`}
      />
    ) : null;
  }
  async function makeDefault(record: ConfiguredProvider) {
    setBusy(true);
    setError('');
    try {
      await setConfiguredProviderDefault(record);
    } catch {
      setError(t('setting.save-failed'));
    } finally {
      setBusy(false);
    }
  }
  async function chooseDefault(value: string) {
    if (busy) return;
    if (value.startsWith('cloud:')) {
      auth.setCloudModelType(value.slice('cloud:'.length));
      auth.setModelType('cloud');
      return;
    }
    if (value.startsWith(codexChoiceId(''))) {
      auth.setCodexModelType(value.slice(codexChoiceId('').length));
      auth.setModelType('codex_subscription');
      return;
    }
    const record = inventory.records.find(
      (item) => value === `provider:${item.id}`
    );
    if (record) await makeDefault(record);
  }
  function returnToProviderSelection() {
    setConfigurationBusy(false);
    setEditing(null);
  }
  function closeAddModelFlow() {
    setConfigurationBusy(false);
    setEditing(null);
    setAdding(false);
  }
  async function remove() {
    if (!deleting || isDefault(deleting)) return;
    setBusy(true);
    setError('');
    try {
      await deleteConfiguredProvider(deleting);
      setDeleting(null);
    } catch {
      setError(t('setting.reset-failed'));
    } finally {
      setBusy(false);
    }
  }
  function actions(label: string, content: React.ReactNode) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            buttonContent="icon-only"
            aria-label={t('setting.model-list.actions', { model: label })}
          >
            <DsIcon icon={MoreHorizontal} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{content}</DropdownMenuContent>
      </DropdownMenu>
    );
  }
  const badge = (
    <Badge variant="secondary" size="xs">
      {t('setting.default')}
    </Badge>
  );
  // Plan usage of the Codex account that runs use, beside its models.
  const codexUsageText = codexUsageSummary(codexUsage?.usage, t);
  const codexAccountName =
    codexActiveAccount?.account_label ?? inventory.codexAccountLabel;
  const codexPlan = codexPlanName(
    codexUsage?.usage?.plan_type ?? codexActiveAccount?.plan_type
  );
  const codexUsageLabel = [
    t('setting.codex.usage'),
    [codexAccountName, codexPlan].filter(Boolean).join(' · '),
    codexUsageText ??
      t(
        codexUsage?.errorCode
          ? 'setting.codex.usage-unavailable'
          : 'setting.codex.usage-loading'
      ),
  ]
    .filter(Boolean)
    .join(': ');
  const codexBadge = inventory.codexConnected ? (
    <Badge
      variant="secondary"
      size="xs"
      tone={codexUsage?.usage ? codexUsageTone(codexUsage.usage) : 'neutral'}
      title={codexUsageLabel}
      aria-label={codexUsageLabel}
    >
      {codexUsageText ? (
        <span>{codexUsageText}</span>
      ) : codexUsage?.errorCode ? (
        <span>{t('setting.codex.usage-unavailable')}</span>
      ) : (
        <>
          <span>{t('setting.codex.usage')}:</span>
          <DsIcon
            icon={LoaderCircle}
            recipe="main-compact"
            className="motion-safe:animate-spin"
          />
        </>
      )}
    </Badge>
  ) : null;
  const modelStatus = (configured: boolean, keyNeeded = false) => (
    <Badge
      variant="secondary"
      size="xs"
      tone={configured ? 'success' : 'error'}
    >
      {t(
        configured
          ? 'setting.configured'
          : keyNeeded
            ? 'setting.model-list.key-needed'
            : 'setting.not-configured'
      )}
    </Badge>
  );
  const keyNeededCount = inventory.records.filter(
    (record) => record.key_state === 'needed'
  ).length;
  const availabilityStatus = (model: CloudModel) => {
    const status = cloudModelAvailabilityStatus(model, planKey);
    return (
      <Badge
        variant="secondary"
        size="xs"
        tone={
          status === 'available'
            ? 'success'
            : status === 'upgrade'
              ? 'error'
              : 'information'
        }
      >
        {t(
          status === 'available'
            ? 'setting.model-list.available'
            : status === 'upgrade'
              ? 'setting.model-list.unavailable'
              : 'setting.model-list.availability-unknown'
        )}
      </Badge>
    );
  };
  const modelRowClass =
    'flex min-h-[var(--ds-row-comfortable-min-height)] items-center gap-ds-12 px-ds-12 py-ds-12';
  const modelNameClass = (configured: boolean) =>
    `min-w-0 flex-1 truncate ${configured ? '' : 'text-ds-text-error-default-default'}`;
  const setCloudModelVisibility = (model: CloudModel, visible: boolean) => {
    const status = cloudModelAvailabilityStatus(model, planKey);
    if (status === 'unknown') {
      toast.info(t('setting.model-list.availability-unknown'), {
        id: 'eigent-plan-unavailable',
        closeButton: true,
        action: { label: t('setting.model-list.retry'), onClick: refreshUsage },
      });
      return;
    }
    if (status === 'upgrade') {
      if (!visible) return;
      if (unavailableToggleTimer.current !== null)
        window.clearTimeout(unavailableToggleTimer.current);
      setPreviewEnabledModelId(model.id);
      unavailableToggleTimer.current = window.setTimeout(
        () => {
          setPreviewEnabledModelId((current) =>
            current === model.id ? null : current
          );
          unavailableToggleTimer.current = null;
        },
        shouldReduceMotion ? 0 : UNAVAILABLE_TOGGLE_PREVIEW_MS
      );
      toast.info(
        t('setting.model-list.upgrade-required', {
          model: model.display_name,
        }),
        {
          id: 'eigent-model-upgrade-required',
          closeButton: true,
          action: {
            label: t('setting.upgrade'),
            onClick: () => {
              window.location.href = `${SITE_URL}/pricing`;
            },
          },
        }
      );
      return;
    }
    inventory.setHidden(model.id, !visible);
  };

  return (
    <>
      <CollectionToolbar
        persistentHeader
        title={t('setting.models')}
        headingLevel={1}
        headingRef={headingRef}
        width="wide"
        aria-label={t('setting.models')}
        count={
          inventory.loading ? (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex items-center text-ds-ink-muted-default"
            >
              <DsIcon
                icon={LoaderCircle}
                className="motion-safe:animate-spin"
              />
              <span className="sr-only">{t('setting.loading')}</span>
            </span>
          ) : (
            <>
              <Badge
                variant="secondary"
                size="xs"
                aria-label={`${visibleCount} ${t('setting.models')}`}
              >
                {visibleCount}
              </Badge>
              {invalidRecordCount > 0 && (
                <Badge
                  variant="secondary"
                  size="xs"
                  tone="error"
                  aria-label={`${invalidRecordCount} ${t('setting.not-configured')}`}
                >
                  <DsIcon icon={Bell} recipe="main-compact" />
                  {invalidRecordCount}
                </Badge>
              )}
            </>
          )
        }
      >
        <div className={COLLECTION_TOOLBAR_SEARCH_CLASS}>
          <SearchInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            ariaLabel={t('setting.model-list.search-models')}
            placeholder={t('setting.model-list.search-models')}
            clearOnEscape
          />
        </div>
        <Button
          variant="primary"
          size="sm"
          buttonRadius="full"
          id="add-model-provider"
          onClick={() => {
            setProviderQuery('');
            setAdding(true);
          }}
        >
          {t('setting.model-list.add-model')}
        </Button>
      </CollectionToolbar>
      <SettingsContentShell contentClassName={COLLECTION_RAIL_CLASS.wide}>
        <SettingsSectionPage className="gap-ds-24 py-ds-24">
          {inventory.error && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-ds-control-gap"
            >
              <DsText>{t('setting.model-list.load-error')}</DsText>
              <Button variant="secondary" size="sm" onClick={inventory.refresh}>
                {t('setting.model-list.retry')}
              </Button>
            </div>
          )}
          {error && !deleting && (
            <div role="alert">
              <DsText className="text-ds-text-error-default-default">
                {error}
              </DsText>
            </div>
          )}
          <div
            data-model-key-note
            role={keyNeededCount > 0 ? 'status' : undefined}
            className="flex flex-col gap-ds-stack-related"
          >
            {keyNeededCount > 0 && (
              <DsText weight="medium">
                {t('setting.model-list.keys-needed-note')}
              </DsText>
            )}
            <DsText role="meta" className="text-ds-ink-muted-default">
              {t(
                inventory.keyStorage === 'secure'
                  ? 'setting.model-list.device-keys-note'
                  : 'setting.model-list.session-keys-note'
              )}
            </DsText>
          </div>
          <div className="flex flex-col gap-ds-24">
            <section
              data-model-provider-banner
              aria-label={t('setting.model-list.all-providers')}
              className="flex min-w-0 flex-col items-center px-ds-card-inset"
            >
              <div
                role="list"
                aria-label={t('setting.model-list.all-providers')}
                className="flex w-full flex-col items-center gap-ds-12"
              >
                {providerIconRows.map((row, rowIndex) => (
                  <div
                    key={rowIndex}
                    data-provider-icon-row
                    role="presentation"
                    className="flex items-center justify-center gap-ds-12"
                  >
                    {row.map((provider) => (
                      <div key={provider.id} role="listitem">
                        <Button
                          variant="ghost"
                          size="xl"
                          buttonContent="icon-only"
                          className="active:scale-100"
                          aria-label={provider.name}
                          title={provider.name}
                          onClick={() => setEditing({ provider: provider.id })}
                        >
                          {logo(provider.id, 'size-ds-32')}
                        </Button>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </section>
            <SettingsRowGroup data-default-model-setting>
              <SettingsRow
                title={t('setting.model-list.default-model')}
                description={t('setting.model-list.default-model-description')}
                actionClassName="ml-auto"
                action={
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={
                          inventory.loading ||
                          busy ||
                          !defaultModelOptions.length
                        }
                        className="max-w-full min-w-0"
                        aria-label={`${t('setting.select-default-model')}: ${selectedDefaultLabel}`}
                        title={selectedDefaultLabel}
                      >
                        <span className="min-w-0 truncate">
                          {selectedDefaultLabel}
                        </span>
                        <DsIcon icon={ChevronDown} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="min-w-[280px] overflow-hidden"
                    >
                      <div
                        data-default-model-options
                        className="scrollbar-always-visible max-h-80 overflow-y-auto"
                      >
                        {defaultModelGroups.map((group) => {
                          const groupName =
                            group === 'eigent'
                              ? 'Eigent'
                              : providerDefinition(group).name;
                          return (
                            <div key={group}>
                              {group !== defaultModelGroups[0] && (
                                <DropdownMenuSeparator />
                              )}
                              <DropdownMenuGroup aria-label={groupName}>
                                <DropdownMenuLabel className="truncate px-2 py-1.5 font-normal text-ds-ink-muted-default">
                                  <span className="flex items-center gap-ds-6 text-ds-text-meta font-medium">
                                    {logo(group, 'size-ds-16')}
                                    {groupName}
                                  </span>
                                </DropdownMenuLabel>
                                {defaultModelOptions
                                  .filter((option) => option.group === group)
                                  .map((option) => {
                                    const hint = optionHint(option);
                                    return (
                                      <DropdownMenuItem
                                        key={option.id}
                                        role="menuitemradio"
                                        aria-checked={
                                          selectedDefaultValue === option.id
                                        }
                                        className="cursor-pointer"
                                        disabled={busy}
                                        onSelect={() =>
                                          void chooseDefault(option.id)
                                        }
                                      >
                                        <span className="min-w-0 flex-1 truncate">
                                          {option.name}
                                          {hint && (
                                            <span className="text-ds-ink-muted-default">
                                              {` · ${hint}`}
                                            </span>
                                          )}
                                        </span>
                                        {selectedDefaultValue === option.id && (
                                          <DsIcon
                                            icon={Check}
                                            className="text-ds-accent-default-default"
                                          />
                                        )}
                                      </DropdownMenuItem>
                                    );
                                  })}
                              </DropdownMenuGroup>
                            </div>
                          );
                        })}
                      </div>
                    </DropdownMenuContent>
                  </DropdownMenu>
                }
              />
            </SettingsRowGroup>
            {groups.map((group) => {
              const eigent = group === 'eigent';
              const codex = group === 'codex-subscription';
              const name = eigent
                ? 'Eigent'
                : codex
                  ? 'Codex'
                  : providerDefinition(group).name;
              const providerRecords = inventory.records.filter(
                (record) => record.provider_name === group
              );
              const records = providerRecords.filter((record) =>
                matches(`${name} ${record.model_type} ${record.id}`)
              );
              const visibleCloud = inventory.cloudModels.filter(
                (model) =>
                  !inventory.hidden.includes(model.id) &&
                  matches(`Eigent ${model.display_name}`)
              );
              const hiddenCloud = inventory.cloudModels.filter(
                (model) =>
                  inventory.hidden.includes(model.id) &&
                  matches(`Eigent ${model.display_name}`)
              );
              if (
                query &&
                !(eigent
                  ? visibleCloud.length || hiddenCloud.length
                  : codex
                    ? visibleCodexCount
                    : records.length)
              )
                return null;
              const closed = collapsed.includes(group);
              const enabledCloudCount = inventory.cloudModels.filter(
                (model) =>
                  !inventory.hidden.includes(model.id) &&
                  isCloudModelAvailable(model, planKey)
              ).length;
              const modelCount = eigent
                ? inventory.cloudAvailable
                  ? enabledCloudCount
                  : 0
                : codex
                  ? codexChoices.length
                  : providerRecords.length;
              return (
                <section
                  key={group}
                  aria-label={name}
                  className="overflow-hidden rounded-2xl bg-ds-neutral-default-default"
                >
                  <header className="flex flex-wrap items-center justify-between gap-ds-control-gap px-ds-card-inset py-ds-12">
                    <div className="flex min-w-0 items-center gap-ds-control-gap">
                      {logo(group)}
                      <div className="flex min-w-0 items-center gap-ds-8">
                        <DsText as="h2" role="body-large" weight="semibold">
                          {name}
                        </DsText>
                        <Badge
                          variant="secondary"
                          size="xs"
                          aria-label={
                            eigent
                              ? `${modelCount}/${inventory.cloudModels.length} ${t('setting.models')}`
                              : `${modelCount} ${t('setting.models')}`
                          }
                        >
                          {modelCount}
                          {eigent && (
                            <span className="text-ds-ink-muted-default">
                              /{inventory.cloudModels.length}
                            </span>
                          )}
                        </Badge>
                        {eigent && (
                          <Badge
                            variant="secondary"
                            size="xs"
                            tone={
                              credits === null
                                ? 'neutral'
                                : credits > 0
                                  ? 'success'
                                  : 'error'
                            }
                            aria-label={`${t('setting.credits')}: ${formattedCredits}`}
                          >
                            <span>{t('setting.credits')}:</span>
                            {creditsLoading ? (
                              <DsIcon
                                icon={LoaderCircle}
                                recipe="main-compact"
                                className="motion-safe:animate-spin"
                              />
                            ) : (
                              formattedCredits
                            )}
                          </Badge>
                        )}
                        {codex && codexBadge}
                      </div>
                    </div>
                    <div className="flex items-center gap-ds-8">
                      {eigent ? (
                        <Button
                          asChild
                          id="manage-eigent-account"
                          variant="secondary"
                          size="sm"
                          className="no-underline hover:no-underline"
                        >
                          <a href={`${SITE_URL}/dashboard`}>
                            {t('setting.manage-account')}
                            <DsIcon icon={ArrowUpRight} />
                          </a>
                        </Button>
                      ) : (
                        <Button
                          id={`add-model-${group}`}
                          variant="secondary"
                          size="sm"
                          onClick={() => setEditing({ provider: group })}
                        >
                          {!codex && <DsIcon icon={Plus} />}
                          {t(
                            codex
                              ? 'setting.manage'
                              : 'setting.model-list.add-model'
                          )}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        buttonContent="icon-only"
                        aria-label={name}
                        aria-expanded={!closed}
                        aria-controls={`models-${group}`}
                        onClick={() =>
                          setCollapsed((old) =>
                            closed
                              ? old.filter((id) => id !== group)
                              : [...old, group]
                          )
                        }
                      >
                        <DsIcon
                          icon={ChevronRight}
                          className={`transition-transform duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none ${closed ? '' : 'rotate-90'}`}
                        />
                      </Button>
                    </div>
                  </header>
                  {!closed && (
                    <div
                      id={`models-${group}`}
                      className="mx-ds-16 flex flex-col divide-y divide-ds-hairline-subtle-disabled border-x-0 border-t border-b-0 border-solid border-ds-hairline-subtle-default"
                    >
                      {eigent ? (
                        <>
                          {inventory.cloudAvailable &&
                            visibleCloud.map((model) => {
                              const available = isCloudModelAvailable(
                                model,
                                planKey
                              );
                              return (
                                <div key={model.id} className={modelRowClass}>
                                  <DsText
                                    className="min-w-0 flex-1 truncate"
                                    weight="medium"
                                  >
                                    {model.display_name}
                                  </DsText>
                                  {cloudDefault(model.id) && badge}
                                  {availabilityStatus(model)}
                                  <Switch
                                    size="sm"
                                    variant="outline"
                                    aria-label={model.display_name}
                                    checked={
                                      available ||
                                      previewEnabledModelId === model.id
                                    }
                                    disabled={
                                      available && cloudDefault(model.id)
                                    }
                                    onCheckedChange={(checked) =>
                                      setCloudModelVisibility(model, checked)
                                    }
                                  />
                                  {actions(
                                    model.display_name,
                                    <DropdownMenuItem
                                      disabled={
                                        cloudDefault(model.id) ||
                                        busy ||
                                        !available
                                      }
                                      onSelect={() => {
                                        auth.setCloudModelType(model.id);
                                        auth.setModelType('cloud');
                                      }}
                                    >
                                      {t('setting.set-as-default')}
                                    </DropdownMenuItem>
                                  )}
                                </div>
                              );
                            })}
                          {inventory.cloudAvailable &&
                            hiddenCloud.length > 0 && (
                              <>
                                {!query.trim() && (
                                  <Button
                                    variant="ghost"
                                    size="xl"
                                    textWeight="medium"
                                    className="group w-full justify-between hover:!bg-transparent active:scale-100"
                                    aria-expanded={showAllEigent}
                                    aria-controls="hidden-eigent-models"
                                    onClick={() =>
                                      setShowAllEigent((current) => !current)
                                    }
                                  >
                                    <span className="underline-offset-2 group-hover:underline">
                                      {t('setting.model-list.view-all-models')}
                                    </span>
                                    {showAllEigent ? (
                                      <DsIcon icon={ChevronDown} />
                                    ) : (
                                      <DsIcon icon={ChevronRight} />
                                    )}
                                  </Button>
                                )}
                                {(showAllEigent || Boolean(query.trim())) && (
                                  <div
                                    id="hidden-eigent-models"
                                    className="flex flex-col divide-y divide-ds-hairline-subtle-disabled"
                                  >
                                    {hiddenCloud.map((model) => {
                                      return (
                                        <div
                                          key={model.id}
                                          className={modelRowClass}
                                        >
                                          <DsText
                                            className="min-w-0 flex-1 truncate"
                                            weight="medium"
                                          >
                                            {model.display_name}
                                          </DsText>
                                          {availabilityStatus(model)}
                                          <Switch
                                            size="sm"
                                            variant="outline"
                                            aria-label={model.display_name}
                                            checked={
                                              previewEnabledModelId === model.id
                                            }
                                            onCheckedChange={(checked) =>
                                              setCloudModelVisibility(
                                                model,
                                                checked
                                              )
                                            }
                                          />
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </>
                            )}
                          {(!inventory.cloudAvailable ||
                            (!visibleCloud.length && !hiddenCloud.length)) && (
                            <DsText className="px-ds-8 py-ds-12 text-ds-ink-muted-default">
                              {t(
                                inventory.cloudAvailable
                                  ? 'setting.model-list.no-visible-models'
                                  : 'setting.model-list.cloud-unavailable'
                              )}
                            </DsText>
                          )}
                        </>
                      ) : codex ? (
                        <>
                          {visibleCodexChoices.map((choice) => (
                            <div key={choice.slug} className={modelRowClass}>
                              <DsText
                                className="min-w-0 flex-1 truncate"
                                weight="medium"
                                title={choice.slug}
                              >
                                {choice.name}
                              </DsText>
                              {codexDefault(choice.slug) && badge}
                              {modelStatus(inventory.codexConnected)}
                              {actions(
                                choice.name,
                                <DropdownMenuItem
                                  disabled={codexDefault(choice.slug)}
                                  onSelect={() => {
                                    auth.setCodexModelType(choice.slug);
                                    auth.setModelType('codex_subscription');
                                  }}
                                >
                                  {t('setting.set-as-default')}
                                </DropdownMenuItem>
                              )}
                            </div>
                          ))}
                          {codexListNote && (
                            <div className={modelRowClass}>
                              <DsText className="min-w-0 flex-1 text-ds-ink-muted-default">
                                {codexListNote}
                              </DsText>
                              <Button
                                variant="secondary"
                                size="xs"
                                disabled={inventory.codexModelsLoading}
                                onClick={() =>
                                  void inventory.refreshCodexModels()
                                }
                              >
                                {t('setting.refresh')}
                              </Button>
                            </div>
                          )}
                        </>
                      ) : (
                        records.map((record) => {
                          const configured = getProviderValid(record);
                          const keyNeeded = record.key_state === 'needed';
                          const hint = configurationHint(
                            record,
                            inventory.records
                          );
                          return (
                            <div key={record.id} className={modelRowClass}>
                              <DsText
                                weight="medium"
                                className={modelNameClass(configured)}
                              >
                                {record.model_type}
                                {hint && (
                                  <span className="font-normal text-ds-ink-muted-default">
                                    {` · ${hint}`}
                                  </span>
                                )}
                              </DsText>
                              {isDefault(record) && badge}
                              {modelStatus(configured, keyNeeded)}
                              {keyNeeded && (
                                <Button
                                  variant="secondary"
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                    setEditing({ provider: group, record })
                                  }
                                >
                                  {t('setting.model-list.enter-key')}
                                </Button>
                              )}
                              {actions(
                                record.model_type,
                                <>
                                  <DropdownMenuItem
                                    disabled={busy}
                                    onSelect={() =>
                                      setEditing({ provider: group, record })
                                    }
                                  >
                                    {t('setting.edit')}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={
                                      busy || isDefault(record) || !configured
                                    }
                                    onSelect={() => makeDefault(record)}
                                  >
                                    {t('setting.set-as-default')}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={busy || isDefault(record)}
                                    onSelect={() => {
                                      setError('');
                                      setDeleting(record);
                                    }}
                                  >
                                    {t('setting.delete')}
                                  </DropdownMenuItem>
                                </>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
          {query && !hasMatches && !inventory.loading && (
            <DsText className="text-ds-ink-muted-default">
              {t('setting.model-list.no-results')}
            </DsText>
          )}
        </SettingsSectionPage>
      </SettingsContentShell>
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!open && !configurationBusy) closeAddModelFlow();
        }}
      >
        <DialogContent
          size="md"
          overlayVariant="dimmed"
          showCloseButton={!configurationBusy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById('add-model-provider')?.focus();
          }}
        >
          <AnimatePresence initial={false} mode="wait">
            <motion.div
              key={editing ? `configure-${editing.provider}` : 'providers'}
              className="flex min-h-0 flex-1 flex-col"
              {...itemFadeMotion(shouldReduceMotion)}
            >
              {editing ? (
                providerDefinition(editing.provider).authMode ===
                'oauth_subscription' ? (
                  <CodexConfigurationContent
                    onClose={closeAddModelFlow}
                    onBack={returnToProviderSelection}
                    onBusyChange={setConfigurationBusy}
                  />
                ) : (
                  <ModelConfigurationContent
                    provider={providerDefinition(editing.provider)}
                    record={editing.record}
                    onClose={closeAddModelFlow}
                    onBack={returnToProviderSelection}
                    onBusyChange={setConfigurationBusy}
                  />
                )
              ) : (
                <>
                  <DialogHeader
                    title={t('setting.model-list.add-provider')}
                    subtitle={t('setting.model-list.provider-hint')}
                  />
                  <div className="scrollbar-always-visible flex min-h-0 flex-col gap-ds-control-gap overflow-y-auto p-ds-panel-inset">
                    <Input
                      autoFocus
                      aria-label={t('setting.model-list.search-providers')}
                      placeholder={t('setting.model-list.search-providers')}
                      value={providerQuery}
                      onChange={(event) => setProviderQuery(event.target.value)}
                    />
                    {availableProviders.map((provider) => (
                      <Button
                        key={provider.id}
                        variant="ghost"
                        size="lg"
                        className="shrink-0 justify-between active:scale-100"
                        onClick={() => {
                          setConfigurationBusy(false);
                          setEditing({
                            provider: provider.id,
                            returnToProviderSelection: true,
                          });
                        }}
                      >
                        <span className="flex items-center gap-ds-control-gap">
                          {logo(provider.id)}
                          {provider.name}
                        </span>
                        <DsIcon icon={Plus} />
                      </Button>
                    ))}
                    {!availableProviders.length && (
                      <DsText className="text-ds-ink-muted-default">
                        {t('setting.model-list.no-results')}
                      </DsText>
                    )}
                  </div>
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </DialogContent>
      </Dialog>
      {editing &&
        !adding &&
        (providerDefinition(editing.provider).authMode ===
        'oauth_subscription' ? (
          <CodexConfigurationDialog
            onClose={() => setEditing(null)}
            onBack={
              editing.returnToProviderSelection
                ? returnToProviderSelection
                : undefined
            }
          />
        ) : (
          <ModelConfigurationDialog
            key={editing.record?.id ?? editing.provider}
            provider={providerDefinition(editing.provider)}
            record={editing.record}
            onClose={() => setEditing(null)}
            onBack={
              editing.returnToProviderSelection
                ? returnToProviderSelection
                : undefined
            }
          />
        ))}
      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleting(null);
        }}
      >
        <DialogContent
          size="sm"
          overlayVariant="dimmed"
          showCloseButton={!busy}
        >
          <DialogHeader
            title={t('setting.model-list.remove-model')}
            subtitle={t('setting.model-list.remove-hint', {
              model: deleting?.model_type,
            })}
          />
          <div className="flex flex-col gap-ds-stack-related p-ds-panel-inset">
            {error && (
              <div role="alert">
                <DsText className="text-ds-text-error-default-default">
                  {error}
                </DsText>
              </div>
            )}
            <div className="flex justify-end gap-ds-control-gap">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setDeleting(null)}
              >
                {t('setting.cancel')}
              </Button>
              <Button
                variant="primary"
                tone="error"
                disabled={busy}
                onClick={remove}
              >
                {t('setting.delete')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
