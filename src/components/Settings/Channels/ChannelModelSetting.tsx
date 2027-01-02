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
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useConfiguredModels } from '@/hooks/useConfiguredModels';
import {
  channelModelAccount,
  chooseChannelModel,
  isChannelModelChoice,
  type ChannelModelChoice,
} from '@/lib/channelModel';
import {
  configurationHint,
  providerDefinition,
  selectableConfiguredModels,
} from '@/lib/configuredModels';
import type { ChannelModelInfo } from '@/service/channelsApi';
import { useAuthStore } from '@/store/authStore';
import { useUsageNoticeStore } from '@/store/usageNoticeStore';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { SettingsRow, SettingsRowGroup } from '../SettingsRowGroup';

interface ChannelModelSettingProps {
  model: ChannelModelInfo;
  onChanged: () => Promise<void>;
}

/** The one model that every chat uses. */
export function ChannelModelSetting({
  model,
  onChanged,
}: ChannelModelSettingProps) {
  const { t } = useTranslation();
  const account = useAuthStore(channelModelAccount);
  const planKey = useUsageNoticeStore((state) => state.subscription?.plan_key);
  const { records, cloudModels, hidden, cloudAvailable, codexConnected } =
    useConfiguredModels();
  const [saving, setSaving] = useState(false);

  const groups = useMemo(() => {
    const choices = selectableConfiguredModels({
      records,
      cloudModels,
      hidden,
      cloudAvailable,
      codexConnected: false,
      codexModelType: '',
      planKey,
    }).filter(isChannelModelChoice);
    const byGroup = new Map<string, ChannelModelChoice[]>();
    for (const choice of choices) {
      byGroup.set(choice.group, [...(byGroup.get(choice.group) ?? []), choice]);
    }
    return Array.from(byGroup);
  }, [cloudAvailable, cloudModels, hidden, planKey, records]);

  const known = groups
    .flatMap(([, choices]) => choices)
    .some((choice) => choice.id === model.choice);

  const choose = async (id: string) => {
    const choice = groups
      .flatMap(([, choices]) => choices)
      .find((item) => item.id === id);
    if (!choice || saving) return;
    setSaving(true);
    try {
      await chooseChannelModel(choice, account);
      await onChanged();
    } catch (error) {
      console.error('Failed to change the model for chats:', error);
      toast.error(t('setting.channels.model-failed'));
    } finally {
      setSaving(false);
    }
  };

  const description = !model.configured
    ? t('setting.channels.model-missing')
    : codexConnected
      ? t('setting.channels.model-hint-codex')
      : t('setting.channels.model-hint');

  return (
    <SettingsRowGroup
      role="group"
      aria-label={t('setting.channels.model-title')}
    >
      <SettingsRow
        title={t('setting.channels.model-title')}
        description={description}
        action={
          <Select
            value={known ? (model.choice ?? '') : ''}
            onValueChange={(value) => void choose(value)}
            disabled={saving}
          >
            <SelectTrigger
              size="sm"
              variant="secondary"
              aria-label={t('setting.channels.model-title')}
              className="w-[280px] max-w-full"
            >
              <SelectValue
                placeholder={
                  model.label ?? t('setting.channels.model-placeholder')
                }
              />
            </SelectTrigger>
            <SelectContent fitTrigger>
              {groups.map(([group, choices]) => (
                <SelectGroup key={group}>
                  <SelectLabel>
                    {group === 'eigent'
                      ? 'Eigent'
                      : providerDefinition(group).name}
                  </SelectLabel>
                  {choices.map((choice) => {
                    const hint =
                      'record' in choice
                        ? configurationHint(choice.record, records)
                        : '';
                    return (
                      <SelectItem key={choice.id} value={choice.id}>
                        {hint ? `${choice.name} · ${hint}` : choice.name}
                      </SelectItem>
                    );
                  })}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsRowGroup>
  );
}
