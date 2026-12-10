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
import { Switch } from '@/components/ui/switch';
import { useHost } from '@/host';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { SettingsRow, SettingsRowGroup } from '../SettingsRowGroup';

/** Read by the backend at start; see backend/app/auth/cli_access.py. */
export const CLI_ACCESS_ENV_KEY = 'EIGENT_CLI_ACCESS';
const CLI_ACCESS_ON_VALUES = new Set(['1', 'true', 'yes', 'on']);

/**
 * Command line access for the `eigent` command (off by default). Installing
 * the command itself is a separate step: see docs/cli.md. Renders nothing
 * outside the desktop app.
 */
export function CommandLineSettings({ email }: { email: string }) {
  const { t } = useTranslation();
  const host = useHost();
  const api = host?.electronAPI;
  const supported = Boolean(
    api?.readGlobalEnv && api?.envWrite && api?.envRemove
  );

  const [loading, setLoading] = useState(true);
  const [accessOn, setAccessOn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);
  const restartHintId = useId();

  useEffect(() => {
    if (!supported || !api) return;
    let cancelled = false;
    void (async () => {
      try {
        const access = await api.readGlobalEnv(CLI_ACCESS_ENV_KEY);
        if (cancelled) return;
        const value = (access?.value ?? '').trim().toLowerCase();
        setAccessOn(CLI_ACCESS_ON_VALUES.has(value));
      } catch (error) {
        console.error('Failed to load command line access:', error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, supported]);

  if (!supported || !api) return null;

  const handleChange = async (next: boolean) => {
    if (loading || saving) return;
    setSaving(true);
    try {
      const result = next
        ? await api.envWrite(email, { key: CLI_ACCESS_ENV_KEY, value: '1' })
        : await api.envRemove(email, CLI_ACCESS_ENV_KEY);
      if (!result?.success) throw new Error('env update returned no success');
      setAccessOn(next);
      // Back to the value the running backend started with: no restart owed.
      setNeedsRestart((owed) => !owed);
    } catch (error) {
      console.error('Failed to change command line access:', error);
      toast.error(t('setting.cli-access-save-failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRowGroup role="group" aria-label={t('setting.cli-section')}>
      <SettingsRow
        title={t('setting.cli-access')}
        description={t('setting.cli-access-description')}
        action={
          loading ? (
            <Skeleton
              aria-label={t('setting.loading')}
              className="h-6 w-11 rounded-full"
            />
          ) : (
            <Switch
              aria-label={t('setting.cli-access')}
              aria-describedby={needsRestart ? restartHintId : undefined}
              checked={accessOn}
              disabled={saving}
              onCheckedChange={(value) => void handleChange(value)}
            />
          )
        }
      >
        {needsRestart ? (
          <div className="flex flex-wrap items-center justify-between gap-ds-control-gap">
            <div role="status">
              <DsText
                as="p"
                role="meta"
                id={restartHintId}
                className="text-ds-ink-muted-default"
              >
                {t('setting.cli-access-restart-hint')}
              </DsText>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => api.restartApp?.()}
              disabled={saving || !api.restartApp}
            >
              {t('setting.restart-to-apply')}
            </Button>
          </div>
        ) : null}
      </SettingsRow>
    </SettingsRowGroup>
  );
}
