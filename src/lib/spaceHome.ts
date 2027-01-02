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

import { getDesktopDevice, type DesktopDevice } from '@/lib/desktopIdentity';
import { isLegacySpace, isLocalWorkspaceSpace } from '@/lib/spaceLabel';
import type { Space } from '@/store/spaceStore';
import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { create } from 'zustand';

/**
 * The computer a Space's folder is on, kept in the Space's metadata. The
 * server lists every Space on every computer, but only this one can run its
 * Tasks. Spaces from before it was recorded are claimed, see `spaceHomeClaims`.
 */
export const SPACE_HOME_METADATA_KEY = 'homeDevice';

/**
 * An Eigent that serves other computers states an id that starts with this
 * (`brain_id`, docs/channel-protocol.md); the id of a computer does not.
 */
const BRAIN_ID_PREFIX = 'brain_';

/** Metadata that names a folder of this computer and must not leave it. */
const LOCAL_WORKSPACE_METADATA_KEYS = [
  'localWorkspaceRoot',
  'localWorkspaceSource',
];

interface SpaceHomeState {
  /** This computer; null in a browser, and until Electron has answered. */
  device: DesktopDevice | null;
  /** Spaces with Sessions that this computer's Brain has never run. */
  usedElsewhere: Record<string, true>;
  /**
   * The Brains on other machines that this device has a connection to, by the
   * id each one states (`@/lib/connections`).
   */
  brains?: Record<string, ConnectedBrain>;
}

export interface ConnectedBrain {
  connectionId: string;
  /** The name of the connection, or its address when it has none. */
  name: string;
}

export const useSpaceHomeStore = create<SpaceHomeState>(() => ({
  device: null,
  usedElsewhere: {},
  brains: {},
}));

export type SpaceHome =
  | {
      /**
       * `unknown` keeps the behaviour from before homes were recorded: a
       * browser, a legacy Space, or a Space that no computer has claimed yet.
       */
      place: 'here' | 'elsewhere' | 'unknown';
      /** Name of the other computer, when it is recorded. */
      name?: string;
      /** Node platform of the other computer, recorded or read from the path. */
      platform?: string;
      /**
       * That Eigent serves other computers: a connection to it, not opening
       * the app there, is what lets this device run Tasks in the Space.
       */
      needsConnection?: boolean;
    }
  | {
      /** On another computer that this device reaches through a connection. */
      place: 'connected';
      connectionId: string;
      name: string;
      platform?: string;
    };

const UNKNOWN_HOME: SpaceHome = { place: 'unknown' };

export function getRecordedSpaceHome(
  space: Pick<Space, 'metadata'>
): DesktopDevice | null {
  const value = space.metadata?.[SPACE_HOME_METADATA_KEY];
  if (typeof value !== 'object' || value === null) return null;
  const { id, name, platform } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  return {
    id,
    name: typeof name === 'string' ? name.trim() : '',
    platform: typeof platform === 'string' ? platform : '',
  };
}

/** The other operating system a folder path belongs to, if it can't be ours. */
function foreignPathPlatform(
  rootPath: string,
  platform: string
): { foreign: boolean; platform?: string } {
  const windowsPath = /^([a-z]:[\\/]|\\\\)/i.test(rootPath);
  if (windowsPath) {
    return { foreign: platform !== 'win32', platform: 'win32' };
  }
  if (platform !== 'win32' || !rootPath.startsWith('/')) {
    return { foreign: false };
  }
  return {
    foreign: true,
    platform: rootPath.startsWith('/Users/') ? 'darwin' : undefined,
  };
}

export function resolveSpaceHome(
  space: Space | null | undefined,
  state: SpaceHomeState = useSpaceHomeStore.getState()
): SpaceHome {
  const { device, usedElsewhere, brains } = state;
  if (!space || isLegacySpace(space)) return UNKNOWN_HOME;

  const recorded = getRecordedSpaceHome(space);
  const brain = recorded && brains?.[recorded.id];
  if (brain) {
    return {
      place: 'connected',
      connectionId: brain.connectionId,
      name: brain.name,
      platform: recorded.platform || undefined,
    };
  }
  if (!device) return UNKNOWN_HOME;
  if (recorded) {
    return recorded.id === device.id
      ? { place: 'here' }
      : {
          place: 'elsewhere',
          name: recorded.name || undefined,
          platform: recorded.platform || undefined,
          ...(recorded.id.startsWith(BRAIN_ID_PREFIX)
            ? { needsConnection: true }
            : {}),
        };
  }

  // A blank Space's root is a folder this computer made, never one to judge.
  const rootPath =
    space.homeRootPath ??
    (space.sourceType === 'blank' ? null : space.rootPath);
  if (rootPath) {
    const path = foreignPathPlatform(rootPath, device.platform);
    if (path.foreign) return { place: 'elsewhere', platform: path.platform };
  }
  return usedElsewhere[space.id] ? { place: 'elsewhere' } : UNKNOWN_HOME;
}

/**
 * The folder and files of this Space are on another computer, whether or not
 * this device can reach it. Its Tasks may still be started from here, when the
 * place is `connected`.
 */
export function isSpaceElsewhere(space: Space | null | undefined): boolean {
  return isHomeOnAnotherComputer(resolveSpaceHome(space));
}

export function isHomeOnAnotherComputer(home: SpaceHome): boolean {
  return home.place === 'elsewhere' || home.place === 'connected';
}

export function useSpaceHome(space: Space | null | undefined): SpaceHome {
  const device = useSpaceHomeStore((state) => state.device);
  const usedElsewhere = useSpaceHomeStore((state) => state.usedElsewhere);
  const brains = useSpaceHomeStore((state) => state.brains);
  return useMemo(
    () => resolveSpaceHome(space, { device, usedElsewhere, brains }),
    [brains, device, space, usedElsewhere]
  );
}

/**
 * Keeps another computer's folder path out of `rootPath`, which every reader
 * uses as a folder on this computer: Task start, the terminal, file previews,
 * Open folder. The path stays in `homeRootPath`, to show and to restore.
 */
export function withSpaceHome(space: Space): Space {
  if (!isSpaceElsewhere(space)) {
    if (!space.homeRootPath) return space;
    const { homeRootPath, ...rest } = space;
    return { ...rest, rootPath: rest.rootPath ?? homeRootPath };
  }
  if (!space.rootPath) return space;
  // A blank Space's root is the folder this computer made for it, not home's.
  const isLocalFolder =
    space.metadata?.localWorkspaceRoot === space.rootPath ||
    space.sourceType === 'blank';
  return {
    ...space,
    rootPath: null,
    rootFingerprint: null,
    homeRootPath: isLocalFolder ? space.homeRootPath : space.rootPath,
  };
}

export function withoutLocalWorkspaceMetadata<
  T extends Record<string, unknown> | null | undefined,
>(metadata: T): T {
  if (
    !metadata ||
    !LOCAL_WORKSPACE_METADATA_KEYS.some((key) => key in metadata)
  ) {
    return metadata;
  }
  const next: Record<string, unknown> = { ...metadata };
  for (const key of LOCAL_WORKSPACE_METADATA_KEYS) delete next[key];
  return next as T;
}

let deviceRequest: Promise<DesktopDevice | null> | null = null;

/** Loads this computer's identity once; null in a browser or on failure. */
export function loadSpaceHomeDevice(): Promise<DesktopDevice | null> {
  const known = useSpaceHomeStore.getState().device;
  if (known) return Promise.resolve(known);
  deviceRequest ??= getDesktopDevice()
    .then((device) => {
      if (device) useSpaceHomeStore.setState({ device });
      return device;
    })
    .catch((error) => {
      console.warn('[spaceHome] Could not read this computer:', error);
      return null;
    })
    .finally(() => {
      deviceRequest = null;
    });
  return deviceRequest;
}

const PLATFORM_NAMES: Record<string, string> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
};

/** Where a Space lives, or null when no computer has claimed it. */
export function getSpaceHomeLabel(
  home: SpaceHome,
  t: TFunction
): string | null {
  if (home.place === 'unknown') return null;
  if (home.place === 'here') return t('layout.space-home-this-computer');
  const label = home.name
    ? t('layout.space-home-on-device', { device: home.name })
    : t('layout.space-home-on-another-computer');
  const platform = PLATFORM_NAMES[home.platform ?? ''];
  return platform ? `${label} · ${platform}` : label;
}

/** Why a Task can't start in a Space on another computer. */
export function getSpaceElsewhereMessage(home: SpaceHome, t: TFunction) {
  return home.name
    ? t('layout.space-home-task-refused', { device: home.name })
    : t('layout.space-home-task-refused-unknown');
}

/**
 * True when Tasks of a Space work in one folder that Eigent can reach: a
 * folder of this computer, or one of the Eigent that a connection leads to.
 */
export function hasWorkspaceFolder(space: Space | null | undefined): boolean {
  return (
    isLocalWorkspaceSpace(space) ||
    resolveSpaceHome(space).place === 'connected'
  );
}

/** How a new Session of a Space writes: in its folder, or to outputs only. */
export function newSessionWorkdirMode(
  space: Space | null | undefined
): 'direct-write' | 'artifact-only' {
  return hasWorkspaceFolder(space) ? 'direct-write' : 'artifact-only';
}
