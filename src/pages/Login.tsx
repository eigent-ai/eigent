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

import { Button } from '@/components/ui/button';
import { DsIcon } from '@/components/ui/ds-icon';
import { EigentAppIcon } from '@/components/Workspace/EigentAppIcon';
import { recordSignInFailed } from '@/lib/events/appEvents';
import { useAuthStore } from '@/store/authStore';
import { useStackApp } from '@stackframe/react';
import { ExternalLink, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { proxyFetchGet, proxyFetchPost } from '@/api/http';
import WindowControls from '@/components/WindowControls';
import { useHost } from '@/host';
import {
  DESKTOP_LOGIN_CALLBACK_URL,
  getExternalLoginUrl,
  getWebLoginCallbackUrl,
} from '@/pages/loginUtils';
import { useTranslation } from 'react-i18next';

import './Login.css';

const IS_LOCAL_MODE = import.meta.env.VITE_USE_LOCAL_PROXY === 'true';
let lock = false;

type LoginState = 'idle' | 'waiting' | 'retry' | 'redirecting' | 'loading';

export default function Login() {
  const host = useHost();
  // Always call hooks unconditionally - React Hooks must be called in the same order
  const _stackApp = useStackApp();
  const {
    setAuth,
    setModelType,
    setLocalProxyValue,
    setInitState,
    setIsFirstLaunch,
    signInRejected,
  } = useAuthStore();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const [loginState, setLoginState] = useState<LoginState>('idle');
  const busy = loginState !== 'idle' && loginState !== 'retry';
  const [generalError, setGeneralError] = useState('');
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null);
  const titlebarRef = useRef<HTMLDivElement>(null);
  const handledWebTokenRef = useRef<string | null>(null);
  const isDesktopHost = !!host?.ipcRenderer && !!host?.electronAPI;
  const redirectTo =
    new URLSearchParams(location.search).get('redirect') || '/';

  const getLoginErrorMessage = useCallback(
    (data: any) => {
      if (!data || typeof data !== 'object' || typeof data.code !== 'number') {
        return '';
      }

      if (data.code === 0) {
        return '';
      }

      if (data.code === 10) {
        return (
          data.text ||
          t('layout.login-failed-please-check-your-email-and-password')
        );
      }

      if (
        data.code === 1 &&
        Array.isArray(data.error) &&
        data.error.length > 0
      ) {
        const firstError = data.error[0];
        if (typeof firstError === 'string') {
          return firstError;
        }
        if (typeof firstError?.msg === 'string') {
          return firstError.msg;
        }
        if (typeof firstError?.message === 'string') {
          return firstError.message;
        }
      }

      return data.text || t('layout.login-failed-please-try-again');
    },
    [t]
  );

  // Auto login for local mode - calls /api/v1/user/auto-login
  const handleAutoLogin = async () => {
    setGeneralError('');
    setLoginState('loading');
    try {
      const data = await proxyFetchPost('/api/v1/user/auto-login', {});

      const errorMessage = getLoginErrorMessage(data);
      if (errorMessage) {
        setGeneralError(errorMessage);
        return;
      }

      setAuth({ email: data.email, ...data });
      setLocalProxyValue(import.meta.env.VITE_USE_LOCAL_PROXY || null);
      setModelType('custom');
      setInitState('done');
      setIsFirstLaunch(false);
      navigate(redirectTo, { replace: true });
    } catch (error: any) {
      console.error('Auto login failed:', error);
      recordSignInFailed({ reason: 'auto_login_error', method: 'auto' });
      setGeneralError(t('layout.login-failed-please-try-again'));
    } finally {
      setLoginState('idle');
    }
  };

  // Hybrid/app mode: handle Stack Auth callback (reuse existing OAuth flow)
  const handleLoginByStack = useCallback(
    async (token: string) => {
      try {
        const data = await proxyFetchPost(
          '/api/v1/login-by_stack?token=' + token,
          {
            token: token,
          }
        );

        const errorMessage = getLoginErrorMessage(data);
        if (errorMessage) {
          recordSignInFailed({ reason: 'rejected', method: 'stack' });
          setGeneralError(errorMessage);
          return;
        }
        setModelType('cloud');
        setAuth({ email: data.email, ...data });
        const localProxyValue = import.meta.env.VITE_USE_LOCAL_PROXY || null;
        setLocalProxyValue(localProxyValue);
        navigate(redirectTo, { replace: true });
      } catch (error: any) {
        console.error('Login failed:', error);
        recordSignInFailed({ reason: 'stack_error', method: 'stack' });
        setGeneralError(
          t('layout.login-failed-please-check-your-email-and-password')
        );
      } finally {
        setLoginState('idle');
      }
    },
    [
      navigate,
      setAuth,
      setModelType,
      setLocalProxyValue,
      setGeneralError,
      setLoginState,
      redirectTo,
      getLoginErrorMessage,
      t,
    ]
  );

  const handleGetToken = useCallback(
    async (code: string) => {
      const code_verifier = localStorage.getItem('stack-oauth-outer-');
      const formData = new URLSearchParams();
      formData.append(
        'redirect_uri',
        import.meta.env.PROD
          ? `${import.meta.env.VITE_BASE_URL}/api/v1/redirect/callback`
          : `${import.meta.env.VITE_PROXY_URL}/api/v1/redirect/callback`
      );
      formData.append('code_verifier', code_verifier || '');
      formData.append('code', code);
      formData.append('grant_type', 'authorization_code');
      formData.append('client_id', 'aa49cdd0-318e-46bd-a540-0f1e5f2b391f');
      formData.append(
        'client_secret',
        'pck_t13egrd9ve57tz52kfcd2s4h1zwya5502z43kr5xv5cx8'
      );

      try {
        const res = await fetch(
          'https://api.stack-auth.com/api/v1/auth/oauth/token',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            },
            body: formData,
          }
        );
        const data = await res.json();
        return data.access_token;
      } catch (error) {
        console.error(error);
        setLoginState('idle');
      }
    },
    [setLoginState]
  );

  const handleAuthCode = useCallback(
    async (event: any, code: string) => {
      if (lock || location.pathname !== '/login') return;

      lock = true;
      setGeneralError('');
      setLoginState('loading');
      let accessToken = await handleGetToken(code);
      handleLoginByStack(accessToken);
      setTimeout(() => {
        lock = false;
      }, 1500);
    },
    [location.pathname, handleLoginByStack, handleGetToken, setLoginState]
  );

  const handleTokenLogin = useCallback(
    async (token: string) => {
      if (!token) return;

      setGeneralError('');
      setLoginState('loading');
      setModelType('cloud');
      // Leave the user id to the token: a placeholder id would load Spaces
      // for an account that doesn't exist and create a blank one.
      setAuth({ email: '', token, username: '', user_id: null });
      setLocalProxyValue(import.meta.env.VITE_USE_LOCAL_PROXY || null);
      try {
        const userInfo = await proxyFetchGet('/api/v1/user');
        if (userInfo && userInfo.email) {
          setAuth({
            token,
            email: userInfo.email,
            username:
              userInfo.username ||
              userInfo.nickname ||
              userInfo.fullname ||
              userInfo.email?.split('@')[0] ||
              '',
            user_id:
              userInfo.id || JSON.parse(atob(token.split('.')[1])).id || null,
          });
        }
        navigate(redirectTo, { replace: true });
      } catch (e) {
        console.error('Failed to fetch user info:', e);
        recordSignInFailed({
          reason: 'user_fetch_error',
          method: 'token',
        });
        setGeneralError(t('layout.login-failed-please-try-again'));
      } finally {
        setLoginState('idle');
      }
    },
    [
      navigate,
      setAuth,
      setGeneralError,
      setLoginState,
      setLocalProxyValue,
      setModelType,
      redirectTo,
      t,
    ]
  );

  // Listen for direct token callback from Electron (eigent.ai login redirect)
  useEffect(() => {
    if (!host?.ipcRenderer) return;

    const handleTokenReceived = async (_event: any, token: string) => {
      await handleTokenLogin(token);
    };

    host.ipcRenderer.on('auth-token-received', handleTokenReceived);

    return () => {
      host.ipcRenderer?.off('auth-token-received', handleTokenReceived);
    };
  }, [handleTokenLogin, host]);

  // Listen for auth code callback from Electron (Stack Auth OAuth flow)
  useEffect(() => {
    if (!host?.ipcRenderer) return;
    host.ipcRenderer.on('auth-code-received', handleAuthCode);
    return () => {
      host.ipcRenderer?.off('auth-code-received', handleAuthCode);
    };
  }, [handleAuthCode, host]);

  useEffect(() => {
    if (IS_LOCAL_MODE || isDesktopHost) return;

    const token = new URLSearchParams(location.search).get('token');
    if (!token || handledWebTokenRef.current === token) return;

    handledWebTokenRef.current = token;
    handleTokenLogin(token);
  }, [handleTokenLogin, isDesktopHost, location.search]);

  useEffect(() => {
    if (!host?.electronAPI?.getPlatform) {
      return;
    }
    const p = host.electronAPI.getPlatform();
    if (p === 'darwin') {
      titlebarRef.current?.classList.add('mac');
    }
  }, [host]);

  // Hybrid/app mode: prepare auth callback URL on mount (don't auto-open browser)
  useEffect(() => {
    if (IS_LOCAL_MODE) return;

    const prepareCallbackUrl = async () => {
      let cbUrl: string;
      if (!isDesktopHost) {
        cbUrl = getWebLoginCallbackUrl(window.location.origin);
      } else if (import.meta.env.PROD) {
        cbUrl = DESKTOP_LOGIN_CALLBACK_URL;
      } else {
        cbUrl = DESKTOP_LOGIN_CALLBACK_URL;
        try {
          const url = await host?.ipcRenderer?.invoke('get-auth-callback-url');
          if (url) cbUrl = url;
        } catch {
          // Fallback to eigent:// protocol
        }
      }
      setCallbackUrl(cbUrl);
    };

    prepareCallbackUrl();
  }, [host, isDesktopHost]);

  // Focus can return before authentication finishes. Keep the browser
  // instruction visible and let the user reopen the link if needed.
  useEffect(() => {
    if (loginState !== 'waiting') return;

    const allowRetry = () =>
      setLoginState((state) => (state === 'waiting' ? 'retry' : state));
    window.addEventListener('focus', allowRetry);
    const timeout = window.setTimeout(allowRetry, 30_000);
    return () => {
      window.removeEventListener('focus', allowRetry);
      window.clearTimeout(timeout);
    };
  }, [loginState]);

  const handleExternalLogin = () => {
    setGeneralError('');
    const resolvedCallbackUrl =
      callbackUrl ||
      (isDesktopHost
        ? DESKTOP_LOGIN_CALLBACK_URL
        : getWebLoginCallbackUrl(window.location.origin));
    const loginUrl = getExternalLoginUrl(resolvedCallbackUrl);

    if (isDesktopHost) {
      setLoginState('waiting');
      window.open(loginUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    setLoginState('redirecting');
    window.location.assign(loginUrl);
  };

  const handleLogin = IS_LOCAL_MODE ? handleAutoLogin : handleExternalLogin;
  const alertMessage =
    generalError ||
    (signInRejected && loginState === 'idle'
      ? t('layout.login-no-longer-valid')
      : '');
  const browserLabel = t('layout.continue-in-browser');
  const loginLabel = {
    idle: IS_LOCAL_MODE
      ? t('layout.start-eigent')
      : t('layout.log-in-to-your-account'),
    waiting: browserLabel,
    retry: browserLabel,
    redirecting: t('layout.redirecting-to-login'),
    loading: t('layout.logging-in'),
  }[loginState];

  return (
    <div className="login-page relative flex h-full flex-col overflow-hidden">
      <div className="login-glass" aria-hidden="true" />
      {/* Titlebar with drag region and window controls */}
      <div
        className="window-chrome-safe-area absolute top-0 left-0 z-50 flex !h-10 items-center justify-between py-1 pl-2"
        id="login-titlebar"
        ref={titlebarRef}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* Center drag region */}
        <div
          className="flex h-full flex-1 items-center"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <div className="h-10 flex-1"></div>
        </div>

        {/* Right window controls */}
        <div
          style={
            {
              WebkitAppRegion: 'no-drag',
              pointerEvents: 'auto',
            } as React.CSSProperties
          }
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <WindowControls />
        </div>
      </div>

      <main
        data-ds-enter
        className="scrollbar-always-visible relative mt-ds-40 flex min-h-0 flex-1 flex-col overflow-y-auto px-ds-control-inline py-ds-12 sm:px-ds-card-inset sm:pt-ds-card-inset sm:pb-ds-64"
      >
        <div className="m-auto flex w-full shrink-0 flex-col items-center gap-ds-20 text-center sm:gap-ds-stack-section">
          <div className="flex w-full flex-col items-center gap-ds-12 sm:gap-ds-20">
            <EigentAppIcon className="size-ds-48 sm:size-ds-64" />
            <h1
              data-ds-enter-step="1"
              className="m-0 font-display text-ds-text-page font-semibold text-balance wrap-anywhere text-ds-ink-default-default sm:text-ds-text-display"
            >
              {t('layout.welcome-to-eigent')}
            </h1>
          </div>
          <div
            data-ds-enter-step="3"
            className="flex w-full max-w-xs flex-col gap-ds-stack-related"
          >
            <Button
              type="button"
              variant="primary"
              size="xl"
              className="w-full justify-center aria-disabled:cursor-wait"
              aria-disabled={busy}
              aria-busy={busy}
              onClick={busy ? undefined : handleLogin}
            >
              {busy && (
                <DsIcon
                  icon={LoaderCircle}
                  className="motion-safe:animate-spin"
                />
              )}
              {loginState === 'retry' && <DsIcon icon={ExternalLink} />}
              <span aria-live="polite">{loginLabel}</span>
            </Button>
            {alertMessage && (
              <p
                role="alert"
                className="m-0 text-ds-text-base break-words text-ds-text-status-error-strong-default"
              >
                {alertMessage}
              </p>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
