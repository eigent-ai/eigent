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
import type {
  CodexModel,
  CodexModelsResult,
  CodexUsage,
  CodexUsageResult,
} from '@/types/codexSubscription';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** How long a fetched model list is used before it is fetched again. */
export const CODEX_MODELS_TTL_MS = 30 * 60 * 1000;
/** How long fetched plan usage is shown before it is fetched again. */
export const CODEX_USAGE_TTL_MS = 60 * 1000;

type CodexModelList = {
  /** The saved login the list was fetched with. */
  accountId: string | null;
  models: CodexModel[];
  fetchedAt: number;
};

export type CodexUsageEntry = {
  usage: CodexUsage | null;
  fetchedAt: number;
  loading: boolean;
  errorCode: string | null;
};

type CodexSubscriptionState = {
  /** Keyed by the Eigent user's email. Persisted so pickers have it at launch. */
  modelsByUser: Record<string, CodexModelList>;
  modelsLoading: Record<string, boolean>;
  modelsError: Record<string, string | null>;
  /** Keyed by usageKey(email, accountId). Kept in memory only. */
  usageByAccount: Record<string, CodexUsageEntry>;
  fetchModels: (
    email: string,
    options?: { accountId?: string | null; force?: boolean }
  ) => Promise<void>;
  fetchUsage: (
    email: string,
    accountId: string,
    options?: { force?: boolean }
  ) => Promise<void>;
};

export function codexUsageKey(email: string, accountId: string) {
  return `${email}\n${accountId}`;
}

const modelRequests = new Map<string, Promise<void>>();
const usageRequests = new Map<string, Promise<void>>();

export const useCodexSubscriptionStore = create<CodexSubscriptionState>()(
  persist(
    (set, get) => ({
      modelsByUser: {},
      modelsLoading: {},
      modelsError: {},
      usageByAccount: {},
      fetchModels: (email, options = {}) => {
        const cached = get().modelsByUser[email];
        const accountChanged =
          options.accountId !== undefined &&
          cached?.accountId !== options.accountId;
        if (
          !options.force &&
          !accountChanged &&
          cached &&
          Date.now() - cached.fetchedAt < CODEX_MODELS_TTL_MS
        ) {
          return Promise.resolve();
        }
        const running = modelRequests.get(email);
        if (running) return running;
        const api = createHost().electronAPI;
        if (!api?.codexSubscriptionModels) return Promise.resolve();
        set((state) => ({
          modelsLoading: { ...state.modelsLoading, [email]: true },
        }));
        const request = api
          .codexSubscriptionModels(email, options.accountId ?? undefined)
          .then((result: CodexModelsResult) => {
            set((state) =>
              result.success
                ? {
                    modelsByUser: {
                      ...state.modelsByUser,
                      [email]: {
                        accountId: result.account_id,
                        models: result.models,
                        fetchedAt: Date.now(),
                      },
                    },
                    modelsError: { ...state.modelsError, [email]: null },
                  }
                : {
                    modelsError: {
                      ...state.modelsError,
                      [email]: result.error_code,
                    },
                  }
            );
          })
          .catch(() => {
            set((state) => ({
              modelsError: {
                ...state.modelsError,
                [email]: 'codex_backend_failed',
              },
            }));
          })
          .finally(() => {
            modelRequests.delete(email);
            set((state) => ({
              modelsLoading: { ...state.modelsLoading, [email]: false },
            }));
          });
        modelRequests.set(email, request);
        return request;
      },
      fetchUsage: (email, accountId, options = {}) => {
        const key = codexUsageKey(email, accountId);
        const cached = get().usageByAccount[key];
        if (
          !options.force &&
          cached &&
          !cached.errorCode &&
          Date.now() - cached.fetchedAt < CODEX_USAGE_TTL_MS
        ) {
          return Promise.resolve();
        }
        const running = usageRequests.get(key);
        if (running) return running;
        const api = createHost().electronAPI;
        if (!api?.codexSubscriptionUsage) return Promise.resolve();
        const update = (entry: Partial<CodexUsageEntry>) =>
          set((state) => ({
            usageByAccount: {
              ...state.usageByAccount,
              [key]: {
                ...(state.usageByAccount[key] ?? {
                  usage: null,
                  fetchedAt: 0,
                  loading: false,
                  errorCode: null,
                }),
                ...entry,
              },
            },
          }));
        update({ loading: true });
        const request = api
          .codexSubscriptionUsage(email, accountId)
          .then((result: CodexUsageResult) => {
            update(
              result.success
                ? {
                    usage: result.usage,
                    fetchedAt: Date.now(),
                    loading: false,
                    errorCode: null,
                  }
                : { loading: false, errorCode: result.error_code }
            );
          })
          .catch(() =>
            update({ loading: false, errorCode: 'codex_backend_failed' })
          )
          .finally(() => usageRequests.delete(key));
        usageRequests.set(key, request);
        return request;
      },
    }),
    {
      name: 'eigent-codex-subscription-v1',
      // Model names only. Usage goes stale in minutes and is not stored.
      partialize: (state) => ({ modelsByUser: state.modelsByUser }),
    }
  )
);
