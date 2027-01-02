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
import { DsText } from '@/components/ui/ds-text';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchChannels, type ChannelsInfo } from '@/service/channelsApi';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingsRow, SettingsRowGroup } from '../SettingsRowGroup';
import SettingsSectionPage from '../SettingsSectionPage';
import { ChannelModelSetting } from './ChannelModelSetting';
import { ChannelSettings } from './ChannelSettings';

const REFRESH_INTERVAL_MS = 3000;

/** The channels, read again while the page is open: chats pair by themselves. */
function useChannels() {
  const [info, setInfo] = useState<ChannelsInfo | null>(null);
  const [failed, setFailed] = useState(false);
  // An answer that was asked for before a change must not undo it on screen.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await fetchChannels();
      if (request !== latest.current) return;
      setInfo(next);
      setFailed(false);
    } catch (error) {
      if (request !== latest.current) return;
      console.error('Failed to load channels:', error);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, REFRESH_INTERVAL_MS);
    return () => {
      latest.current += 1;
      clearInterval(timer);
    };
  }, [refresh]);

  return { info, failed, refresh };
}

export default function Channels() {
  const { t } = useTranslation();
  const { info, failed, refresh } = useChannels();

  if (!info) {
    return (
      <SettingsSectionPage>
        {failed ? (
          <SettingsRowGroup role="alert">
            <SettingsRow
              title={t('setting.channels.load-failed')}
              description={t('setting.channels.load-failed-hint')}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refresh()}
                >
                  {t('setting.channels.try-again')}
                </Button>
              }
            />
          </SettingsRowGroup>
        ) : (
          <Skeleton
            aria-label={t('setting.loading')}
            className="h-32 w-full rounded-2xl"
          />
        )}
      </SettingsSectionPage>
    );
  }

  return (
    <SettingsSectionPage>
      <DsText as="p" role="base" className="px-4 text-ds-ink-muted-default">
        {t('setting.channels.intro')}
      </DsText>
      {info.channels.map((channel) => (
        <ChannelSettings
          key={channel.channel}
          channel={channel}
          onChanged={refresh}
        />
      ))}
      <ChannelModelSetting model={info.model} onChanged={refresh} />
    </SettingsSectionPage>
  );
}
