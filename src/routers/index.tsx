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

import { proxyFetchPost } from '@/api/http';
import { isDesktop } from '@/client/platform';
import { useAuthStore } from '@/store/authStore';
import { lazy, useEffect, useReducer } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import Layout from '@/components/Layout';
import { getAppExtensionRoutes } from '@/extensions';
import { warnAuthClearedForEnvironment } from '@/lib/authEnvironment';
import { SESSION_WINDOW_ROUTE } from '@/lib/sessionWindows';
import {
  LegacyRouteRedirect,
  LegacySettingRedirect,
} from './LegacyRouteCompatibility';
import WorkspaceSettingsRouteLayout from './WorkspaceSettingsRouteLayout';
// Lazy load page components
const Login = lazy(() => import('@/pages/Login'));
const Signup = lazy(() => import('@/pages/SignUp'));
const loadWorkspace = () => import('@/pages/Workspace');
const loadHome = () => import('@/pages/Home');
const loadSettings = () => import('@/pages/Settings');
const Workspace = lazy(loadWorkspace);
const Home = lazy(loadHome);
const Settings = lazy(loadSettings);
const NotFound = lazy(() => import('@/pages/NotFound'));
const RemoteControl = lazy(() => import('@/pages/RemoteControl'));
const SessionWindow = lazy(() => import('@/pages/SessionWindow'));

const IS_LOCAL_MODE = import.meta.env.VITE_USE_LOCAL_PROXY === 'true';
const ENABLE_DESKTOP_REMOTE_CONTROL_FALLBACK = isDesktop();

interface AuthState {
  loading: boolean;
  isAuthenticated: boolean;
  initialized: boolean;
}

type AuthAction =
  | { type: 'INITIALIZE'; payload: { isAuthenticated: boolean } }
  | { type: 'LOGOUT' };

const authReducer = (state: AuthState, action: AuthAction): AuthState => {
  switch (action.type) {
    case 'INITIALIZE':
      return {
        loading: false,
        isAuthenticated: action.payload.isAuthenticated,
        initialized: true,
      };
    case 'LOGOUT':
      return {
        loading: false,
        isAuthenticated: false,
        initialized: true,
      };
    default:
      return state;
  }
};

// Route guard: Check if user is logged in
const ProtectedRoute = () => {
  const location = useLocation();
  const [state, dispatch] = useReducer(authReducer, {
    loading: false,
    isAuthenticated: false,
    initialized: false,
  });

  const {
    token,
    localProxyValue,
    signInRejected,
    logout,
    setAuth,
    setLocalProxyValue,
    setInitState,
    setIsFirstLaunch,
    setModelType,
  } = useAuthStore();
  useEffect(() => {
    // Check VITE_USE_LOCAL_PROXY value on app startup
    if (token) {
      const currentProxyValue = import.meta.env.VITE_USE_LOCAL_PROXY || null;
      const storedProxyValue = localProxyValue;

      // If stored value exists and differs from current, logout
      if (storedProxyValue !== null && storedProxyValue !== currentProxyValue) {
        warnAuthClearedForEnvironment(['local']);
        logout();
        dispatch({ type: 'LOGOUT' });
        return;
      }
    }

    // Local mode: auto-login when no token, unless the server just refused
    // one. The user signs in again from the sign-in page, so a server that
    // keeps refusing cannot cause a loop.
    if (IS_LOCAL_MODE && !token && !signInRejected) {
      proxyFetchPost('/api/v1/user/auto-login', {})
        .then((data) => {
          if (data && data.token) {
            setAuth({ email: data.email, ...data });
            setLocalProxyValue(import.meta.env.VITE_USE_LOCAL_PROXY || null);
            setModelType('custom');
            setInitState('done');
            setIsFirstLaunch(false);
            dispatch({
              type: 'INITIALIZE',
              payload: { isAuthenticated: true },
            });
          } else {
            dispatch({
              type: 'INITIALIZE',
              payload: { isAuthenticated: false },
            });
          }
        })
        .catch(() => {
          dispatch({
            type: 'INITIALIZE',
            payload: { isAuthenticated: false },
          });
        });
      return;
    }

    dispatch({ type: 'INITIALIZE', payload: { isAuthenticated: !!token } });
  }, [
    token,
    localProxyValue,
    signInRejected,
    logout,
    setAuth,
    setLocalProxyValue,
    setInitState,
    setIsFirstLaunch,
    setModelType,
  ]);

  if (state.loading || !state.initialized) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-x-0 border-t-0 border-b-2 border-blue-600"></div>
      </div>
    );
  }
  if (state.isAuthenticated && !signInRejected) {
    return <Outlet />;
  }

  const redirect = `${location.pathname}${location.search}`;
  return (
    <Navigate to={`/login?redirect=${encodeURIComponent(redirect)}`} replace />
  );
};

/** Fetch the main pages once the app is idle, so the first click doesn't. */
function usePreloadPages() {
  useEffect(() => {
    const preload = () => {
      void Promise.all([
        loadWorkspace(),
        loadHome(),
        loadSettings(),
        import('@/components/Workspace/SpaceWorkspacePage'),
      ]).catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(preload, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(preload, 1500);
    return () => clearTimeout(timer);
  }, []);
}

const AppRoutes = () => {
  usePreloadPages();
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      {ENABLE_DESKTOP_REMOTE_CONTROL_FALLBACK ? (
        <Route path="/remote-control/:sessionId" element={<RemoteControl />} />
      ) : null}
      <Route element={<ProtectedRoute />}>
        {/* A Session in its own window: no app shell, sidebar or top bar. */}
        <Route path={SESSION_WINDOW_ROUTE} element={<SessionWindow />} />
        <Route element={<Layout />}>
          <Route
            element={<WorkspaceSettingsRouteLayout workspace={<Workspace />} />}
          >
            <Route index element={null} />
            <Route path="/home" element={<Home />} />
            <Route path="/settings" element={<Settings />} />
          </Route>
          {/* Pages a build adds from its own files; none ship here. */}
          {getAppExtensionRoutes().map((route) => (
            <Route
              key={route.path}
              path={route.path}
              element={<ErrorBoundary>{route.element}</ErrorBoundary>}
            />
          ))}
          <Route
            path="/history"
            element={<LegacyRouteRedirect kind="history" />}
          />
          <Route
            path="/workspace-configuration"
            element={<LegacyRouteRedirect kind="workspace-configuration" />}
          />
          <Route
            path="/workspace-bundles/install"
            element={<LegacyRouteRedirect kind="workspace-bundle-install" />}
          />
          <Route
            path="/agent-plugins/import"
            element={<LegacyRouteRedirect kind="agent-plugin-import" />}
          />
          <Route path="/setting" element={<LegacySettingRedirect />} />
          <Route path="/setting/*" element={<LegacySettingRedirect />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

export default AppRoutes;
