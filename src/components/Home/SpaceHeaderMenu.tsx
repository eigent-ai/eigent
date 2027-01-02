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

import {
  pinSpaceOrChoose,
  usePinnedSpaceIds,
} from '@/components/Layout/AppRail/pinnedSpaces';
import { sidebarTabButtonClass } from '@/components/Layout/AppSidebar';
import { SpaceLocationDialog } from '@/components/SpaceHome/SpaceLocationDialog';
import { DeleteSpaceDialog } from '@/components/SpaceSidebar/DeleteSpaceDialog';
import {
  canRenameSpace,
  SpaceRenameDialog,
} from '@/components/SpaceSidebar/SpaceRenameDialog';
import { SpaceSwitchDropdown } from '@/components/SpaceSidebar/SpaceSwitchDropdown';
import AlertDialog from '@/components/ui/alertDialog';
import { Button } from '@/components/ui/button';
import { DsIcon } from '@/components/ui/ds-icon';
import { TooltipSimple } from '@/components/ui/tooltip';
import { WorkspaceVersionHistoryDialog } from '@/components/Workspace/WorkspaceVersionHistoryDialog';
import { useBrainConnections } from '@/hooks/useBrainConnections';
import { useDesktopShortcutPlatform } from '@/hooks/useDesktopShortcutPlatform';
import { useOpenSpaceHomeTab } from '@/hooks/useSpaceSwitch';
import { useWorkspaceSavePoint } from '@/hooks/useWorkspaceSavePoint';
import { getActiveSpaceTriggerLabel, isLegacySpace } from '@/lib/spaceLabel';
import { cn } from '@/lib/utils';
import {
  formatKeyboardShortcutKeys,
  getKeyboardShortcutById,
} from '@/shared/keyboardShortcuts';
import { useAuthStore } from '@/store/authStore';
import { useSpaceStore } from '@/store/spaceStore';
import { ChevronDown, Folder } from 'lucide-react';
import { forwardRef, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The Space's name. It shows in full whenever it fits; when the trigger runs
 * out of room it ends in an ellipsis and a tooltip shows the full name.
 */
function SpaceNameLabel({
  name,
  className,
}: {
  name: string;
  className: string;
}) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);

  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label) return;
    const measure = () =>
      setTruncated(label.scrollWidth > label.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(label);
    return () => observer.disconnect();
  }, [name]);

  return (
    <TooltipSimple
      content={name}
      enabled={truncated}
      side="bottom"
      align="start"
    >
      <span ref={labelRef} className={className}>
        {name}
      </span>
    </TooltipSimple>
  );
}

interface SpaceHeaderMenuProps {
  spaceId: string;
  /** The page menu includes Memory settings. The sidebar also allows deletion. */
  appearance?: 'header' | 'sidebar';
  /** Keep the sidebar in the current Space when opening its settings. */
  onOpenSpaceSettings?: () => void;
}

/**
 * The Space's name, opening its menu: rename, pin, the appearance's own
 * actions, and the active Space's save points.
 */
export const SpaceHeaderMenu = forwardRef<
  HTMLButtonElement,
  SpaceHeaderMenuProps
>(function SpaceHeaderMenu(
  { spaceId, appearance = 'header', onOpenSpaceSettings },
  ref
) {
  const { t } = useTranslation();
  const space = useSpaceStore((state) => state.spaces[spaceId] ?? null);
  const activeSpaceId = useSpaceStore((state) => state.activeSpaceId);
  const activeSpace = useSpaceStore((state) =>
    state.activeSpaceId ? (state.spaces[state.activeSpaceId] ?? null) : null
  );
  const unpinSpace = useSpaceStore((state) => state.unpinSpace);
  const pinned = usePinnedSpaceIds().includes(spaceId);
  const openSpaceHomeTab = useOpenSpaceHomeTab();
  const email = useAuthStore((state) => state.email);
  const userId = useAuthStore((state) => state.user_id);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);

  // Save points act on the active Space's folder, so they show only for it.
  // The save shortcut stays with the top bar, which is always mounted.
  const savePointsApply = spaceId === activeSpaceId;
  const versionHistory = useWorkspaceSavePoint({
    spaceId: activeSpaceId,
    space: activeSpace,
    email,
    userId,
  });
  const name = getActiveSpaceTriggerLabel(space?.name, t, {
    emptyLabelKey: 'layout.spaces-untitled',
  });
  const canRename = canRenameSpace(space);
  // With no other computer set up there is nothing to choose.
  const canChooseLocation =
    useBrainConnections().length > 0 &&
    space?.status === 'active' &&
    !isLegacySpace(space);
  const inSidebar = appearance === 'sidebar';
  const platform = useDesktopShortcutPlatform();
  const settingsShortcut = inSidebar
    ? getKeyboardShortcutById(platform, 'navigate-configuration')
    : undefined;
  const canDelete =
    inSidebar && space?.status === 'active' && !isLegacySpace(space);

  return (
    <>
      <AlertDialog
        isOpen={versionHistory.enableConfirmOpen}
        onClose={() => versionHistory.setEnableConfirmOpen(false)}
        onConfirm={() => {
          versionHistory.setEnableConfirmOpen(false);
          void versionHistory.enable(true);
        }}
        title={t('layout.workspace-version-enable-title')}
        message={t('layout.workspace-version-enable-message')}
        confirmText={t('layout.workspace-enable-version-history')}
        cancelText={t('layout.cancel')}
        confirmVariant="primary"
      />
      <WorkspaceVersionHistoryDialog
        open={versionHistoryOpen}
        onOpenChange={setVersionHistoryOpen}
        spaceId={activeSpaceId}
        email={email}
        userId={userId}
        actorId={userId == null ? email || 'local-user' : String(userId)}
      />
      <DeleteSpaceDialog
        spaceId={deleteOpen ? spaceId : null}
        onClose={() => setDeleteOpen(false)}
      />
      <SpaceRenameDialog
        spaceId={renameOpen ? spaceId : null}
        onClose={() => setRenameOpen(false)}
      />
      <SpaceLocationDialog
        spaceId={locationOpen ? spaceId : null}
        onClose={() => setLocationOpen(false)}
      />
      <SpaceSwitchDropdown
        contentSideOffset={6}
        onOpenChange={(open) => {
          if (open && savePointsApply && versionHistory.supported) {
            void versionHistory.loadStatus();
          }
        }}
        trigger={
          inSidebar ? (
            <button
              ref={ref}
              type="button"
              aria-haspopup="menu"
              aria-label={name}
              data-space-sidebar-menu
              className={cn(sidebarTabButtonClass(false), 'flex-1 gap-1')}
            >
              <SpaceNameLabel
                name={name}
                className="min-w-0 truncate text-ds-text-base font-semibold text-ds-ink-default-default"
              />
              <DsIcon
                icon={ChevronDown}
                className="shrink-0 text-ds-ink-subtle-default"
                aria-hidden
              />
            </button>
          ) : (
            <Button
              ref={ref}
              type="button"
              variant="ghost"
              size="sm"
              buttonRadius="full"
              className="min-w-0 shrink"
              aria-haspopup="menu"
              aria-label={name}
            >
              <DsIcon icon={Folder} className="shrink-0" aria-hidden />
              <SpaceNameLabel
                name={name}
                className="min-w-0 truncate !text-ds-text-base font-semibold text-ds-ink-default-default"
              />
              <DsIcon
                icon={ChevronDown}
                className="shrink-0 text-ds-ink-subtle-default"
                aria-hidden
              />
            </Button>
          )
        }
        activeSpaceId={spaceId}
        canRenameActiveSpace={canRename}
        onRenameSpace={() => {
          if (canRename) setRenameOpen(true);
        }}
        onOpenSpaceSettings={
          onOpenSpaceSettings ??
          (() => openSpaceHomeTab(spaceId, 'workspace-profile'))
        }
        spaceSettingsShortcut={
          settingsShortcut
            ? formatKeyboardShortcutKeys(settingsShortcut.keys)
            : undefined
        }
        onOpenMemorySettings={
          inSidebar ? undefined : () => openSpaceHomeTab(spaceId, 'memory')
        }
        onChooseLocation={
          canChooseLocation ? () => setLocationOpen(true) : undefined
        }
        onDeleteSpace={canDelete ? () => setDeleteOpen(true) : undefined}
        pinMenu={{
          pinned,
          onToggle: () => {
            if (pinned) unpinSpace(spaceId);
            else pinSpaceOrChoose(spaceId);
          },
        }}
        contentAlign="start"
        savePointMenu={
          savePointsApply && versionHistory.supported
            ? {
                loading:
                  versionHistory.loading || versionHistory.status === null,
                saving: versionHistory.saving,
                enabled: versionHistory.status?.enabled === true,
                unavailable: versionHistory.unavailable,
                needsAttention:
                  versionHistory.status?.enabled === true &&
                  (versionHistory.status.state !== 'ready' ||
                    versionHistory.status.diagnostics?.healthy === false),
                pendingCount:
                  versionHistory.status?.pending_managed_paths?.length || 0,
                pendingTruncated:
                  versionHistory.status?.pending_managed_paths_truncated ===
                  true,
                onEnable: versionHistory.requestEnable,
                onSave: versionHistory.save,
                onOpenHistory: () => setVersionHistoryOpen(true),
              }
            : undefined
        }
      />
    </>
  );
});
