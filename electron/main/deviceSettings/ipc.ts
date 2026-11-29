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

import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  defaultLegacySettingsPaths,
  removeLegacyConnectorValues,
  takeOverLegacySettings,
  writeToolServerFile,
  type LegacySettingsPaths,
} from './legacy';
import type { DeviceSettingsStore } from './store';
import type {
  ConnectorSettingRemoveRequest,
  ConnectorSettingSaveRequest,
  DeviceSettingsScope,
  DeviceSettingsTakeOverRequest,
  SubAgentProviderLookup,
  SubAgentProviderSaveRequest,
  ToolServerLookup,
  ToolServerSaveRequest,
  ToolServerStatusRequest,
} from './types';

export type DeviceSettingsIpcGuard = (event: IpcMainInvokeEvent) => void;

/**
 * The app window can list, save and remove. No handler returns a saved
 * value: reading one is available only to the local backend, through the
 * private loopback channel.
 */
export function registerDeviceSettingsIpcHandlers(
  ipcMain: IpcMain,
  store: DeviceSettingsStore,
  guard: DeviceSettingsIpcGuard,
  paths: LegacySettingsPaths = defaultLegacySettingsPaths()
): void {
  const refreshToolServerFile = (accountScope: string) => {
    try {
      writeToolServerFile(store, accountScope, paths);
    } catch {
      // The device store is the list of record; the plain copy is rewritten
      // on the next change.
    }
  };

  ipcMain.handle(
    'device-settings:take-over',
    (event, request: DeviceSettingsTakeOverRequest) => {
      guard(event);
      return takeOverLegacySettings(store, request, paths);
    }
  );

  ipcMain.handle(
    'device-settings:connector-list',
    (event, request: DeviceSettingsScope) => {
      guard(event);
      return store.listConnectorSettings(request?.account_scope);
    }
  );
  ipcMain.handle(
    'device-settings:connector-save',
    (event, request: ConnectorSettingSaveRequest) => {
      guard(event);
      store.saveConnectorSetting(request);
    }
  );
  ipcMain.handle(
    'device-settings:connector-remove',
    (event, request: ConnectorSettingRemoveRequest) => {
      guard(event);
      store.removeConnectorSettings(
        request?.account_scope,
        request?.config_names
      );
      // An older version may have left the same values in a plain file.
      removeLegacyConnectorValues(
        typeof request.email === 'string' ? request.email : undefined,
        request.config_names.filter(
          (name): name is string => typeof name === 'string'
        ),
        paths
      );
    }
  );

  ipcMain.handle(
    'device-settings:tool-server-list',
    (event, request: DeviceSettingsScope) => {
      guard(event);
      return store.listToolServers(request?.account_scope);
    }
  );
  ipcMain.handle(
    'device-settings:tool-server-save',
    (event, request: ToolServerSaveRequest) => {
      guard(event);
      const view = store.saveToolServer(request);
      refreshToolServerFile(request.account_scope);
      return view;
    }
  );
  ipcMain.handle(
    'device-settings:tool-server-status',
    (event, request: ToolServerStatusRequest) => {
      guard(event);
      store.setToolServerStatus(request);
      refreshToolServerFile(request.account_scope);
    }
  );
  ipcMain.handle(
    'device-settings:tool-server-remove',
    (event, request: ToolServerLookup) => {
      guard(event);
      store.removeToolServer(request);
      refreshToolServerFile(request.account_scope);
    }
  );

  ipcMain.handle(
    'device-settings:sub-agent-list',
    (event, request: DeviceSettingsScope) => {
      guard(event);
      return store.listSubAgentProviders(request?.account_scope);
    }
  );
  ipcMain.handle(
    'device-settings:sub-agent-save',
    (event, request: SubAgentProviderSaveRequest) => {
      guard(event);
      return store.saveSubAgentProvider(request);
    }
  );
  ipcMain.handle(
    'device-settings:sub-agent-remove',
    (event, request: SubAgentProviderLookup) => {
      guard(event);
      store.removeSubAgentProvider(request);
    }
  );
}
