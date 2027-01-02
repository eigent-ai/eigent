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

import { registerAccountFolder } from '@/lib/accountFolder';
import {
  changedAuthEnvironmentParts,
  getAuthEnvironmentKey,
  warnAuthClearedForEnvironment,
} from '@/lib/authEnvironment';
import {
  recordModelConfigured,
  recordModelTypeChanged,
  recordUserIdentityAvailable,
  recordUserSessionCleared,
} from '@/lib/events/appEvents';
import { DEFAULT_CODE_FONT, DEFAULT_TEXT_FONT } from '@/lib/fontPreferences';
import { clearAllCachedProjects } from '@/lib/projectCache';
import {
  DEFAULT_COLOR_THEME_ID,
  getRecommendedContrast,
} from '@/lib/themeTokens/catalog';
import type { Mode, ThemeCatalog, ThemeSeed } from '@/lib/themeTokens/types';
import { withoutToolServerSettings } from '@/lib/toolServerSelection';
import {
  DEFAULT_WORK_PROFILE,
  normalizeWorkProfile,
  type WorkProfileId,
} from '@/lib/workProfiles';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useSpaceStore } from './spaceStore';

// type definition
type InitState = 'carousel' | 'done';
type ModelType = 'cloud' | 'local' | 'custom' | 'codex_subscription';
type PreferredIDE = 'vscode' | 'cursor' | 'system';
type AppearanceMode = Mode | 'system';
const LEGACY_DEFAULT_CLOUD_MODEL_ID = 'gpt-5.5';

/** Main workspace panel background (Workforce + Session tabs only). */
export type WorkspaceMainBackground =
  'empty' | 'dots' | 'blocks' | 'ruled' | 'dotted' | 'dashed';
export type CloudModelType = string;
export type CodexSubscriptionModelType = string;

// auth info interface
interface AuthInfo {
  token: string;
  username: string;
  email: string;
  user_id?: number | null;
}

// auth state interface
interface AuthState {
  // user auth info
  token: string | null;
  username: string | null;
  email: string | null;
  user_id: number | null;

  // application settings
  appearance: Mode;
  appearanceMode: AppearanceMode;
  lightColorThemeId: string;
  darkColorThemeId: string;
  customThemeCatalog: ThemeCatalog;
  themeContrast: number;
  language: string;
  isFirstLaunch: boolean;
  onboardingCompleted: boolean;
  modelType: ModelType;
  cloud_model_type: CloudModelType;
  codex_model_type: CodexSubscriptionModelType;
  /**
   * Last known result of the model configuration check, persisted so that
   * returning users don't see the "select a model" overlay flash on mount
   * while the API request is still in flight.
   */
  hasModelConfigured: boolean;
  initState: InitState;

  // IDE preference
  preferredIDE: PreferredIDE;

  /** Pattern behind the main workspace area (Workforce / Session). */
  workspaceMainBackground: WorkspaceMainBackground;
  textFont: string;
  codeFont: string;

  /** Role saved to the user's profile; `others` when skipped. */
  workProfile: WorkProfileId;

  // shared token
  share_token?: string | null;

  // local proxy value recorded at login
  localProxyValue?: string | null;

  // API/auth environment that issued the persisted auth state.
  authEnvironmentKey: string | null;

  /**
   * The server refused the saved token and no new sign-in has followed. Keeps
   * the app on the sign-in page, which says why. Not persisted.
   */
  signInRejected: boolean;

  // worker list data
  workerListData: { [key: string]: Agent[] };

  // auth related methods
  setAuth: (auth: AuthInfo) => void;
  logout: () => void;
  /**
   * Sign out because the server refused `token`. Does nothing once that token
   * is no longer the current one, so calls that fail together sign out once
   * and a late answer cannot end a newer sign-in.
   */
  signOutRejectedToken: (token: string) => void;
  setLocalProxyValue: (value: string | null) => void;

  // set related methods
  setAppearance: (appearance: string) => void;
  setAppearanceMode: (mode: AppearanceMode) => void;
  setResolvedAppearance: (appearance: Mode) => void;
  setColorThemeForMode: (mode: Mode, colorThemeId: string) => void;
  upsertCustomThemeTemplate: (
    mode: Mode,
    themeId: string,
    seed: ThemeSeed
  ) => void;
  removeCustomThemeTemplate: (mode: Mode, themeId: string) => void;
  setThemeContrast: (contrast: number) => void;
  setLanguage: (language: string) => void;
  setInitState: (initState: InitState) => void;
  setModelType: (modelType: ModelType) => void;
  setCloudModelType: (cloud_model_type: CloudModelType) => void;
  setCodexModelType: (codex_model_type: CodexSubscriptionModelType) => void;
  setHasModelConfigured: (hasModelConfigured: boolean) => void;
  setIsFirstLaunch: (isFirstLaunch: boolean) => void;
  setOnboardingCompleted: (completed: boolean) => void;
  setPreferredIDE: (ide: PreferredIDE) => void;
  setTextFont: (value: string) => void;
  setCodeFont: (value: string) => void;
  setWorkspaceMainBackground: (value: WorkspaceMainBackground) => void;
  setWorkProfile: (workProfile: WorkProfileId) => void;

  // worker related methods
  setWorkerList: (workerList: Agent[]) => void;
  checkAgentTool: (tool: string) => void;
}

/**
 * User id from the access token's payload. The local auto-login response
 * carries no explicit user id, but the token it returns does; without an
 * id every server-owned Space is filtered out client-side and the app
 * degrades to an empty legacy-only workspace.
 */
const userIdFromToken = (token: string | null): number | null => {
  if (!token) return null;
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64));
    return typeof payload.id === 'number' ? payload.id : null;
  } catch {
    return null;
  }
};

// random default model selection
const getRandomDefaultModel = (): CloudModelType => {
  return LEGACY_DEFAULT_CLOUD_MODEL_ID;
};

const hydrateSpacesForUser = (userId: number | string | null | undefined) => {
  if (!useSpaceStore?.getState) return;
  if (userId === null || userId === undefined || userId === '') {
    useSpaceStore.getState().resetForUser(null);
    useSpaceStore.getState().ensureLegacySpace();
    return;
  }
  useSpaceStore.getState().resetForUser(userId);
  void useSpaceStore.getState().hydrateFromServer(userId);
};

/** The account that signed out last while the app has been running. */
let signedOutUserId: number | null = null;

/** Leave the Session the previous account had open. */
const closeActiveSession = async () => {
  const { useProjectRuntimeStore } = await import('./projectRuntimeStore');
  useProjectRuntimeStore.getState().setActiveProject(null);
};

const clearAuthForCurrentEnvironment = (
  setState: (state: Partial<AuthState>) => void,
  getState: () => AuthState
) => {
  const currentEnvironmentKey = getAuthEnvironmentKey();
  const state = getState();
  if (state.authEnvironmentKey === currentEnvironmentKey) {
    return false;
  }

  const hadAuth = Boolean(state.token || state.email || state.user_id != null);
  if (state.user_id != null) {
    void clearAllCachedProjects(state.user_id);
  }

  setState({
    token: null,
    username: null,
    email: null,
    user_id: null,
    share_token: null,
    localProxyValue: null,
    authEnvironmentKey: currentEnvironmentKey,
  });
  useSpaceStore.getState().resetForUser(null);
  if (hadAuth) {
    warnAuthClearedForEnvironment(
      changedAuthEnvironmentParts(
        state.authEnvironmentKey,
        currentEnvironmentKey
      )
    );
  }
  return true;
};

// create store
const authStore = create<AuthState>()(
  persist(
    (set, get) => ({
      // initial state
      token: null,
      username: null,
      email: null,
      user_id: null,
      appearance: 'light',
      appearanceMode: 'light',
      lightColorThemeId: DEFAULT_COLOR_THEME_ID,
      darkColorThemeId: DEFAULT_COLOR_THEME_ID,
      customThemeCatalog: {
        light: {},
        dark: {},
      },
      themeContrast: getRecommendedContrast(),
      language: 'system',
      isFirstLaunch: true,
      onboardingCompleted: false,
      modelType: 'cloud',
      cloud_model_type: getRandomDefaultModel(),
      codex_model_type: 'gpt-5.5',
      hasModelConfigured: false,
      preferredIDE: 'system',
      workspaceMainBackground: 'empty',
      textFont: DEFAULT_TEXT_FONT,
      codeFont: DEFAULT_CODE_FONT,
      workProfile: DEFAULT_WORK_PROFILE,
      initState: 'carousel',
      share_token: null,
      localProxyValue: null,
      authEnvironmentKey: getAuthEnvironmentKey(),
      signInRejected: false,
      workerListData: {},

      // auth related methods
      setAuth: ({ token, username, email, user_id }) => {
        const resolvedUserId = user_id ?? userIdFromToken(token);
        const previousUserId = get().user_id;
        if (previousUserId != null && previousUserId !== resolvedUserId) {
          void clearAllCachedProjects(previousUserId);
        }
        // The same account comes back to its open Session; another one must
        // not see it.
        if (signedOutUserId != null && signedOutUserId !== resolvedUserId) {
          void closeActiveSession();
        }
        signedOutUserId = null;
        useSpaceStore.getState().resetForUser(resolvedUserId);
        set({
          token,
          username,
          email,
          user_id: resolvedUserId,
          authEnvironmentKey: getAuthEnvironmentKey(),
          signInRejected: false,
        });
        hydrateSpacesForUser(resolvedUserId);
        void registerAccountFolder(email, resolvedUserId);
        recordUserIdentityAvailable({ id: resolvedUserId, email, username });
      },

      logout: () => {
        const previousUserId = get().user_id;
        if (previousUserId != null) {
          // Drop this account's IDB-backed project cache so signing in as a
          // different user later doesn't see stale conversations. Fire-and-
          // forget — clearAllCachedProjects swallows its own errors.
          void clearAllCachedProjects(previousUserId);
          signedOutUserId = previousUserId;
        }
        set({
          token: null,
          username: null,
          email: null,
          user_id: null,
          initState: 'carousel',
          localProxyValue: null,
          authEnvironmentKey: getAuthEnvironmentKey(),
        });
        recordUserSessionCleared();
        useSpaceStore.getState().resetForUser(null);
      },

      signOutRejectedToken: (token) => {
        if (!token || get().token !== token) return;
        // Set first: once the token is gone, local mode would otherwise sign
        // in again on its own and could repeat that forever.
        set({ signInRejected: true });
        get().logout();
      },

      // set related methods
      setAppearance: (appearance) =>
        set(() => {
          if (appearance === 'transparent') {
            return { appearance: 'light', appearanceMode: 'light' };
          }

          if (appearance === 'system') {
            return { appearanceMode: 'system' };
          }

          const normalized: Mode = appearance === 'dark' ? 'dark' : 'light';
          return { appearance: normalized, appearanceMode: normalized };
        }),

      setAppearanceMode: (appearanceMode) => set({ appearanceMode }),

      setResolvedAppearance: (appearance) => set({ appearance }),

      setColorThemeForMode: (mode, colorThemeId) =>
        set(
          mode === 'dark'
            ? { darkColorThemeId: colorThemeId }
            : { lightColorThemeId: colorThemeId }
        ),

      upsertCustomThemeTemplate: (mode, themeId, seed) =>
        set((state) => ({
          customThemeCatalog: {
            ...state.customThemeCatalog,
            [mode]: {
              ...state.customThemeCatalog[mode],
              [themeId]: {
                id: themeId,
                mode,
                seed,
              },
            },
          },
        })),

      removeCustomThemeTemplate: (mode, themeId) =>
        set((state) => {
          const modeCatalog = state.customThemeCatalog[mode] ?? {};
          if (!modeCatalog[themeId]) return {};

          const { [themeId]: _removed, ...rest } = modeCatalog;
          return {
            customThemeCatalog: {
              ...state.customThemeCatalog,
              [mode]: rest,
            },
          };
        }),

      setThemeContrast: (contrast) =>
        set({
          themeContrast: Math.min(100, Math.max(0, Math.round(contrast))),
        }),

      setLanguage: (language) => set({ language }),

      setInitState: (initState) => {
        console.log('set({ initState })', initState);
        set({ initState });
      },

      setModelType: (modelType) =>
        set((state) => {
          if (modelType !== state.modelType) {
            recordModelTypeChanged({
              from: state.modelType,
              to: modelType,
            });
          }
          return { modelType };
        }),

      setCloudModelType: (cloud_model_type) => set({ cloud_model_type }),

      setCodexModelType: (codex_model_type) => set({ codex_model_type }),

      setHasModelConfigured: (hasModelConfigured) =>
        set((state) => {
          // Fire `model_configured` once, on the false → true edge (Goal 1A).
          if (hasModelConfigured && !state.hasModelConfigured) {
            const modelId =
              state.modelType === 'cloud'
                ? state.cloud_model_type
                : state.modelType === 'codex_subscription'
                  ? state.codex_model_type
                  : undefined;
            recordModelConfigured({
              model_type: state.modelType,
              model_id: modelId,
            });
          }
          return { hasModelConfigured };
        }),

      setIsFirstLaunch: (isFirstLaunch) => set({ isFirstLaunch }),

      setOnboardingCompleted: (onboardingCompleted) =>
        set({ onboardingCompleted }),

      setPreferredIDE: (preferredIDE) => set({ preferredIDE }),

      setTextFont: (textFont) => set({ textFont }),
      setCodeFont: (codeFont) => set({ codeFont }),
      setWorkspaceMainBackground: (workspaceMainBackground) =>
        set({ workspaceMainBackground }),

      setWorkProfile: (workProfile) => set({ workProfile }),

      setLocalProxyValue: (value) => set({ localProxyValue: value }),

      // worker related methods
      setWorkerList: (workerList) => {
        const { email } = get();
        set((state) => ({
          ...state,
          workerListData: {
            ...state.workerListData,
            [email as string]: workerList,
          },
        }));
      },

      checkAgentTool: (tool) => {
        const { email } = get();
        set((state) => {
          const currentEmail = email as string;
          const originalList = state.workerListData[currentEmail] ?? [];

          console.log('tool!!!', tool);

          const updatedList = originalList
            .map((worker) => {
              const filteredTools =
                worker.tools?.filter((t) => t !== tool) ?? [];
              console.log('filteredTools', filteredTools);
              return { ...worker, tools: filteredTools };
            })
            .filter((worker) => worker.tools.length > 0);

          console.log('updatedList', updatedList);

          return {
            ...state,
            workerListData: {
              ...state.workerListData,
              [currentEmail]: updatedList,
            },
          };
        });
      },
    }),
    {
      name: 'auth-storage',
      // Re-run migration so saved workers keep tool server names only.
      version: 13,
      migrate: (persistedState, _version) => {
        const s = persistedState as
          | {
              token?: unknown;
              username?: unknown;
              email?: unknown;
              user_id?: unknown;
              share_token?: unknown;
              localProxyValue?: unknown;
              authEnvironmentKey?: string | null;
              appearance?: string;
              appearanceMode?: AppearanceMode;
              customThemeCatalog?: Partial<ThemeCatalog>;
              workspaceMainBackground?: string;
              workProfile?: unknown;
              cloud_model_type?: unknown;
              codex_model_type?: unknown;
              workerListData?: unknown;
            }
          | undefined;
        if (!s) return persistedState as typeof persistedState;
        const currentEnvironmentKey = getAuthEnvironmentKey();
        const environmentMatches =
          s.authEnvironmentKey === currentEnvironmentKey;
        if (!environmentMatches && (s.token || s.email || s.user_id != null)) {
          warnAuthClearedForEnvironment(
            changedAuthEnvironmentParts(
              s.authEnvironmentKey,
              currentEnvironmentKey
            )
          );
        }
        const authState = environmentMatches
          ? typeof s.token === 'string' && s.user_id == null
            ? // Existing session persisted without a user id (the local
              // auto-login response never included one): recover it from
              // the token so owned Spaces are not filtered out.
              { user_id: userIdFromToken(s.token) }
            : {}
          : {
              token: null,
              username: null,
              email: null,
              user_id: null,
              share_token: null,
              localProxyValue: null,
            };

        const sanitizedCloudModelType: CloudModelType =
          typeof s.cloud_model_type === 'string' &&
          s.cloud_model_type.length > 0
            ? s.cloud_model_type
            : getRandomDefaultModel();
        const sanitizedCodexModelType: CodexSubscriptionModelType =
          typeof s.codex_model_type === 'string' &&
          s.codex_model_type.length > 0
            ? s.codex_model_type
            : 'gpt-5.5';

        const rawWmb = s.workspaceMainBackground;
        let workspaceMainBackground: WorkspaceMainBackground = 'empty';
        if (
          rawWmb === 'dots' ||
          rawWmb === 'blocks' ||
          rawWmb === 'ruled' ||
          rawWmb === 'dotted' ||
          rawWmb === 'dashed'
        ) {
          workspaceMainBackground = rawWmb;
        } else if (rawWmb === 'margin-ruled') {
          workspaceMainBackground = 'ruled';
        } else if (rawWmb === 'empty' || rawWmb === 'none') {
          workspaceMainBackground = 'empty';
        }

        const normalizedAppearance: Mode =
          s.appearance === 'dark' ? 'dark' : 'light';
        const normalizedAppearanceMode: AppearanceMode =
          s.appearanceMode === 'system' || s.appearanceMode === 'dark'
            ? s.appearanceMode
            : normalizedAppearance;
        const normalizedCustomCatalog: ThemeCatalog = {
          light: s.customThemeCatalog?.light ?? {},
          dark: s.customThemeCatalog?.dark ?? {},
        };

        if (s.appearance === 'transparent') {
          return {
            ...s,
            ...authState,
            appearance: 'light',
            appearanceMode: 'light',
            customThemeCatalog: normalizedCustomCatalog,
            workspaceMainBackground,
            workProfile: normalizeWorkProfile(s.workProfile),
            cloud_model_type: sanitizedCloudModelType,
            codex_model_type: sanitizedCodexModelType,
            authEnvironmentKey: currentEnvironmentKey,
            workerListData: withoutToolServerSettings(s.workerListData),
          };
        }
        return {
          ...s,
          ...authState,
          appearance: normalizedAppearance,
          appearanceMode: normalizedAppearanceMode,
          customThemeCatalog: normalizedCustomCatalog,
          workspaceMainBackground,
          workProfile: normalizeWorkProfile(s.workProfile),
          cloud_model_type: sanitizedCloudModelType,
          codex_model_type: sanitizedCodexModelType,
          authEnvironmentKey: currentEnvironmentKey,
          workerListData: withoutToolServerSettings(s.workerListData),
        } as typeof persistedState;
      },
      partialize: (state) => ({
        token: state.token,
        username: state.username,
        email: state.email,
        user_id: state.user_id,
        appearance: state.appearance,
        appearanceMode: state.appearanceMode,
        lightColorThemeId: state.lightColorThemeId,
        darkColorThemeId: state.darkColorThemeId,
        customThemeCatalog: state.customThemeCatalog,
        themeContrast: state.themeContrast,
        language: state.language,
        modelType: state.modelType,
        cloud_model_type: state.cloud_model_type,
        codex_model_type: state.codex_model_type,
        initState: state.initState,
        isFirstLaunch: state.isFirstLaunch,
        onboardingCompleted: state.onboardingCompleted,
        preferredIDE: state.preferredIDE,
        workspaceMainBackground: state.workspaceMainBackground,
        textFont: state.textFont,
        codeFont: state.codeFont,
        workProfile: state.workProfile,
        localProxyValue: state.localProxyValue,
        authEnvironmentKey: state.authEnvironmentKey,
        // The settings of a tool server are never kept in browser storage.
        workerListData: withoutToolServerSettings(state.workerListData),
      }),
    }
  )
);

// export Hook version for components
export const useAuthStore = authStore;

// export non-Hook version for non-components
export const getAuthStore = () => authStore.getState();

queueMicrotask(() => {
  if (!useSpaceStore?.getState) return;
  clearAuthForCurrentEnvironment(authStore.setState, authStore.getState);
  const { token, user_id, email, username } = authStore.getState();
  hydrateSpacesForUser(user_id);
  if (token && user_id != null) {
    void registerAccountFolder(email, user_id);
    recordUserIdentityAvailable({ id: user_id, email, username });
  }
});

// constant definition
const EMPTY_LIST: Agent[] = [];

// worker list - use in React components
export const useWorkerList = (): Agent[] => {
  const { email, workerListData } = getAuthStore();
  const workerList = workerListData[email as string];
  return workerList ?? EMPTY_LIST;
};

// worker list - use outside React (e.g. in store actions)
export const getWorkerList = (): Agent[] => {
  const { email, workerListData } = getAuthStore();
  return workerListData[email as string] ?? EMPTY_LIST;
};
