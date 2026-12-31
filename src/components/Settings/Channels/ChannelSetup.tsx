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
import { Input } from '@/components/ui/input';
import { useHost } from '@/host';
import type { ChannelInfo } from '@/service/channelsApi';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

/** Where a person gets what the fields ask for. */
const HELP_LINKS: Record<string, string> = {
  telegram: 'https://t.me/BotFather',
};

interface ChannelSetupProps {
  channel: ChannelInfo;
  busy: boolean;
  onConnect: (credentials: Record<string, string>) => Promise<void>;
  onCancel?: () => void;
}

/** What a chat service needs before it can be connected. */
export function ChannelSetup({
  channel,
  busy,
  onConnect,
  onCancel,
}: ChannelSetupProps) {
  const { t } = useTranslation();
  const host = useHost();
  const [values, setValues] = useState<Record<string, string>>({});
  const service = channel.label;
  const complete = channel.credentials.every((field) =>
    values[field.name]?.trim()
  );
  const help = HELP_LINKS[channel.channel];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (complete && !busy) void onConnect(values);
  };

  const openHelp = () => {
    if (host?.electronAPI?.openExternal) {
      void host.electronAPI.openExternal(help);
    } else {
      window.open(help, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <form className="flex flex-col gap-ds-12" onSubmit={submit}>
      <DsText as="p" role="base">
        {t(`setting.channels.${channel.channel}-setup`)}
      </DsText>
      {channel.credentials.map((field) => (
        <Input
          key={field.name}
          id={`channel-${channel.channel}-${field.name}`}
          title={t(`setting.channels.${channel.channel}-${field.name}`)}
          aria-label={t(`setting.channels.${channel.channel}-${field.name}`)}
          type={field.secret ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          value={values[field.name] ?? ''}
          onChange={(event) =>
            setValues((current) => ({
              ...current,
              [field.name]: event.target.value,
            }))
          }
        />
      ))}
      <DsText as="p" role="meta" className="text-ds-ink-muted-default">
        {t(
          channel.credentials.length
            ? 'setting.channels.consent'
            : 'setting.channels.consent-relayed',
          { service }
        )}
      </DsText>
      <div className="flex flex-wrap justify-end gap-ds-control-gap">
        {help ? (
          <Button type="button" variant="outline" size="sm" onClick={openHelp}>
            {t(`setting.channels.${channel.channel}-help`)}
          </Button>
        ) : null}
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onCancel}
          >
            {t('setting.cancel')}
          </Button>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!complete || busy}
        >
          {busy
            ? t('setting.channels.connecting')
            : t('setting.channels.connect')}
        </Button>
      </div>
    </form>
  );
}
