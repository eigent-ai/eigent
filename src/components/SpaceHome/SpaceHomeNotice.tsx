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
import ConfirmModal from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { DsText } from '@/components/ui/ds-text';
import { useHost } from '@/host';
import { getFolderSpaceErrorMessage } from '@/lib/createSpaceFromFolder';
import { useSpaceHome } from '@/lib/spaceHome';
import { moveSpaceHomeHere } from '@/lib/spaceHomeClaims';
import { cn } from '@/lib/utils';
import type { Space } from '@/store/spaceStore';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

interface SpaceHomeNoticeProps {
  space: Space;
  /** Controls to keep beside the action, such as the Space picker. */
  leading?: ReactNode;
  className?: string;
}

/**
 * Stands in for the composer of a Space that is on another computer: it names
 * that computer and offers to use this one instead. Renders nothing otherwise.
 */
export function SpaceHomeNotice({
  space,
  leading,
  className,
}: SpaceHomeNoticeProps) {
  const { t } = useTranslation();
  const host = useHost();
  const home = useSpaceHome(space);
  const [confirming, setConfirming] = useState(false);
  const [moving, setMoving] = useState(false);
  if (home.place !== 'elsewhere') return null;

  const needsFolder = space.sourceType === 'folder';
  const moveHere = async () => {
    setConfirming(false);
    setMoving(true);
    try {
      await moveSpaceHomeHere({ spaceId: space.id, host });
    } catch (error) {
      console.error('[SpaceHomeNotice] Failed to move Space home:', error);
      toast.error(
        needsFolder
          ? getFolderSpaceErrorMessage(
              error,
              t,
              'layout.space-home-move-failed'
            )
          : t('layout.space-home-move-failed')
      );
    } finally {
      setMoving(false);
    }
  };

  return (
    <>
      <Alert
        role="note"
        data-space-home-notice
        className={cn('@container', className)}
      >
        <div className="flex flex-col gap-ds-12 @lg:flex-row @lg:items-center">
          <div className="min-w-0 flex-1 break-words">
            <DsText role="base" weight="medium">
              {home.name
                ? t('layout.space-home-notice-title', { device: home.name })
                : t('layout.space-home-notice-title-unknown')}
            </DsText>
            <DsText role="base" className="text-ds-ink-muted-default">
              {t(
                home.needsConnection
                  ? 'layout.space-home-notice-description-connection'
                  : 'layout.space-home-notice-description'
              )}
            </DsText>
          </div>
          <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-ds-control-gap self-end @lg:self-center">
            {leading}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={moving}
              onClick={() => setConfirming(true)}
            >
              {t('layout.space-home-use-this-computer')}
            </Button>
          </div>
        </div>
      </Alert>
      <ConfirmModal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => void moveHere()}
        title={t('layout.space-home-move-title')}
        message={t(
          needsFolder
            ? 'layout.space-home-move-folder-description'
            : 'layout.space-home-move-blank-description'
        )}
        confirmText={t(
          needsFolder
            ? 'layout.workspace-bundle-choose-folder'
            : 'layout.space-home-use-this-computer'
        )}
        confirmVariant="primary"
      />
    </>
  );
}
