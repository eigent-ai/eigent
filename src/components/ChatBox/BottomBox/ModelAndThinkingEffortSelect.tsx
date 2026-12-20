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

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import { DS_FOCUS_RING } from '@/components/ui/semanticProps';
import { useConfiguredModels } from '@/hooks/useConfiguredModels';
import { codexUsageSummary } from '@/lib/codexUsage';
import {
  codexChoiceId,
  configurationHint,
  providerCategory,
  providerDefinition,
  selectableConfiguredModels,
} from '@/lib/configuredModels';
import { configuredModelName, modelDisplayName } from '@/lib/modelDisplayName';
import { getProviderValid } from '@/lib/providerStatus';
import {
  parseSpaceModelChoice,
  setSpaceModelChoice,
  SPACE_MODEL_METADATA_KEY,
} from '@/lib/spaceModelChoice';
import { cn } from '@/lib/utils';
import {
  getModelImage,
  needsInvertModelImage,
} from '@/shared/modelProviderImages';
import { useAuthStore } from '@/store/authStore';
import { useCloudModelStore } from '@/store/cloudModelStore';
import {
  codexUsageKey,
  useCodexSubscriptionStore,
} from '@/store/codexSubscriptionStore';
import { useProjectRuntimeStore } from '@/store/projectRuntimeStore';
import { openSettings } from '@/store/settingsStore';
import { useSpaceStore } from '@/store/spaceStore';
import { useUsageNoticeStore } from '@/store/usageNoticeStore';
import { ThinkingEffort, type ThinkingEffortType } from '@/types/constants';
import { Check } from 'lucide-react';
import type { ChangeEvent, KeyboardEvent, MouseEvent } from 'react';
import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface ModelAndThinkingEffortSelectProps {
  thinkingEffort: ThinkingEffortType | undefined;
  onThinkingEffortChange?: (effort: ThinkingEffortType | undefined) => void;
  disabled?: boolean;
  projectId?: string | null;
  /**
   * The Space whose default model a projectless composer reads and writes.
   * Defaults to the active Space; a Space's page passes its own.
   */
  spaceId?: string | null;
  readOnly?: boolean;
  className?: string;
}
type Selection = {
  modelType: 'cloud' | 'custom' | 'local' | 'codex_subscription';
  cloud_model_type?: string;
  codex_model_type?: string;
  provider_id?: number;
  model_platform?: string;
  model_type?: string;
};
type Option = {
  id: string;
  name: string;
  detail: string;
  group: string;
  selection: Selection;
};
const EFFORTS = [
  ThinkingEffort.LOW,
  ThinkingEffort.MEDIUM,
  ThinkingEffort.HIGH,
  ThinkingEffort.XHIGH,
  ThinkingEffort.MAX,
] as const;
const EFFORT_THUMB_SIZE_CLASSES = [
  'size-ds-16',
  'size-ds-20',
  'size-ds-24',
  'size-ds-control-sm',
  'size-ds-control-md',
] as const;

// Exact track silhouette from Figma node 8118:10461, isolated from its frame.
const THINKING_EFFORT_TRACK_PATH =
  'M115 68C115 61.3011 120.297 55.8013 126.992 55.5503L488.019 42.0118C502.754 41.4592 515 53.2548 515 68C515 82.7452 502.754 94.5408 488.019 93.9882L126.992 80.4497C120.297 80.1987 115 74.6989 115 68Z';

const triggerShellClass = cn(
  'rounded-xl px-2 py-1 inline-flex max-w-[min(100%,320px)] shrink-0 items-center gap-ds-8',
  'bg-ds-neutral-subtle-default text-ds-ink-default-default'
);

function sliderPosition(index: number) {
  const ratio = index / (EFFORTS.length - 1);
  const percentage = ratio * 100;
  const edgeOffset = 0.875 - ratio * 1.75;
  return `calc(${percentage}% + ${edgeOffset}rem)`;
}

interface ThinkingEffortSliderProps {
  value: ThinkingEffortType | undefined;
  onValueChange: (value: ThinkingEffortType) => void;
  getLabel: (value: ThinkingEffortType) => string;
  ariaLabel: string;
  defaultLabel: string;
}

function ThinkingEffortSlider({
  value,
  onValueChange,
  getLabel,
  ariaLabel,
  defaultLabel,
}: ThinkingEffortSliderProps) {
  const trackClipId = useId().replaceAll(':', '');
  const selectedIndex = value === undefined ? -1 : EFFORTS.indexOf(value);
  const inputIndex = selectedIndex < 0 ? 2 : selectedIndex;
  const fillPercentage =
    selectedIndex < 0 ? 0 : (selectedIndex / (EFFORTS.length - 1)) * 100;

  const changeValue = (event: ChangeEvent<HTMLInputElement>) => {
    const next = EFFORTS[Number(event.target.value)];
    if (next) onValueChange(next);
  };

  const selectDefaultHigh = (event: MouseEvent<HTMLInputElement>) => {
    if (value !== undefined || event.currentTarget.valueAsNumber !== 2) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const position = (event.clientX - bounds.left) / bounds.width;
    if (position >= 0.375 && position <= 0.625)
      onValueChange(ThinkingEffort.HIGH);
  };

  const keepSliderKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      [
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ].includes(event.key)
    ) {
      event.stopPropagation();
    }
  };

  return (
    <div className="px-2 pb-2">
      <div className="relative h-8">
        <input
          type="range"
          min={0}
          max={EFFORTS.length - 1}
          step={1}
          value={inputIndex}
          aria-label={ariaLabel}
          aria-valuetext={value === undefined ? defaultLabel : getLabel(value)}
          onChange={changeValue}
          onClick={selectDefaultHigh}
          onKeyDown={keepSliderKeys}
          className="peer absolute inset-0 z-20 m-0 h-full w-full cursor-pointer opacity-0"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/2 h-7 -translate-y-1/2 rounded-full ring-offset-2 ring-offset-ds-neutral-subtle-default peer-focus-visible:ring-2 peer-focus-visible:ring-ds-ring-focus"
        >
          <svg
            className="absolute inset-0 size-full"
            viewBox="115 42 400 52"
            preserveAspectRatio="none"
          >
            <defs>
              <clipPath id={trackClipId}>
                <path d={THINKING_EFFORT_TRACK_PATH} />
              </clipPath>
            </defs>
            <path
              className="fill-ds-bg-neutral-default-default"
              d={THINKING_EFFORT_TRACK_PATH}
            />
            {selectedIndex >= 0 && (
              <rect
                x="115"
                y="42"
                height="52"
                width={(400 * fillPercentage) / 100}
                clipPath={`url(#${trackClipId})`}
                className="fill-ds-accent-strong-default transition-[width] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
              />
            )}
          </svg>
          {EFFORTS.map((effort, index) => (
            <span
              key={effort}
              className="absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ds-neutral-subtle-default"
              style={{ left: sliderPosition(index) }}
            />
          ))}
        </div>
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border border-x border-y border-solid border-ds-hairline-subtle-default bg-ds-neutral-default-default shadow-ds-elevation-control transition-[left,width,height] duration-[160ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
            EFFORT_THUMB_SIZE_CLASSES[inputIndex]
          )}
          style={{ left: sliderPosition(inputIndex) }}
        />
      </div>
    </div>
  );
}

export function ModelAndThinkingEffortSelect({
  thinkingEffort,
  onThinkingEffortChange,
  disabled,
  projectId,
  spaceId: spaceIdOverride,
  readOnly = false,
  className,
}: ModelAndThinkingEffortSelectProps) {
  const { t } = useTranslation();
  const inventory = useConfiguredModels();
  const auth = useAuthStore();
  const [modelSubmenuTrigger, setModelSubmenuTrigger] =
    useState<HTMLDivElement | null>(null);
  const [modelSubmenuContent, setModelSubmenuContent] =
    useState<HTMLDivElement | null>(null);
  const [modelSubmenuAlignOffset, setModelSubmenuAlignOffset] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const fetchCodexUsage = useCodexSubscriptionStore(
    (state) => state.fetchUsage
  );
  const codexUsage = useCodexSubscriptionStore((state) =>
    auth.email && inventory.codexActiveAccountId
      ? state.usageByAccount[
          codexUsageKey(auth.email, inventory.codexActiveAccountId)
        ]?.usage
      : undefined
  );
  // The Codex group shows the plan usage of the account runs use. It is read
  // when the menu opens, and again once a minute has passed.
  useEffect(() => {
    if (
      menuOpen &&
      auth.email &&
      inventory.codexConnected &&
      inventory.codexActiveAccountId
    )
      void fetchCodexUsage(auth.email, inventory.codexActiveAccountId);
  }, [
    menuOpen,
    auth.email,
    inventory.codexConnected,
    inventory.codexActiveAccountId,
    fetchCodexUsage,
  ]);
  const planKey = useUsageNoticeStore((state) => state.subscription?.plan_key);
  const getCloudName = useCloudModelStore((state) => state.getModelDisplayName);
  const effectiveCloudId = useCloudModelStore((state) =>
    state.getEffectiveModelId(auth.cloud_model_type)
  );
  const setProjectModel = useProjectRuntimeStore(
    (state) => state.setProjectModel
  );
  const runtimeSelection = useProjectRuntimeStore((state) =>
    projectId ? state.projects[projectId]?.metadata?.modelSelection : null
  );
  const runtimeSpaceDefaultPending = useProjectRuntimeStore((state) => {
    const session = projectId ? state.projects[projectId] : null;
    return Boolean(
      session?.metadata?.spaceModelDefaultPending &&
      session.spaceId &&
      !session.spaceId.startsWith('legacy_')
    );
  });
  const storedSelection = useSpaceStore((state) => {
    if (!projectId) return null;
    const spaceId = state.projectIdIndex[projectId];
    return spaceId
      ? state.projectsBySpaceId[spaceId]?.[projectId]?.metadata?.modelSelection
      : null;
  });
  const runtimeSpaceId = useProjectRuntimeStore((state) =>
    projectId ? state.projects[projectId]?.spaceId : undefined
  );
  const spaceId = useSpaceStore((state) =>
    projectId
      ? (runtimeSpaceId ?? state.projectIdIndex[projectId])
      : (spaceIdOverride ?? state.activeSpaceId)
  );
  const rawSpaceChoice = useSpaceStore((state) =>
    spaceId
      ? state.spaces?.[spaceId]?.metadata?.[SPACE_MODEL_METADATA_KEY]
      : null
  );
  useLayoutEffect(() => {
    if (!modelSubmenuTrigger || !modelSubmenuContent) return;
    const updateAlignOffset = () => {
      const triggerHeight = modelSubmenuTrigger.offsetHeight;
      const contentHeight = modelSubmenuContent.offsetHeight;
      setModelSubmenuAlignOffset(Math.round(triggerHeight - contentHeight));
    };
    updateAlignOffset();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateAlignOffset);
    observer.observe(modelSubmenuTrigger);
    observer.observe(modelSubmenuContent);
    return () => observer.disconnect();
  }, [modelSubmenuContent, modelSubmenuTrigger]);
  const pinned = projectId ? (runtimeSelection ?? storedSelection) : null;
  // A new Session starts on its Space's model; an older unpinned Session
  // keeps following the global default, as it does at launch.
  const spaceChoice =
    !projectId || runtimeSpaceDefaultPending
      ? parseSpaceModelChoice(rawSpaceChoice)
      : null;
  const spaceDefaultPending = Boolean(
    projectId && !pinned && !spaceChoice && runtimeSpaceDefaultPending
  );
  const preferred = inventory.records.find(
    (record) =>
      record.prefer && providerCategory(record.provider_name) === auth.modelType
  );
  const selection: Selection = pinned ??
    spaceChoice ?? {
      modelType: auth.modelType,
      cloud_model_type: effectiveCloudId ?? undefined,
      codex_model_type: auth.codex_model_type,
      provider_id: preferred?.id,
      model_type: preferred?.model_type,
    };
  const selectedId = spaceDefaultPending
    ? ''
    : selection.modelType === 'cloud'
      ? `cloud:${selection.cloud_model_type}`
      : selection.modelType === 'codex_subscription'
        ? codexChoiceId(selection.codex_model_type ?? '')
        : `provider:${selection.provider_id}`;
  const selectedRecord = inventory.records.find(
    (record) => record.id === selection.provider_id
  );
  const selectedName =
    selection.modelType === 'cloud'
      ? getCloudName(selection.cloud_model_type ?? '')
      : selection.modelType === 'codex_subscription'
        ? (inventory.codexModels.find(
            (model) => model.slug === selection.codex_model_type
          )?.display_name ?? modelDisplayName(selection.codex_model_type))
        : selectedRecord
          ? [
              configuredModelName(
                selectedRecord,
                inventory.records.filter(getProviderValid)
              ),
              configurationHint(selectedRecord, inventory.records),
            ]
              .filter(Boolean)
              .join(' · ')
          : modelDisplayName(selection.model_type);
  const effortLabel = t(
    thinkingEffort === undefined
      ? 'setting.default'
      : `layout.thinking-effort-${thinkingEffort}`
  );
  const modelLabel = spaceDefaultPending
    ? t('layout.space-default-model')
    : selectedName || t('setting.not-configured');
  const triggerLabel = `${modelLabel}, ${effortLabel}`;
  const options: Option[] = selectableConfiguredModels({
    ...inventory,
    codexModelType: auth.codex_model_type,
    planKey,
  }).map((option) => ({
    id: option.id,
    name: option.name,
    detail:
      'record' in option
        ? configurationHint(option.record, inventory.records)
        : '',
    group: option.group,
    selection:
      'cloudModel' in option
        ? { modelType: 'cloud', cloud_model_type: option.cloudModel.id }
        : 'record' in option
          ? {
              modelType: providerCategory(option.record.provider_name),
              provider_id: option.record.id,
              model_platform: option.record.provider_name,
              model_type: option.record.model_type,
            }
          : {
              modelType: 'codex_subscription',
              codex_model_type: option.codexModel,
            },
  }));
  // A pick changes this Session and its Space's later new Sessions. Only
  // Settings > Models changes the global default.
  function choose(option: Option) {
    if (projectId) setProjectModel(projectId, option.selection);
    void setSpaceModelChoice(spaceId, option.selection);
  }
  if (readOnly)
    return (
      <DsText
        as="span"
        className={cn('inline-flex items-center gap-ds-8', className)}
        title={triggerLabel}
      >
        <span className="min-w-0 truncate">{modelLabel}</span>
        <span className="shrink-0 text-ds-ink-muted-default">
          {effortLabel}
        </span>
      </DsText>
    );
  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            triggerShellClass,
            'min-w-0 cursor-pointer border-0 border-x-0 border-y-0 text-left',
            'justify-start font-semibold transition-colors',
            'hover:bg-ds-neutral-default-default active:shadow-ds-elevation-control-pressed data-[state=open]:bg-ds-neutral-default-default',
            DS_FOCUS_RING,
            'focus-visible:ring-offset-ds-neutral-subtle-default',
            'disabled:pointer-events-none disabled:opacity-50',
            className
          )}
          aria-label={`${t('setting.select-model')}: ${triggerLabel}`}
          title={triggerLabel}
        >
          <span className="min-w-0 truncate text-left !text-ds-text-meta text-ds-ink-default-default">
            {modelLabel}
          </span>
          <span className="shrink-0 !text-ds-text-meta font-medium text-ds-ink-muted-default">
            {effortLabel}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="top"
        sideOffset={4}
        collisionPadding={12}
        avoidCollisions
        className="w-[280px] max-w-[var(--radix-dropdown-menu-content-available-width)] overflow-hidden"
      >
        {onThinkingEffortChange && (
          <>
            <div className="flex items-center justify-between gap-2 px-2 py-1">
              <span className="text-ds-text-meta font-semibold text-ds-ink-default-default">
                {t('layout.thinking-effort-label')}: {effortLabel}
              </span>
              <Button
                variant="ghost"
                size="xs"
                disabled={thinkingEffort === undefined}
                onClick={() => onThinkingEffortChange(undefined)}
              >
                {t('setting.reset')}
              </Button>
            </div>
            <ThinkingEffortSlider
              value={thinkingEffort}
              onValueChange={onThinkingEffortChange}
              getLabel={(effort) => t(`layout.thinking-effort-${effort}`)}
              ariaLabel={t('layout.thinking-effort-label')}
              defaultLabel={t('setting.default')}
            />
            <DropdownMenuSeparator />
          </>
        )}
        <div className="flex items-center justify-between gap-2 px-2 py-1">
          <span className="text-ds-text-meta font-semibold text-ds-ink-default-default">
            {t('setting.models')}
          </span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setMenuOpen(false);
              openSettings('models');
            }}
          >
            {t('setting.model-list.add-more')}
          </Button>
        </div>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            ref={setModelSubmenuTrigger}
            className="min-h-ds-control-lg"
          >
            <span className="min-w-0 flex-1 truncate">{modelLabel}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            ref={setModelSubmenuContent}
            alignOffset={modelSubmenuAlignOffset}
            sideOffset={6}
            collisionPadding={12}
            avoidCollisions
            className="scrollbar-always-visible max-h-96 w-max max-w-[var(--radix-dropdown-menu-content-available-width)] overflow-y-auto"
          >
            {inventory.loading && (
              <DropdownMenuLabel>{t('setting.loading')}</DropdownMenuLabel>
            )}
            {inventory.error && (
              <DropdownMenuItem onSelect={inventory.refresh}>
                {t('setting.model-list.load-error')} ·{' '}
                {t('setting.model-list.retry')}
              </DropdownMenuItem>
            )}
            {[...new Set(options.map((option) => option.group))].map(
              (group, groupIndex) => {
                const groupName =
                  group === 'eigent'
                    ? 'Eigent'
                    : providerDefinition(group).name;
                const providerImageId = group === 'eigent' ? 'cloud' : group;
                const providerImage = getModelImage(providerImageId);
                return (
                  <div key={group}>
                    {groupIndex > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuGroup aria-label={groupName}>
                      <DropdownMenuLabel className="truncate px-2 py-1.5 font-normal text-ds-ink-muted-default">
                        <span className="flex w-full items-center gap-ds-6 text-ds-text-meta font-medium">
                          {providerImage && (
                            <img
                              src={providerImage}
                              alt=""
                              className={cn(
                                'size-ds-16 shrink-0 object-contain',
                                needsInvertModelImage(
                                  providerImageId,
                                  auth.appearance
                                ) && 'invert'
                              )}
                            />
                          )}
                          <span className="min-w-0 truncate">{groupName}</span>
                          {group === 'codex-subscription' &&
                            codexUsageSummary(codexUsage, t) && (
                              <span className="ml-auto shrink-0 font-normal">
                                {codexUsageSummary(codexUsage, t)}
                              </span>
                            )}
                        </span>
                      </DropdownMenuLabel>
                      {options
                        .filter((option) => option.group === group)
                        .map((option) => (
                          <DropdownMenuItem
                            key={option.id}
                            role="menuitemradio"
                            aria-checked={selectedId === option.id}
                            onSelect={() => choose(option)}
                          >
                            <DsText
                              as="span"
                              className="min-w-0 flex-1 truncate"
                            >
                              {option.name}
                              {option.detail && (
                                <span className="text-ds-ink-muted-default">
                                  {` · ${option.detail}`}
                                </span>
                              )}
                            </DsText>
                            {selectedId === option.id && (
                              <DsIcon
                                icon={Check}
                                className="text-ds-accent-default-default"
                              />
                            )}
                          </DropdownMenuItem>
                        ))}
                    </DropdownMenuGroup>
                  </div>
                );
              }
            )}
            {!options.length && !inventory.loading && !inventory.error && (
              <DropdownMenuLabel>
                {t('setting.not-configured')}
              </DropdownMenuLabel>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
