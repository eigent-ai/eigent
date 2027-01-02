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

import { Dialog, DialogContent, DialogHeader } from '@/components/ui/dialog';
import { needsUpdateNotice } from '@/hooks/useDesktopUpdater';
import { useHost } from '@/host';
import { useDesktopUpdateStore } from '@/store/updateStore';
import { useTranslation } from 'react-i18next';

/**
 * Says what happens when Eigent closes to install an update, before it does:
 * on macOS it reopens by itself, on Windows its installer opens instead. It has
 * no way to dismiss it: the install has started, and it goes away with the
 * window or when the update fails.
 */
export default function UpdateNoticeDialog() {
  const { t } = useTranslation();
  const platform = useHost()?.electronAPI?.getPlatform?.();
  const installing = useDesktopUpdateStore(
    (state) => state.phase === 'installing'
  );

  return (
    <Dialog open={installing && needsUpdateNotice(platform)}>
      <DialogContent
        role="alertdialog"
        size="sm"
        overlayVariant="dimmed"
        showCloseButton={false}
      >
        <DialogHeader
          title={t('update.installing-title', {
            defaultValue: 'Updating Eigent',
          })}
          subtitle={
            platform === 'win32'
              ? t('update.installing-description-windows', {
                  defaultValue:
                    'Eigent will close and its installer will open. The installer removes this version, then unpacks the new one, which can take a few minutes. Eigent opens again when you finish the installer.',
                })
              : t('update.installing-description', {
                  defaultValue:
                    "Eigent will close and reopen by itself in about a minute. Please don't open it yourself before then.",
                })
          }
        />
      </DialogContent>
    </Dialog>
  );
}
