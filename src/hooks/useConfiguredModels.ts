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

import { createHost } from '@/host/createHost';
import {
  fetchConfiguredModelInventory,
  MODEL_CONFIGURATIONS_CHANGED,
  type ConfiguredProvider,
  type ModelKeyStorage,
} from '@/lib/configuredModels';
import { useAuthStore } from '@/store/authStore';
import { useCloudModelStore } from '@/store/cloudModelStore';
import { useCodexSubscriptionStore } from '@/store/codexSubscriptionStore';
import { useModelVisibilityStore } from '@/store/modelVisibilityStore';
import type { CodexAccount, CodexModel } from '@/types/codexSubscription';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

const EMPTY_IDS: string[] = [];
const EMPTY_CODEX_ACCOUNTS: CodexAccount[] = [];
const EMPTY_CODEX_MODELS: CodexModel[] = [];
type CodexState = {
  account: string;
  connected: boolean;
  accountLabel: string;
  accounts: CodexAccount[];
  activeAccountId: string | null;
};
const disconnectedCodex = (account: string): CodexState => ({
  account,
  connected: false,
  accountLabel: '',
  accounts: EMPTY_CODEX_ACCOUNTS,
  activeAccountId: null,
});
type InventoryState = {
  key: string;
  records: ConfiguredProvider[];
  keyStorage: ModelKeyStorage;
  loading: boolean;
  error: boolean;
  loaded: boolean;
};
const emptyInventory: InventoryState = {
  key: '',
  records: [],
  keyStorage: 'secure',
  loading: true,
  error: false,
  loaded: false,
};
let inventoryState = emptyInventory;
let generation = 0;
let pending: { key: string; promise: Promise<void> } | null = null;
const listeners = new Set<() => void>();

function setInventory(next: InventoryState) {
  inventoryState = next;
  listeners.forEach((listener) => listener());
}

function loadInventory(key: string, force = false): Promise<void> {
  if (pending?.key === key) return pending.promise;
  if (!force && inventoryState.key === key && inventoryState.loaded)
    return Promise.resolve();
  const request = ++generation;
  const previous = inventoryState.key === key ? inventoryState : emptyInventory;
  setInventory({
    ...previous,
    key,
    loading: !previous.loaded,
    error: false,
  });
  const promise = fetchConfiguredModelInventory()
    .then(({ records, keyStorage }) => {
      if (request === generation)
        setInventory({
          key,
          records,
          keyStorage,
          loading: false,
          error: false,
          loaded: true,
        });
    })
    .catch(() => {
      if (request === generation)
        setInventory({
          ...inventoryState,
          loading: false,
          error: true,
          loaded: true,
        });
    })
    .finally(() => {
      if (pending?.promise === promise) pending = null;
    });
  pending = { key, promise };
  return promise;
}

function refreshInventory() {
  if (inventoryState.key) void loadInventory(inventoryState.key, true);
}

function subscribeInventory(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener(MODEL_CONFIGURATIONS_CHANGED, refreshInventory);
    window.addEventListener('focus', refreshInventory);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener(
        MODEL_CONFIGURATIONS_CHANGED,
        refreshInventory
      );
      window.removeEventListener('focus', refreshInventory);
      generation++;
      pending = null;
      inventoryState = emptyInventory;
    }
  };
}

const getInventorySnapshot = () => inventoryState;
export function useConfiguredModels() {
  const { email, token, user_id } = useAuthStore();
  const account = String(user_id || email || 'local');
  const key = `${account}:${token || ''}`;
  const cloudModels = useCloudModelStore((state) => state.models);
  const fetchCloudModels = useCloudModelStore(
    (state) => state.fetchCloudModels
  );
  const hidden = useModelVisibilityStore(
    (state) => state.hiddenByAccount[account] ?? EMPTY_IDS
  );
  const setHidden = useModelVisibilityStore((state) => state.setHidden);
  const state = useSyncExternalStore(
    subscribeInventory,
    getInventorySnapshot,
    getInventorySnapshot
  );
  const [codex, setCodex] = useState<CodexState>(() =>
    disconnectedCodex(account)
  );
  const codexModelList = useCodexSubscriptionStore((state) =>
    email ? state.modelsByUser[email] : undefined
  );
  const codexModelsLoading = useCodexSubscriptionStore((state) =>
    email ? Boolean(state.modelsLoading[email]) : false
  );
  const codexModelsError = useCodexSubscriptionStore((state) =>
    email ? (state.modelsError[email] ?? null) : null
  );
  const fetchCodexModels = useCodexSubscriptionStore(
    (state) => state.fetchModels
  );
  const refresh = useCallback(() => loadInventory(key, true), [key]);
  useEffect(() => {
    void loadInventory(key);
  }, [key]);
  useEffect(() => {
    if (import.meta.env.VITE_USE_LOCAL_PROXY !== 'true')
      void fetchCloudModels();
  }, [fetchCloudModels]);
  useEffect(() => {
    let active = true;
    const refreshStatus = async () => {
      try {
        const status = email
          ? await createHost().electronAPI?.codexSubscriptionStatus?.(email)
          : null;
        if (active)
          setCodex({
            account,
            connected: Boolean(status?.connected),
            accountLabel: status?.account_label ?? '',
            accounts: status?.accounts ?? EMPTY_CODEX_ACCOUNTS,
            activeAccountId: status?.active_account_id ?? null,
          });
      } catch {
        if (active) setCodex(disconnectedCodex(account));
      }
    };
    void refreshStatus();
    const ipc = createHost().ipcRenderer;
    ipc?.on?.('subscription-auth:codex-status-changed', refreshStatus);
    window.addEventListener(MODEL_CONFIGURATIONS_CHANGED, refreshStatus);
    return () => {
      active = false;
      ipc?.off?.('subscription-auth:codex-status-changed', refreshStatus);
      window.removeEventListener(MODEL_CONFIGURATIONS_CHANGED, refreshStatus);
    };
  }, [account, email]);
  const codexConnected = codex.account === account && codex.connected;
  const codexActiveAccountId =
    codex.account === account ? codex.activeAccountId : null;
  // The pickers list the active Codex account's models. The list is cached,
  // and fetched again when it is stale or another account becomes active.
  useEffect(() => {
    if (email && codexConnected)
      void fetchCodexModels(email, { accountId: codexActiveAccountId });
  }, [email, codexConnected, codexActiveAccountId, fetchCodexModels]);
  const refreshCodexModels = useCallback(
    () =>
      email
        ? fetchCodexModels(email, {
            accountId: codexActiveAccountId,
            force: true,
          })
        : Promise.resolve(),
    [email, codexActiveAccountId, fetchCodexModels]
  );
  return {
    records: state.key === key ? state.records : [],
    keyStorage: state.key === key ? state.keyStorage : 'secure',
    loading: state.key !== key || state.loading,
    error: state.key === key && state.error,
    refresh,
    cloudModels,
    hidden,
    cloudAvailable: import.meta.env.VITE_USE_LOCAL_PROXY !== 'true',
    setHidden: (id: string, value: boolean) => setHidden(account, id, value),
    codexConnected,
    codexAccountLabel: codex.account === account ? codex.accountLabel : '',
    codexAccounts:
      codex.account === account ? codex.accounts : EMPTY_CODEX_ACCOUNTS,
    codexActiveAccountId,
    codexModels:
      codexConnected && codexModelList
        ? codexModelList.models
        : EMPTY_CODEX_MODELS,
    codexModelsLoading,
    codexModelsError,
    refreshCodexModels,
  };
}
