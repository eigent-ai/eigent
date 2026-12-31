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
import {
  Dialog,
  DialogContent,
  DialogContentSection,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { DsText } from '@/components/ui/ds-text';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useBrainConnections } from '@/hooks/useBrainConnections';
import { useSpaceAttention } from '@/hooks/useSpaceAttention';
import { useHost } from '@/host';
import {
  brainIdOfConnection,
  refreshBrainIdentities,
  useConnectionStatusStore,
} from '@/lib/connections/identity';
import type { BrainConnection } from '@/lib/connections/registry';
import { getFolderSpaceErrorMessage } from '@/lib/createSpaceFromFolder';
import { useSpaceHome } from '@/lib/spaceHome';
import {
  ConnectedBrainUnavailableError,
  moveSpaceHomeHere,
  moveSpaceToConnection,
} from '@/lib/spaceHomeClaims';
import { LOCAL_CONNECTION_ID } from '@/store/connectionStore';
import { useSpaceStore, type Space } from '@/store/spaceStore';
import type { TFunction } from 'i18next';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

const connectionName = (connection: BrainConnection) =>
  connection.name || new URL(connection.endpoint).host;

function moveErrorMessage(
  error: unknown,
  t: TFunction,
  device: string | undefined
): string {
  if (error instanceof ConnectedBrainUnavailableError) {
    return error.reason === 'offline'
      ? t('layout.space-location-offline', { device })
      : t('layout.space-location-update', { device });
  }
  const status = (error as { status?: number } | null)?.status;
  if (device && status === 401) {
    return t('layout.space-location-refused', { device });
  }
  const message = getFolderSpaceErrorMessage(
    error,
    t,
    'layout.space-location-failed'
  );
  // That text names this device; the folder is on the other one.
  return device && message === t('layout.workspace-folder-unavailable')
    ? t('layout.space-location-folder-unavailable', { device })
    : message;
}

interface SpaceLocationDialogProps {
  /** The Space to place; `null` keeps the dialog closed. */
  spaceId: string | null;
  onClose: () => void;
}

/**
 * Chooses the computer a Space runs on: this one, or one that a connection
 * reaches. The choice is part of the Space, so every device follows it.
 */
export function SpaceLocationDialog({
  spaceId,
  onClose,
}: SpaceLocationDialogProps) {
  const space = useSpaceStore((state) =>
    spaceId ? (state.spaces[spaceId] ?? null) : null
  );
  // Mounted only while open, so each opening starts from where the Space is.
  return space ? (
    <OpenSpaceLocationDialog key={space.id} space={space} onClose={onClose} />
  ) : null;
}

function OpenSpaceLocationDialog({
  space,
  onClose,
}: {
  space: Space;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const labelId = useId();
  const connections = useBrainConnections();
  const statuses = useConnectionStatusStore((state) => state.byId);
  const home = useSpaceHome(space);
  const attention = useSpaceAttention()[space.id];
  const current =
    home.place === 'connected'
      ? home.connectionId
      : home.place === 'elsewhere'
        ? ''
        : LOCAL_CONNECTION_ID;
  const [target, setTarget] = useState(current);
  const [folder, setFolder] = useState('');
  const [checking, setChecking] = useState(true);
  const [moving, setMoving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void refreshBrainIdentities().finally(() => {
      if (mounted) setChecking(false);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const connection = connections.find(({ id }) => id === target);
  const device = connection && connectionName(connection);
  const needsFolder = Boolean(connection) && space.sourceType === 'folder';
  // A Task keeps running where it started; its Space can't leave under it.
  const busy = Boolean(attention?.running || attention?.waiting);
  const unusable =
    !connection || checking
      ? null
      : statuses[connection.id] === 'offline'
        ? t('layout.space-location-offline', { device })
        : brainIdOfConnection(connection.id)
          ? null
          : t('layout.space-location-update', { device });
  const problem =
    failure ?? (busy ? t('layout.space-location-busy') : unusable);

  const move = async () => {
    if (moving) return;
    setMoving(true);
    setFailure(null);
    try {
      const moved = connection
        ? await moveSpaceToConnection({
            spaceId: space.id,
            connectionId: connection.id,
            folderPath: folder,
          })
        : await moveSpaceHomeHere({ spaceId: space.id, host });
      if (moved) {
        toast.success(t('layout.space-location-done'));
        onClose();
      }
    } catch (error) {
      console.error('[SpaceLocationDialog] Failed to move Space:', error);
      setFailure(moveErrorMessage(error, t, device));
    } finally {
      setMoving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !moving && onClose()}>
      <DialogContent
        size="sm"
        overlayVariant="dimmed"
        showCloseButton={!moving}
        aria-describedby={undefined}
      >
        <DialogHeader
          title={t('layout.space-location-title')}
          subtitle={t('layout.space-location-description')}
        />
        <DialogContentSection className="flex min-w-0 flex-col gap-ds-12">
          <div className="flex min-w-0 flex-col gap-ds-6">
            <DsText id={labelId} role="meta" weight="semibold">
              {t('layout.space-location-label')}
            </DsText>
            <Select
              value={target}
              disabled={moving}
              onValueChange={(value) => {
                setTarget(value);
                setFailure(null);
              }}
            >
              <SelectTrigger
                wrapperClassName="w-full"
                aria-labelledby={labelId}
              >
                <SelectValue placeholder={home.name ?? undefined} />
              </SelectTrigger>
              <SelectContent fitTrigger>
                <SelectItem value={LOCAL_CONNECTION_ID}>
                  {t('layout.space-home-this-computer')}
                </SelectItem>
                {connections.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {connectionName(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {needsFolder && target !== current ? (
            <Input
              title={t('layout.space-location-folder-label')}
              aria-label={t('layout.space-location-folder-label')}
              note={t('layout.space-location-folder-note')}
              value={folder}
              disabled={moving}
              placeholder="/home/me/project"
              onChange={(event) => {
                setFolder(event.target.value);
                setFailure(null);
              }}
            />
          ) : null}
          {connection?.unencrypted ? (
            <Alert role="note" tone="warning">
              <DsText role="base">
                {t('layout.space-location-unencrypted', {
                  address: connection.endpoint,
                })}
              </DsText>
            </Alert>
          ) : null}
          <div role="status" aria-live="polite">
            {problem || (connection && checking) ? (
              <DsText
                role="base"
                className={
                  problem
                    ? 'text-ds-text-error-default-default'
                    : 'text-ds-ink-muted-default'
                }
              >
                {problem ?? t('layout.space-location-checking')}
              </DsText>
            ) : null}
          </div>
        </DialogContentSection>
        <DialogFooter
          showCancelButton
          showConfirmButton
          cancelButtonDisabled={moving}
          onCancel={onClose}
          confirmButtonText={t('layout.space-location-confirm')}
          confirmButtonDisabled={
            moving ||
            !target ||
            target === current ||
            busy ||
            Boolean(unusable) ||
            (Boolean(connection) && checking) ||
            (needsFolder && !folder.trim())
          }
          onConfirm={() => void move()}
        />
      </DialogContent>
    </Dialog>
  );
}
