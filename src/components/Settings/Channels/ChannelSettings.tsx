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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DsIcon } from '@/components/ui/ds-icon';
import { DsText } from '@/components/ui/ds-text';
import { Switch } from '@/components/ui/switch';
import { useHost } from '@/host';
import {
  changeChannel,
  disconnectChannel,
  disconnectChannelChat,
  type ChannelChat,
  type ChannelInfo,
} from '@/service/channelsApi';
import { useSpaceStore } from '@/store/spaceStore';
import { Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { SettingsRow, SettingsRowGroup } from '../SettingsRowGroup';
import { ChannelChatRow } from './ChannelChatRow';
import { ChannelPairing } from './ChannelPairing';
import { ChannelSetup } from './ChannelSetup';

interface ChannelSettingsProps {
  channel: ChannelInfo;
  onChanged: () => Promise<void>;
}

type Confirmation = { kind: 'channel' } | { kind: 'chat'; chat: ChannelChat };

/** Codes the backend sends that this window can say in the user's language. */
const KNOWN_PROBLEMS = new Set([
  'credential_refused',
  'credential_malformed',
  'used_elsewhere',
  'unreachable',
  'sign_in_needed',
  'not_offered',
  'internal',
]);

const folderName = (path: string) =>
  path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** One chat service: connecting it, where it works, and who may use it. */
export function ChannelSettings({ channel, onChanged }: ChannelSettingsProps) {
  const { t } = useTranslation();
  const host = useHost();
  const spaces = useSpaceStore((state) => state.spaces);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const service = channel.label;
  const needsCredentials = channel.credentials.length > 0;
  // Without a credential, turning the channel on is all the setup there is.
  const isSetUp = needsCredentials
    ? channel.credentials.every((field) => field.is_set)
    : channel.enabled || channel.chats.length > 0;
  // A credential that the service refused has to be typed again.
  const isRefused = channel.problem_code?.startsWith('credential_') ?? false;
  const showSetup = !isSetUp || editing || (isRefused && channel.enabled);

  /** Make one change, then show what the backend made of it. */
  const change = async (work: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    try {
      await work();
      return true;
    } catch (error) {
      console.error('Failed to change a channel:', error);
      toast.error(t('setting.channels.change-failed'));
      return false;
    } finally {
      await onChanged();
      setBusy(false);
    }
  };

  const folders = channel.folders.map((folder) => folder.path);
  const setFolders = (next: string[]) =>
    change(() => changeChannel(channel.channel, { folders: next }));

  const spaceOf = (path: string) =>
    Object.values(spaces).find((space) => space.rootPath === path);
  const available = useMemo(
    () =>
      Object.values(spaces).filter(
        (space) =>
          space.status !== 'archived' &&
          space.rootPath &&
          !channel.folders.some((folder) => folder.path === space.rootPath)
      ),
    [channel.folders, spaces]
  );

  const chooseFolder = async () => {
    const result = await host?.electronAPI?.selectFile?.({
      properties: ['openDirectory'],
    });
    const path = result?.files?.[0]?.filePath;
    if (result?.success && path && !folders.includes(path)) {
      await setFolders([...folders, path]);
    }
  };

  const status = t(`setting.channels.state-${channel.state}`, {
    account: channel.account ?? service,
    service,
  });
  const problem = channel.problem_code
    ? KNOWN_PROBLEMS.has(channel.problem_code)
      ? t(`setting.channels.problem-${channel.problem_code}`, { service })
      : channel.problem
    : null;

  const confirm = () => {
    const current = confirmation;
    setConfirmation(null);
    if (!current) return;
    void change(async () => {
      if (current.kind === 'channel') {
        setEditing(false);
        await disconnectChannel(channel.channel);
      } else {
        await disconnectChannelChat(channel.channel, current.chat.chat_id);
      }
    });
  };

  return (
    <SettingsRowGroup role="group" aria-label={service}>
      <SettingsRow
        title={service}
        description={
          <span role="status">
            {isSetUp ? status : t('setting.channels.not-set-up')}
          </span>
        }
        action={
          isSetUp ? (
            <Switch
              aria-label={t('setting.channels.turn-on', { service })}
              checked={channel.enabled}
              disabled={busy}
              onCheckedChange={(enabled) =>
                void change(() => changeChannel(channel.channel, { enabled }))
              }
            />
          ) : null
        }
      >
        {problem || showSetup || isSetUp ? (
          <div className="flex flex-col gap-ds-12">
            {problem ? (
              <DsText
                as="p"
                role="base"
                className="text-ds-text-error-default-default"
              >
                {problem}
              </DsText>
            ) : null}
            {showSetup ? (
              <ChannelSetup
                channel={channel}
                busy={busy}
                onCancel={editing ? () => setEditing(false) : undefined}
                onConnect={async (credentials) => {
                  const saved = await change(() =>
                    changeChannel(channel.channel, {
                      enabled: true,
                      credentials,
                    })
                  );
                  if (saved) setEditing(false);
                }}
              />
            ) : (
              <div className="flex flex-wrap gap-ds-control-gap">
                {needsCredentials ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setEditing(true)}
                  >
                    {t(`setting.channels.${channel.channel}-change-credential`)}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  tone="error"
                  size="sm"
                  disabled={busy}
                  onClick={() => setConfirmation({ kind: 'channel' })}
                >
                  {t('setting.channels.disconnect', { service })}
                </Button>
              </div>
            )}
          </div>
        ) : null}
      </SettingsRow>

      {isSetUp ? (
        <SettingsRow
          title={t('setting.channels.spaces-title')}
          description={
            folders.length
              ? t('setting.channels.spaces-hint')
              : t('setting.channels.spaces-missing')
          }
          action={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                >
                  <DsIcon icon={Plus} />
                  {t('setting.channels.add-space')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {available.map((space) => (
                  <DropdownMenuItem
                    key={space.id}
                    onSelect={() =>
                      void setFolders([...folders, space.rootPath as string])
                    }
                  >
                    {space.name}
                  </DropdownMenuItem>
                ))}
                {available.length > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  disabled={!host?.electronAPI?.selectFile}
                  onSelect={() => void chooseFolder()}
                >
                  {t('setting.channels.choose-folder')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          }
        >
          {channel.folders.length ? (
            <ul className="m-0 flex list-none flex-col gap-ds-4 p-0">
              {channel.folders.map((folder) => {
                const name =
                  spaceOf(folder.path)?.name ?? folderName(folder.path);
                return (
                  <li
                    key={folder.path}
                    className="flex min-w-0 items-center gap-ds-control-gap"
                  >
                    <div className="min-w-0 flex-1">
                      <DsText as="p" role="base" className="truncate">
                        {name}
                      </DsText>
                      <DsText
                        as="p"
                        role="meta"
                        className="truncate text-ds-ink-muted-default"
                        title={folder.path}
                      >
                        {folder.problem
                          ? t('setting.channels.folder-unusable', {
                              path: folder.path,
                            })
                          : folder.path}
                      </DsText>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      buttonContent="icon-only"
                      disabled={busy}
                      aria-label={t('setting.channels.remove-space', { name })}
                      onClick={() =>
                        void setFolders(
                          folders.filter((path) => path !== folder.path)
                        )
                      }
                    >
                      <DsIcon icon={X} />
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </SettingsRow>
      ) : null}

      {isSetUp ? (
        <SettingsRow
          title={t('setting.channels.chats-title')}
          description={
            channel.chats.length
              ? t('setting.channels.chats-hint')
              : t('setting.channels.chats-empty')
          }
          action={<ChannelPairing channel={channel} onChanged={onChanged} />}
          actionClassName="max-w-full"
        >
          {channel.chats.length ? (
            <ul className="m-0 flex list-none flex-col gap-ds-12 p-0">
              {channel.chats.map((chat) => (
                <ChannelChatRow
                  key={chat.chat_id}
                  channel={channel.channel}
                  chat={chat}
                  busy={busy}
                  change={change}
                  onDisconnect={() => setConfirmation({ kind: 'chat', chat })}
                />
              ))}
            </ul>
          ) : null}
        </SettingsRow>
      ) : null}

      <ConfirmModal
        isOpen={confirmation !== null}
        onClose={() => setConfirmation(null)}
        onConfirm={confirm}
        title={
          confirmation?.kind === 'chat'
            ? t('setting.channels.disconnect-chat-title', {
                name: confirmation.chat.name,
              })
            : t('setting.channels.disconnect-title', { service })
        }
        message={
          confirmation?.kind === 'chat'
            ? t('setting.channels.disconnect-chat-message')
            : t('setting.channels.disconnect-message')
        }
        confirmText={t('setting.disconnect')}
        confirmTone="error"
      />
    </SettingsRowGroup>
  );
}
