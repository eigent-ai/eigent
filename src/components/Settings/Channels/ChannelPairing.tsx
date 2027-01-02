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
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useHost } from '@/host';
import {
  cancelPairingCode,
  createPairingCode,
  type ChannelInfo,
  type PairingCode,
} from '@/service/channelsApi';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

interface ChannelPairingProps {
  channel: ChannelInfo;
  onChanged: () => Promise<void>;
}

/** Lets one more chat in, with a code that works once. */
export function ChannelPairing({ channel, onChanged }: ChannelPairingProps) {
  const { t } = useTranslation();
  const host = useHost();
  const [code, setCode] = useState<PairingCode | null>(null);
  const [minutesLeft, setMinutesLeft] = useState(0);
  const [starting, setStarting] = useState(false);
  const [chatsBefore, setChatsBefore] = useState(0);
  const chatCount = channel.chats.length;

  // The code is used up as soon as a chat sent it.
  const paired = code !== null && chatCount > chatsBefore;

  useEffect(() => {
    if (!paired) return;
    setCode(null);
    toast.success(t('setting.channels.paired'));
  }, [paired, t]);

  useEffect(() => {
    if (!code) return;
    const endsAt = Date.now() + code.seconds_left * 1000;
    const update = () => {
      const left = endsAt - Date.now();
      if (left <= 0) setCode(null);
      else setMinutesLeft(Math.ceil(left / 60_000));
    };
    update();
    const timer = setInterval(update, 5000);
    return () => clearInterval(timer);
  }, [code]);

  const start = async () => {
    if (starting) return;
    setStarting(true);
    setChatsBefore(chatCount);
    try {
      setCode(await createPairingCode(channel.channel));
    } catch (error) {
      console.error('Failed to get a pairing code:', error);
      toast.error(t('setting.channels.pairing-failed'));
    } finally {
      setStarting(false);
      void onChanged();
    }
  };

  const close = () => {
    setCode(null);
    // Closing takes the code back, so a code nobody sees cannot be used.
    void cancelPairingCode(channel.channel).catch((error) =>
      console.error('Failed to cancel the pairing code:', error)
    );
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('setting.channels.copied'));
    } catch {
      toast.error(t('setting.channels.copy-failed'));
    }
  };

  const open = (url: string) => {
    if (host?.electronAPI?.openExternal) {
      void host.electronAPI.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <Popover
      open={code !== null}
      onOpenChange={(next) => (next ? void start() : close())}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={starting || channel.state !== 'connected'}
        >
          <DsIcon icon={Plus} />
          {t('setting.channels.add-chat')}
        </Button>
      </PopoverTrigger>
      {code ? (
        <PopoverContent
          align="end"
          aria-label={t('setting.channels.add-chat')}
          className="flex w-80 flex-col gap-ds-12 p-ds-16"
        >
          <DsText as="p" role="base">
            {t('setting.channels.pairing-hint', {
              account: channel.account ?? channel.label,
            })}
          </DsText>
          <DsText
            as="p"
            role="large"
            channel="code"
            weight="semibold"
            className="text-center tracking-widest select-all"
          >
            {code.code}
          </DsText>
          <DsText as="p" role="meta" className="text-ds-ink-muted-default">
            {t('setting.channels.pairing-warning', { minutes: minutesLeft })}
          </DsText>
          <div className="flex flex-wrap justify-end gap-ds-control-gap">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void copy(code.link ?? code.code)}
            >
              {code.link
                ? t('setting.channels.copy-link')
                : t('setting.channels.copy-code')}
            </Button>
            {code.link ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => open(code.link as string)}
              >
                {t('setting.channels.open-service', {
                  service: channel.label,
                })}
              </Button>
            ) : null}
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
