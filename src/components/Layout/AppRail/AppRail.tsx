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

import { useHomeVisitTracking } from '@/components/Home/homeVisit';
import { useAppCommand } from '@/components/Layout/AppCommandProvider';
import { APP_SHELL_RAIL_WIDTH_PX } from '@/components/Layout/AppShellLayout';
import { SidebarTooltipProvider } from '@/components/Layout/AppSidebar/SidebarTooltip';
import {
  canRenameSpace,
  SpaceRenameDialog,
} from '@/components/SpaceSidebar/SpaceRenameDialog';
import { UserMenu } from '@/components/TopBar/UserMenu';
import { DsIcon } from '@/components/ui/ds-icon';
import { ShortcutTooltipContent } from '@/components/ui/shortcut-tooltip';
import { useSpaceAttention } from '@/hooks/useSpaceAttention';
import { useOpenSpaceHomeTab, useSpaceSwitch } from '@/hooks/useSpaceSwitch';
import { SESSION_WINDOW_ROUTE } from '@/lib/sessionWindows';
import { isHomePagePath, isSettingsPagePath } from '@/lib/shellRoutes';
import { spaceEmoji } from '@/lib/spaceEmoji';
import { getActiveSpaceTriggerLabel } from '@/lib/spaceLabel';
import { APP_COMMAND, PINNED_SPACE_COMMANDS } from '@/shared/appCommands';
import { usePageTabStore, type ShellPlace } from '@/store/pageTabStore';
import { openSettings, useSettingsStore } from '@/store/settingsStore';
import { useSpaceStore } from '@/store/spaceStore';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Cable, House, Settings, Sparkles } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { matchPath, useLocation } from 'react-router-dom';
import { AppRailButton } from './AppRailButton';
import { pinSpaceOrChoose, usePinnedSpaceIds } from './pinnedSpaces';
import { PinnedSpacesChooser } from './PinnedSpacesChooser';
import { SpaceRailTile } from './SpaceRailTile';
import { SpaceRailTileMenu } from './SpaceRailTileMenu';

/** Pages drawn without the app shell: sign-in and a Session's own window. */
const RAIL_HIDDEN_ROUTES = ['/login', '/signup', SESSION_WINDOW_ROUTE];

/**
 * The rail belongs to the main shell only. The install screen covers the
 * shell, and sign-in and Session windows never render it.
 */
export function shouldShowAppRail(
  pathname: string,
  installScreenVisible: boolean
): boolean {
  if (installScreenVisible) return false;
  return !RAIL_HIDDEN_ROUTES.some((path) =>
    matchPath({ path, end: true }, pathname)
  );
}

export type AppRailPlace = 'home' | 'space' | 'settings';

/** `/` is Home or the Space view, whichever place the shell last showed. */
export function getAppRailPlace(
  pathname: string,
  shellPlace: ShellPlace = 'space'
): AppRailPlace | null {
  if (pathname === '/') return shellPlace;
  if (isHomePagePath(pathname)) return 'home';
  if (isSettingsPagePath(pathname)) return 'settings';
  return null;
}

/**
 * The window's places, under the top bar and left of every page: Home, up to
 * ten pinned Spaces, the active Space when it isn't pinned, the pin chooser,
 * Models, Connectors, Settings and the account menu. It shares the top bar
 * surface and stays when the page sidebar folds.
 */
function AppRail() {
  const { t } = useTranslation();
  const location = useLocation();
  const executeAppCommand = useAppCommand();
  const { openSpaceView } = useSpaceSwitch();
  const openSpaceHomeTab = useOpenSpaceHomeTab();
  const attention = useSpaceAttention();
  const pinnedIds = usePinnedSpaceIds();
  const spaces = useSpaceStore((state) => state.spaces);
  const activeSpaceId = useSpaceStore((state) => state.activeSpaceId);
  const unpinSpace = useSpaceStore((state) => state.unpinSpace);
  const moveSpacePin = useSpaceStore((state) => state.moveSpacePin);
  const [renameSpaceId, setRenameSpaceId] = useState<string | null>(null);
  const reduceMotion = useReducedMotion();
  const shellPlace = usePageTabStore((state) => state.shellPlace);
  const place = getAppRailPlace(location.pathname, shellPlace);
  const lastSection = useSettingsStore((state) => state.activeSection);
  const settingsTab =
    place === 'settings'
      ? (new URLSearchParams(location.search).get('tab') ?? lastSection)
      : null;
  const modelsSelected = settingsTab === 'models';
  const connectorsSelected = settingsTab === 'connectors';
  useHomeVisitTracking(place === 'home');

  const openHome = useCallback(() => {
    executeAppCommand(APP_COMMAND.navigateHome);
  }, [executeAppCommand]);

  // Keep the gear distinct from sections with their own rail buttons.
  const openSettingsPage = useCallback(() => {
    openSettings(
      lastSection === 'connectors' || lastSection === 'models'
        ? 'settings'
        : undefined
    );
  }, [lastSection]);

  const homeLabel = t('layout.home');
  const settingsLabel = t('layout.settings');
  const activeSpace = activeSpaceId ? spaces[activeSpaceId] : undefined;
  const showActiveTile =
    activeSpace !== undefined && !pinnedIds.includes(activeSpace.id);

  const renderTile = (spaceId: string, pinIndex: number) => {
    const space = spaces[spaceId];
    if (!space) return null;
    const pinned = pinIndex >= 0;
    return (
      // A new pin settles into place once; dots changing never move tiles.
      <motion.div
        key={spaceId}
        className="w-full shrink-0"
        initial={reduceMotion ? false : { opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
      >
        <SpaceRailTile
          name={getActiveSpaceTriggerLabel(space.name, t)}
          emoji={spaceEmoji(space)}
          pinned={pinned}
          selected={place === 'space' && spaceId === activeSpaceId}
          attention={attention[spaceId]}
          shortcutId={
            pinned && pinIndex < PINNED_SPACE_COMMANDS.length
              ? PINNED_SPACE_COMMANDS[pinIndex]
              : undefined
          }
          onClick={() => openSpaceView(spaceId)}
          menu={
            <SpaceRailTileMenu
              pinned={pinned}
              canRename={canRenameSpace(space)}
              pinIndex={pinIndex}
              pinCount={pinnedIds.length}
              onOpen={() => openSpaceView(spaceId)}
              onTogglePin={() => {
                if (pinned) unpinSpace(spaceId);
                else pinSpaceOrChoose(spaceId);
              }}
              onRename={() => setRenameSpaceId(spaceId)}
              onOpenSpaceSettings={() =>
                openSpaceHomeTab(spaceId, 'workspace-profile')
              }
              onMove={(toIndex) => moveSpacePin(spaceId, toIndex)}
            />
          }
        />
      </motion.div>
    );
  };

  return (
    <nav
      aria-label={t('layout.app-navigation')}
      data-app-rail
      data-ds-enter-step="2"
      className="flex h-full min-h-0 shrink-0 flex-col items-center gap-ds-4 overflow-hidden pt-10 pb-ds-8"
      style={{ width: APP_SHELL_RAIL_WIDTH_PX }}
    >
      <SpaceRenameDialog
        spaceId={renameSpaceId}
        onClose={() => setRenameSpaceId(null)}
      />
      {/* One tooltip for the whole rail, as in the sidebar: it slides from
          item to item instead of closing and reopening. */}
      <SidebarTooltipProvider>
        {/* The sidebar's first row sits below the shell's top inset (`py-ds-4`),
          so Home starts there too and lines up with it. */}
        <div className="w-full shrink-0 pt-ds-4">
          <AppRailButton
            label={homeLabel}
            tooltip={
              <ShortcutTooltipContent
                label={homeLabel}
                shortcutId="navigate-home"
              />
            }
            selected={place === 'home'}
            onClick={openHome}
          >
            <DsIcon icon={House} aria-hidden />
          </AppRailButton>
        </div>

        <span
          aria-hidden
          className="my-ds-2 w-ds-24 shrink-0 border-x-0 border-y-0 border-t-ds-hairline border-solid border-ds-hairline-subtle-default"
        />

        {/* Only Space tiles scroll when the rail runs out of height. */}
        <div
          data-app-rail-spaces
          className="scrollbar-hide flex min-h-0 w-full flex-col items-center gap-ds-4 overflow-x-hidden overflow-y-auto"
        >
          <AnimatePresence initial={false}>
            {pinnedIds.map((spaceId, index) => renderTile(spaceId, index))}
            {showActiveTile ? renderTile(activeSpace.id, -1) : null}
          </AnimatePresence>
        </div>
        <PinnedSpacesChooser />

        <div className="min-h-0 flex-1" />

        <AppRailButton
          label={t('setting.models')}
          selected={modelsSelected}
          onClick={() => openSettings('models')}
        >
          <DsIcon icon={Sparkles} aria-hidden />
        </AppRailButton>
        <AppRailButton
          label={t('layout.connectors')}
          selected={connectorsSelected}
          onClick={() => openSettings('connectors')}
        >
          <DsIcon icon={Cable} aria-hidden />
        </AppRailButton>

        <AppRailButton
          label={settingsLabel}
          tooltip={
            <ShortcutTooltipContent
              label={settingsLabel}
              shortcutId="settings"
            />
          }
          selected={
            place === 'settings' && !modelsSelected && !connectorsSelected
          }
          onClick={openSettingsPage}
        >
          <DsIcon icon={Settings} aria-hidden />
        </AppRailButton>

        <div className="flex w-full shrink-0 justify-center">
          <UserMenu />
        </div>
      </SidebarTooltipProvider>
    </nav>
  );
}

export default memo(AppRail);
