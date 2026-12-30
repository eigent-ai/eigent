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

import { Badge } from '@/components/ui/badge';
import { DsText } from '@/components/ui/ds-text';
import useAppVersion from '@/hooks/use-app-version';
import { useDesktopUpdateStore } from '@/store/updateStore';
import { useTranslation } from 'react-i18next';

/**
 * The installed and the latest released version, so people can tell whether
 * their Eigent is up to date. The top bar keeps the button that updates it.
 * Only the desktop app has a version to show.
 */
export default function HomeVersionStatus() {
  const { t } = useTranslation();
  const installedVersion = useAppVersion();
  const latestVersion = useDesktopUpdateStore((state) => state.latestVersion);
  const checkFailed = useDesktopUpdateStore((state) => state.checkFailed);
  const updateAvailable = useDesktopUpdateStore(
    (state) => state.phase !== 'idle' && state.phase !== 'checking'
  );

  if (!installedVersion) return null;

  const renderStatus = () => {
    if (updateAvailable) {
      return (
        <Badge variant="secondary" tone="information" size="xs">
          {t('update.new-version-available')}
        </Badge>
      );
    }
    if (checkFailed) return <span>{t('update.update-check-failed')}</span>;
    if (!latestVersion) {
      return <span>{t('update.checking-for-updates')}</span>;
    }
    // Any other pair stays without a verdict: a test build can be newer than
    // the latest release, and a release can need a newer operating system.
    if (latestVersion === installedVersion) {
      return (
        <Badge variant="secondary" tone="success" size="xs">
          {t('update.up-to-date')}
        </Badge>
      );
    }
    return null;
  };

  return (
    <DsText
      as="div"
      role="meta"
      data-home-version-status
      className="col-span-full flex min-h-ds-20 min-w-0 flex-wrap items-center gap-x-ds-12 gap-y-ds-4 text-ds-ink-muted-default tabular-nums"
    >
      <span>
        {t('update.installed-version', { version: installedVersion })}
      </span>
      {latestVersion ? (
        <span>{t('update.latest-version', { version: latestVersion })}</span>
      ) : null}
      {renderStatus()}
    </DsText>
  );
}
