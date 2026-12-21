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

import { fetchConnectorProviders } from '@/api/connectors';
import { Button } from '@/components/ui/button';
import { DsIcon } from '@/components/ui/ds-icon';
import { openSettings } from '@/store/settingsStore';
import { Circle, CircleCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

interface GetStartedChecklistProps {
  accountKey: string;
  hasModel: boolean;
  onStart: () => void;
}

export function GetStartedChecklist({
  accountKey,
  hasModel,
  onStart,
}: GetStartedChecklistProps) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const dismissKey = `eigent.getStarted.dismissed.${accountKey}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(dismissKey) === '1';
    } catch {
      return false;
    }
  });
  const [connected, setConnected] = useState(false);

  // The composer can stay mounted behind Settings. Recheck on return.
  useEffect(() => {
    if (dismissed || pathname !== '/') return;
    let cancelled = false;
    void fetchConnectorProviders({ pageSize: 1 }, { isolated: true })
      .then(({ connected_count }) => {
        if (!cancelled) setConnected(connected_count > 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [dismissed, pathname]);

  if (dismissed) return null;
  const steps = [
    {
      label: t('layout.get-started-model'),
      done: hasModel,
      action: () => openSettings('models'),
    },
    {
      label: t('layout.get-started-connectors'),
      done: connected,
      action: () => openSettings('connectors'),
    },
    { label: t('layout.get-started-session'), done: false, action: onStart },
  ];
  return (
    <section
      aria-label={t('layout.get-started')}
      className="mt-ds-16 flex w-full flex-col gap-ds-4 rounded-ds-card bg-ds-neutral-default-default p-ds-8"
    >
      <div className="flex items-center justify-between pl-ds-12">
        <h2 className="m-0 text-ds-text-base font-semibold text-ds-ink-default-default">
          {t('layout.get-started')}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          buttonContent="icon-only"
          aria-label={t('layout.notification-panel-dismiss')}
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(dismissKey, '1');
            } catch {
              /* Keep it dismissed for this visit. */
            }
          }}
        >
          <DsIcon icon={X} aria-hidden />
        </Button>
      </div>
      <div className="flex flex-wrap gap-ds-4">
        {steps.map(({ label, done, action }) => (
          <Button
            key={label}
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-0 justify-start"
            onClick={action}
          >
            <DsIcon icon={done ? CircleCheck : Circle} aria-hidden />
            <span className="truncate">{label}</span>
            {done && <span className="sr-only">{t('layout.completed')}</span>}
          </Button>
        ))}
      </div>
    </section>
  );
}
