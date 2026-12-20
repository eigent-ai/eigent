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

import { fetchGet, fetchPost } from '@/api/http';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DsIcon } from '@/components/ui/ds-icon';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { CircleAlert, Settings2 } from 'lucide-react';

import ellipseIcon from '@/assets/mcp/Ellipse-25.svg';
import { MCPEnvDialog } from '@/components/Settings/Connectors/components/MCPEnvDialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  useIntegrationManagement,
  type IntegrationItem,
} from '@/hooks/useIntegrationManagement';
import { getProxyBaseURL } from '@/lib';
import { OAuth } from '@/lib/oauth';
import { cn } from '@/lib/utils';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

type IntegrationListVariant = 'select' | 'manage';

interface IntegrationListProps {
  items: IntegrationItem[];
  variant?: IntegrationListVariant; // "select" for AddWorker, "manage" for Setting

  // Select mode props (AddWorker)
  addOption?: (mcp: any, isLocal: boolean) => void;
  onShowEnvConfig?: (mcp: any) => void;

  // Manage mode props (Setting)
  showSelect?: boolean;
  selectPlaceholder?: string;
  selectValue?: string;
  selectContent?: React.ReactNode;
  onSelectChange?: (value: string, item: IntegrationItem) => void;
  showConfigButton?: boolean;
  showInstallButton?: boolean;
  onConfigClick?: (item: IntegrationItem) => void;
  showStatusDot?: boolean;

  // Common props
  installedKeys?: string[];
  oauth?: OAuth | null;
  translationNamespace?: 'layout' | 'setting'; // For translation keys
  className?: string;
  /** Select mode: show a leading checkbox; use isIntegrationSelected + onToggleIntegration */
  selectWithCheckbox?: boolean;
  isIntegrationSelected?: (item: IntegrationItem) => boolean;
  onToggleIntegration?: (item: IntegrationItem, selected: boolean) => void;
}

export default function IntegrationList({
  items,
  variant = 'manage', // Default to manage mode for backward compatibility
  addOption,
  onShowEnvConfig,
  showSelect = false,
  selectPlaceholder = 'Select...',
  selectValue,
  selectContent,
  onSelectChange,
  showConfigButton = true,
  showInstallButton = true,
  onConfigClick,
  showStatusDot = true,
  installedKeys: _installedKeys = [],
  oauth: _oauth,
  translationNamespace = variant === 'select' ? 'layout' : 'setting',
  className: rootClassName,
  selectWithCheckbox = false,
  isIntegrationSelected,
  onToggleIntegration,
}: IntegrationListProps) {
  const { t } = useTranslation();
  const [showEnvConfig, setShowEnvConfig] = useState(false);
  const [activeMcp, setActiveMcp] = useState<any | null>(null);
  const isSelectMode = variant === 'select';

  // Connection status comes from the settings saved on this device, via the hook; they are session-cached so reopening this UI does not read them again on every mount.
  const {
    installed,
    fetchInstalled,
    saveEnvAndConfig,
    handleUninstall,
    createMcpFromItem,
  } = useIntegrationManagement(items);

  // Install handler - different logic for select vs manage mode
  const handleInstall = useCallback(
    async (item: IntegrationItem) => {
      console.log(item);
      const searchKey = isSelectMode ? 'EXA Search' : 'Search';

      if (item.key === searchKey || item.key === 'Lark' || item.key === 'RAG') {
        const mcp = createMcpFromItem(
          item,
          item.key === 'Lark' ? 15 : item.key === 'RAG' ? 16 : 13
        );
        if (isSelectMode) {
          onShowEnvConfig?.(mcp);
        } else {
          setActiveMcp(mcp);
          setShowEnvConfig(true);
        }
        return;
      }

      if (item.key === 'Google Calendar') {
        const mcp = createMcpFromItem(item, 14);
        if (isSelectMode) {
          onShowEnvConfig?.(mcp);
        } else {
          setActiveMcp(mcp);
          setShowEnvConfig(true);
        }
        return;
      }

      // LinkedIn uses server-side OAuth flow
      if (item.key === 'LinkedIn') {
        // Open LinkedIn OAuth login via the remote server (same pattern as other OAuth providers)
        const baseUrl = getProxyBaseURL();
        const oauthUrl = `${baseUrl}/api/v1/oauth/linkedin/login`;
        window.open(oauthUrl, '_blank', 'width=600,height=700');
        return;
      }

      if (installed[item.key]) return;
      await item.onInstall();
      // Only refresh in select mode
      if (isSelectMode) {
        await fetchInstalled();
      }
    },
    [
      installed,
      createMcpFromItem,
      isSelectMode,
      onShowEnvConfig,
      fetchInstalled,
    ]
  );

  // onConnect handler - different logic for select vs manage mode
  const onConnect = async (mcp: any) => {
    console.log('[IntegrationList onConnect] Starting for', mcp.key);

    // Refresh configs first to get latest state
    await fetchInstalled();

    // Save all environment variables
    await Promise.all(
      Object.keys(mcp.install_command.env).map(async (key) => {
        return saveEnvAndConfig(mcp.key, key, mcp.install_command.env[key]);
      })
    );

    // After saving env vars, handle Google Calendar authorization flow
    if (mcp.key === 'Google Calendar') {
      console.log(
        '[IntegrationList onConnect] Google Calendar detected, starting auth flow'
      );

      // Trigger install/authorization
      const calendarItem = items.find((item) => item.key === 'Google Calendar');
      try {
        if (calendarItem && calendarItem.onInstall) {
          await calendarItem.onInstall();
        } else {
          await fetchPost('/install/tool/google_calendar');
        }
      } catch (_) {}

      // Select mode: poll OAuth status
      if (isSelectMode) {
        console.log(
          '[IntegrationList onConnect] Starting OAuth status polling'
        );

        // 200 attempts × 1.5 seconds preserves the five-minute timeout
        // without reading the wall clock from the component callback.
        for (let attempt = 0; attempt < 200; attempt += 1) {
          try {
            const statusRes: any = await fetchGet(
              '/oauth/status/google_calendar'
            );
            console.log(
              '[IntegrationList onConnect] OAuth status:',
              statusRes?.status
            );

            if (statusRes?.status === 'success') {
              console.log(
                '[IntegrationList onConnect] Success! Closing dialog'
              );
              await fetchInstalled();
              onClose();
              return;
            }
            if (
              statusRes?.status === 'failed' ||
              statusRes?.status === 'cancelled'
            ) {
              console.log(
                '[IntegrationList onConnect] Failed/cancelled, keeping dialog open'
              );
              return;
            }
          } catch (err) {
            console.log('[IntegrationList onConnect] Polling error:', err);
          }
          await new Promise((r) => setTimeout(r, 1500));
        }
        console.log('[IntegrationList onConnect] Polling timeout');
        return;
      }
    }

    // Select mode: add to tools and close
    if (isSelectMode && addOption) {
      console.log(
        '[IntegrationList onConnect] Non-Google Calendar, closing immediately'
      );
      await fetchInstalled();
      addOption(mcp, true);
      onClose();
    } else {
      // Manage mode: just close
      await fetchInstalled();
      onClose();
    }
  };

  const onClose = () => {
    setShowEnvConfig(false);
    setActiveMcp(null);
  };

  const handleOpenConfig = useCallback(
    (item: IntegrationItem) => {
      // if external handler provided by parent, use it
      if (onConfigClick) {
        onConfigClick(item);
        return;
      }
      // default behavior: if item has env vars, open built-in MCP config dialog
      if (item?.env_vars && item.env_vars.length > 0) {
        const mcp = createMcpFromItem(item, -1);
        setActiveMcp(mcp);
        setShowEnvConfig(true);
      }
    },
    [onConfigClick, createMcpFromItem]
  );

  const COMING_SOON_ITEMS = useMemo(
    () => [
      'X(Twitter)',
      'WhatsApp',
      // "LinkedIn", // LinkedIn OAuth is now supported
      'Reddit',
      'Github',
    ],
    []
  );

  const sortedItems = useMemo(() => {
    const available = items.filter(
      (item) => !COMING_SOON_ITEMS.includes(item.name)
    );
    const comingSoon = items.filter((item) =>
      COMING_SOON_ITEMS.includes(item.name)
    );
    return [...available, ...comingSoon];
  }, [items, COMING_SOON_ITEMS]);

  // Determine container and item styles based on variant
  const containerClassName = isSelectMode
    ? 'space-y-3'
    : 'flex flex-col w-full items-start justify-start gap-4';

  const itemClassName = isSelectMode
    ? 'cursor-pointer gap-2 rounded-lg bg-ds-neutral-subtle-default px-3 py-2 min-h-0 flex w-full items-center justify-between'
    : 'w-full px-6 py-4 bg-ds-neutral-subtle-default rounded-2xl';

  const titleClassName = isSelectMode
    ? 'min-w-0 flex-1 text-sm font-bold leading-5 text-ds-ink-default-default sm:text-base line-clamp-2 break-words'
    : 'text-ds-text-title font-bold text-ds-ink-default-default';

  return (
    <div className={cn(containerClassName, rootClassName)}>
      <MCPEnvDialog
        showEnvConfig={showEnvConfig}
        onClose={onClose}
        onConnect={onConnect}
        activeMcp={activeMcp}
      ></MCPEnvDialog>
      {sortedItems.map((item) => {
        const isInstalled = !!installed[item.key];
        const isComingSoon = COMING_SOON_ITEMS.includes(item.name);
        const envCount = item.env_vars?.length ?? 0;
        const selectedForTool =
          selectWithCheckbox && isIntegrationSelected
            ? isIntegrationSelected(item)
            : false;
        const checkboxDisabled = isComingSoon || (!isInstalled && envCount > 0);

        return (
          <div key={item.key} className="w-full">
            <div
              className={itemClassName}
              onClick={
                isSelectMode
                  ? () => {
                      if (isComingSoon) return;
                      if (selectWithCheckbox && onToggleIntegration) {
                        if (isInstalled) {
                          onToggleIntegration(item, !selectedForTool);
                        } else if (envCount === 0) {
                          onToggleIntegration(item, !selectedForTool);
                        } else {
                          handleInstall(item);
                        }
                        return;
                      }
                      if (envCount === 0 || isInstalled) {
                        const normalizedToolkit =
                          item.name === 'Notion'
                            ? 'notion_mcp_toolkit'
                            : item.toolkit;
                        addOption?.(
                          { ...item, toolkit: normalizedToolkit },
                          true
                        );
                      } else {
                        handleInstall(item);
                      }
                    }
                  : undefined
              }
            >
              {isSelectMode ? (
                <div className="flex min-h-0 min-w-0 flex-1 items-center gap-2">
                  {selectWithCheckbox && (
                    <Checkbox
                      disabled={checkboxDisabled}
                      checked={selectedForTool}
                      onCheckedChange={(c) => {
                        if (c === 'indeterminate') return;
                        onToggleIntegration?.(item, c === true);
                      }}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={item.name}
                    />
                  )}
                  <span className={titleClassName}>{item.name}</span>
                </div>
              ) : (
                <div className="flex w-full flex-row items-center justify-between gap-xs">
                  <div className="flex flex-row items-center gap-xs">
                    {showStatusDot && (
                      <img
                        src={ellipseIcon}
                        alt="icon"
                        className="mr-2 h-3 w-3"
                        style={{
                          filter: isInstalled
                            ? 'grayscale(0%) brightness(0) saturate(100%) invert(41%) sepia(99%) saturate(749%) hue-rotate(81deg) brightness(95%) contrast(92%)'
                            : 'none',
                        }}
                      />
                    )}
                    <div className={titleClassName}>{item.name}</div>
                    <div className="flex items-center">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <DsIcon
                            icon={CircleAlert}
                            className="text-ds-ink-muted-default"
                          />
                        </TooltipTrigger>
                        <TooltipContent>
                          <div>{item.desc}</div>
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                  <div className="flex flex-row items-center gap-md">
                    {showConfigButton && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          handleOpenConfig(item);
                        }}
                      >
                        <DsIcon icon={Settings2} />
                        {t('setting.setting')}
                      </Button>
                    )}
                    {showInstallButton && (
                      <Button
                        type="button"
                        disabled={isComingSoon}
                        variant={
                          isComingSoon
                            ? 'ghost'
                            : isInstalled
                              ? 'outline'
                              : 'primary'
                        }
                        size="sm"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          return isInstalled
                            ? handleUninstall(item)
                            : handleInstall(item);
                        }}
                      >
                        {isComingSoon
                          ? t(`${translationNamespace}.coming-soon`)
                          : isInstalled
                            ? t(`${translationNamespace}.uninstall`)
                            : t(`${translationNamespace}.install`)}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {isSelectMode && envCount !== 0 && (
                <Button
                  disabled={isComingSoon}
                  variant={isInstalled ? 'secondary' : 'primary'}
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    return isInstalled
                      ? handleUninstall(item)
                      : handleInstall(item);
                  }}
                >
                  {isComingSoon
                    ? t(`${translationNamespace}.coming-soon`)
                    : isInstalled
                      ? t(`${translationNamespace}.uninstall`)
                      : t(`${translationNamespace}.install`)}
                </Button>
              )}
            </div>

            {!isSelectMode && showSelect && (
              <div className="mt-6 flex w-full flex-row items-center gap-md border-x-0 border-t-0 border-b-0 border-solid border-ds-hairline-default-default pt-6">
                <div className="flex w-full flex-row items-center justify-between gap-md">
                  <div className="text-ds-text-body-large text-ds-ink-default-default">
                    {' '}
                    Default {item.name}
                  </div>
                  <Select
                    {...(selectValue !== undefined && { value: selectValue })}
                    onValueChange={(v) => onSelectChange?.(v, item)}
                  >
                    <SelectTrigger size="default" className="w-[240px]">
                      <SelectValue placeholder={selectPlaceholder} />
                    </SelectTrigger>
                    <SelectContent className="z-100">
                      {selectContent ?? (
                        <>
                          <SelectItem value="more">
                            {t('dashboard.more-integrations', {
                              defaultValue: 'More integrations',
                            })}
                          </SelectItem>
                        </>
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
