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
import { Button } from '@/components/ui/button';
import { DsText } from '@/components/ui/ds-text';
import { Switch } from '@/components/ui/switch';
import { changeChannelChat, type ChannelChat } from '@/service/channelsApi';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface ChannelChatRowProps {
  channel: string;
  chat: ChannelChat;
  busy: boolean;
  change: (work: () => Promise<unknown>) => Promise<boolean>;
  onDisconnect: () => void;
}

/** One paired chat and what it may allow. */
export function ChannelChatRow({
  channel,
  chat,
  busy,
  change,
  onDisconnect,
}: ChannelChatRowProps) {
  const { t } = useTranslation();
  const switchId = useId();
  const [confirming, setConfirming] = useState(false);

  const setApproveAll = (approve_all: boolean) =>
    void change(() =>
      changeChannelChat(channel, chat.chat_id, { approve_all })
    );

  return (
    <li className="flex flex-wrap items-center justify-between gap-ds-12">
      <div className="min-w-0 flex-1">
        <DsText as="p" role="base" className="truncate" title={chat.name}>
          {chat.name}
        </DsText>
        <DsText as="p" role="meta" className="text-ds-ink-muted-default">
          {chat.approve_all
            ? t('setting.channels.allows-everything')
            : t('setting.channels.allows-files')}
        </DsText>
      </div>
      <div className="flex flex-wrap items-center gap-ds-12">
        <label
          htmlFor={switchId}
          className="flex items-center gap-ds-control-gap text-ds-text-base text-ds-ink-default-default"
        >
          {t('setting.channels.allow-every-action')}
          <Switch
            id={switchId}
            size="sm"
            checked={chat.approve_all}
            disabled={busy}
            onCheckedChange={(next) =>
              next ? setConfirming(true) : setApproveAll(false)
            }
          />
        </label>
        <Button
          type="button"
          variant="ghost"
          tone="error"
          size="sm"
          disabled={busy}
          aria-label={t('setting.channels.disconnect-chat', {
            name: chat.name,
          })}
          onClick={onDisconnect}
        >
          {t('setting.disconnect')}
        </Button>
      </div>
      <ConfirmModal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          setApproveAll(true);
        }}
        title={t('setting.channels.allow-title', { name: chat.name })}
        message={t('setting.channels.allow-message')}
        confirmText={t('setting.channels.allow-confirm')}
      />
    </li>
  );
}
