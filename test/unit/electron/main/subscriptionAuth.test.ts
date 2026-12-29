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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Reversible fake for Electron safeStorage so the store can be exercised in a
// plain Node test environment.
let encryptionAvailable = true;
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => encryptionAvailable,
    encryptString: (s: string) => Buffer.from('enc:' + s, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8').replace(/^enc:/, ''),
  },
}));

vi.mock('electron-log', () => ({
  default: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

import {
  CodexBackendError,
  fetchCodexModels,
  fetchCodexUsage,
  parseCodexModels,
  parseCodexUsage,
} from '../../../../electron/main/subscriptionAuth/codexBackend';
import {
  CODEX_CLIENT_RELEASE_URL,
  DEFAULT_CODEX_CLIENT_VERSION,
  codexClientVersion,
  resetCodexClientVersion,
} from '../../../../electron/main/subscriptionAuth/codexClientVersion';
import {
  DEFAULT_CODEX_OAUTH_AUTH_URL,
  DEFAULT_CODEX_OAUTH_CLIENT_ID,
  DEFAULT_CODEX_OAUTH_REDIRECT_URI,
  DEFAULT_CODEX_OAUTH_SCOPES,
  DEFAULT_CODEX_OAUTH_TOKEN_URL,
  codexOAuthAuthUrl,
  codexOAuthClientId,
  codexOAuthRedirectUri,
  codexOAuthRevokeUrl,
  codexOAuthScopes,
  codexOAuthTokenUrl,
} from '../../../../electron/main/subscriptionAuth/codexOAuth';
import {
  disconnectCodexAccount,
  getUsableCodexCredential,
} from '../../../../electron/main/subscriptionAuth/credentialAccess';
import {
  clearCodexCredential,
  getCodexAccountStatus,
  getCodexAuthFilePath,
  loadCodexCredential,
  saveCodexCredential,
  setActiveCodexAccount,
} from '../../../../electron/main/subscriptionAuth/credentialStore';
import {
  createPkcePair,
  deriveCodeChallenge,
  generateCodeVerifier,
} from '../../../../electron/main/subscriptionAuth/pkce';
import { ensureCodexResolverServer } from '../../../../electron/main/subscriptionAuth/resolverServer';
import type {
  CodexCredential,
  CodexResolverRuntime,
} from '../../../../electron/main/subscriptionAuth/types';

const BASE64URL = /^[A-Za-z0-9_-]+$/;

describe('pkce', () => {
  it('generates a base64url verifier of >= 43 chars', () => {
    const v = generateCodeVerifier();
    expect(v).toMatch(BASE64URL);
    expect(v.length).toBeGreaterThanOrEqual(43);
  });

  it('derives a stable S256 challenge for a known verifier', () => {
    // RFC 7636 Appendix B test vector.
    const challenge = deriveCodeChallenge(
      'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    );
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('produces unique verifiers and states across calls', () => {
    const a = createPkcePair();
    const b = createPkcePair();
    expect(a.codeChallengeMethod).toBe('S256');
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
    expect(a.state).not.toBe(b.state);
    expect(a.codeChallenge).toBe(deriveCodeChallenge(a.codeVerifier));
  });
});

describe('codexOAuth', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses OpenAI Codex OAuth defaults without app configuration', () => {
    vi.stubEnv('CODEX_OAUTH_AUTH_URL', '');
    vi.stubEnv('CODEX_OAUTH_TOKEN_URL', '');
    vi.stubEnv('CODEX_OAUTH_CLIENT_ID', '');
    vi.stubEnv('CODEX_OAUTH_SCOPES', '');
    vi.stubEnv('CODEX_OAUTH_REDIRECT_URI', '');

    expect(codexOAuthAuthUrl()).toBe(DEFAULT_CODEX_OAUTH_AUTH_URL);
    expect(codexOAuthTokenUrl()).toBe(DEFAULT_CODEX_OAUTH_TOKEN_URL);
    expect(codexOAuthClientId()).toBe(DEFAULT_CODEX_OAUTH_CLIENT_ID);
    expect(codexOAuthScopes()).toBe(DEFAULT_CODEX_OAUTH_SCOPES);
    expect(codexOAuthRedirectUri()).toBe(DEFAULT_CODEX_OAUTH_REDIRECT_URI);
    expect(codexOAuthRevokeUrl()).toBe('https://auth.openai.com/oauth/revoke');
  });

  it('revokes at the server that issued the token', () => {
    vi.stubEnv('CODEX_OAUTH_TOKEN_URL', 'https://codex.example/oauth/token');
    expect(codexOAuthRevokeUrl()).toBe('https://codex.example/oauth/revoke');
    vi.stubEnv('CODEX_OAUTH_REVOKE_URL', 'https://codex.example/end');
    expect(codexOAuthRevokeUrl()).toBe('https://codex.example/end');
  });
});

describe('credentialStore', () => {
  const email = 'User.Name@example.com';
  let homeDir: string;

  beforeEach(() => {
    encryptionAvailable = true;
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-auth-test-'));
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const sample: CodexCredential = {
    access_token: 'access-123',
    refresh_token: 'refresh-456',
    token_type: 'Bearer',
    expires_at: '2026-06-24T12:00:00Z',
    account_label: 'user@example.com',
    scopes: ['openid', 'profile'],
    status: 'connected',
  };

  it('round-trips a credential through encrypted storage', () => {
    saveCodexCredential(email, sample);
    const loaded = loadCodexCredential(email);
    expect(loaded?.access_token).toBe('access-123');
    expect(loaded?.refresh_token).toBe('refresh-456');
    expect(loaded?.account_label).toBe('user@example.com');
    expect(loaded?.status).toBe('connected');
  });

  it('does not write the raw token to disk in plaintext', () => {
    saveCodexCredential(email, sample);
    const raw = fs.readFileSync(getCodexAuthFilePath(email), 'utf-8');
    expect(raw).not.toContain('access-123');
    expect(raw).not.toContain('refresh-456');
    // Non-sensitive metadata is allowed in plaintext.
    expect(raw).toContain('connected');
  });

  it('exposes a non-sensitive status view without token material', () => {
    const id = saveCodexCredential(email, sample);
    const view = getCodexAccountStatus(email);
    expect(id).toMatch(/^[0-9a-f]{16}$/u);
    expect(view).toEqual({
      connected: true,
      status: 'connected',
      account_label: 'user@example.com',
      expires_at: '2026-06-24T12:00:00Z',
      last_error_code: null,
      active_account_id: id,
      accounts: [
        {
          id,
          active: true,
          connected: true,
          status: 'connected',
          account_label: 'user@example.com',
          plan_type: null,
          expires_at: '2026-06-24T12:00:00Z',
          last_error_code: null,
        },
      ],
    });
    expect(JSON.stringify(view)).not.toContain('access-123');
  });

  it('reports not_connected before anything is stored', () => {
    expect(getCodexAccountStatus(email)).toEqual({
      connected: false,
      status: 'not_connected',
    });
    expect(loadCodexCredential(email)).toBeNull();
  });

  it('clears the credential on disconnect (idempotent)', () => {
    saveCodexCredential(email, sample);
    clearCodexCredential(email);
    expect(loadCodexCredential(email)).toBeNull();
    expect(getCodexAccountStatus(email).connected).toBe(false);
    // second clear must not throw
    expect(() => clearCodexCredential(email)).not.toThrow();
  });

  it('refuses to persist when OS encryption is unavailable', () => {
    encryptionAvailable = false;
    expect(() => saveCodexCredential(email, sample)).toThrow(/safeStorage/);
  });
});

describe('credentialStore with several logins', () => {
  const email = 'multi@example.com';
  let homeDir: string;

  beforeEach(() => {
    encryptionAvailable = true;
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-multi-test-'));
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const login = (
    label: string,
    workspace: string,
    token: string
  ): CodexCredential => ({
    access_token: token,
    refresh_token: `${token}-refresh`,
    token_type: 'Bearer',
    expires_at: null,
    account_label: label,
    external_account_id: workspace,
    plan_type: 'plus',
    status: 'connected',
  });

  it('keeps each ChatGPT login and lets one be active', () => {
    const work = saveCodexCredential(
      email,
      login('me@work.test', 'ws-team', 'work-token')
    );
    const home = saveCodexCredential(
      email,
      login('me@home.test', 'ws-personal', 'home-token')
    );
    expect(work).not.toBe(home);

    // The first login stays active until another is chosen.
    let view = getCodexAccountStatus(email);
    expect(view.active_account_id).toBe(work);
    expect(view.account_label).toBe('me@work.test');
    expect(view.accounts?.map((account) => account.id)).toEqual([work, home]);
    expect(view.accounts?.map((account) => account.active)).toEqual([
      true,
      false,
    ]);
    expect(view.accounts?.[1].plan_type).toBe('plus');
    expect(loadCodexCredential(email)?.access_token).toBe('work-token');
    expect(loadCodexCredential(email, home)?.access_token).toBe('home-token');

    expect(setActiveCodexAccount(email, home)).toBe(true);
    expect(setActiveCodexAccount(email, 'missing')).toBe(false);
    view = getCodexAccountStatus(email);
    expect(view.active_account_id).toBe(home);
    expect(loadCodexCredential(email)?.access_token).toBe('home-token');
  });

  it('replaces a login that signs in again instead of adding it twice', () => {
    const first = saveCodexCredential(
      email,
      login('me@work.test', 'ws-team', 'old-token')
    );
    const again = saveCodexCredential(
      email,
      login('ME@work.test', 'ws-team', 'new-token'),
      { activate: true }
    );
    expect(again).toBe(first);
    expect(getCodexAccountStatus(email).accounts).toHaveLength(1);
    expect(loadCodexCredential(email)?.access_token).toBe('new-token');
  });

  it('tells apart two people in one Team workspace', () => {
    const alice = saveCodexCredential(
      email,
      login('alice@team.test', 'ws-team', 'alice-token')
    );
    const bob = saveCodexCredential(
      email,
      login('bob@team.test', 'ws-team', 'bob-token')
    );
    expect(alice).not.toBe(bob);
    expect(getCodexAccountStatus(email).accounts).toHaveLength(2);
  });

  it('makes a new sign-in active when asked', () => {
    saveCodexCredential(email, login('me@work.test', 'ws-team', 'work-token'));
    const home = saveCodexCredential(
      email,
      login('me@home.test', 'ws-personal', 'home-token'),
      { activate: true }
    );
    expect(getCodexAccountStatus(email).active_account_id).toBe(home);
  });

  it('moves to the next login when the active one is removed', () => {
    const work = saveCodexCredential(
      email,
      login('me@work.test', 'ws-team', 'work-token')
    );
    const home = saveCodexCredential(
      email,
      login('me@home.test', 'ws-personal', 'home-token')
    );
    clearCodexCredential(email, work);
    const view = getCodexAccountStatus(email);
    expect(view.active_account_id).toBe(home);
    expect(view.accounts?.map((account) => account.id)).toEqual([home]);
    expect(loadCodexCredential(email, work)).toBeNull();

    clearCodexCredential(email, home);
    expect(getCodexAccountStatus(email)).toEqual({
      connected: false,
      status: 'not_connected',
    });
    expect(fs.existsSync(getCodexAuthFilePath(email))).toBe(false);
  });

  it('reads a single-login file from an earlier version', () => {
    const meta = {
      expires_at: null,
      account_label: 'legacy@example.com',
      external_account_id: 'ws-legacy',
      scopes: null,
      status: 'connected',
      last_error_code: null,
      last_error_message: null,
      updated_at: null,
    };
    const enc = Buffer.from(
      'enc:' +
        JSON.stringify({
          access_token: 'legacy-token',
          refresh_token: null,
          token_type: 'Bearer',
        }),
      'utf-8'
    ).toString('base64');
    fs.mkdirSync(path.dirname(getCodexAuthFilePath(email)), {
      recursive: true,
    });
    fs.writeFileSync(
      getCodexAuthFilePath(email),
      JSON.stringify({ v: 1, enc, meta })
    );

    const view = getCodexAccountStatus(email);
    expect(view.connected).toBe(true);
    expect(view.accounts).toHaveLength(1);
    // Read twice, the login keeps its id, so it can be chosen by id.
    expect(getCodexAccountStatus(email).active_account_id).toBe(
      view.active_account_id
    );
    expect(loadCodexCredential(email)?.access_token).toBe('legacy-token');

    // The next sign-in keeps the earlier login and saves both as v2.
    saveCodexCredential(email, login('me@home.test', 'ws-personal', 'home'));
    const raw = JSON.parse(
      fs.readFileSync(getCodexAuthFilePath(email), 'utf-8')
    );
    expect(raw.v).toBe(2);
    expect(raw.accounts).toHaveLength(2);
    expect(getCodexAccountStatus(email).account_label).toBe(
      'legacy@example.com'
    );
  });
});

describe('credentialAccess', () => {
  const email = 'access@example.com';
  let homeDir: string;

  beforeEach(() => {
    encryptionAvailable = true;
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-access-test-'));
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('refreshes an expired token once for callers that ask together', async () => {
    vi.stubEnv('CODEX_OAUTH_TOKEN_URL', 'https://codex.example/token');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        await gate;
        return new Response(
          JSON.stringify({
            access_token: 'fresh-token',
            refresh_token: 'fresh-refresh',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      });
    saveCodexCredential(email, {
      access_token: 'expired-token',
      refresh_token: 'one-time-refresh',
      token_type: 'Bearer',
      expires_at: '2000-01-01T00:00:00Z',
      account_label: 'access@example.com',
      status: 'connected',
    });

    const first = getUsableCodexCredential(email);
    const second = getUsableCodexCredential(email);
    release();
    const results = await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result.ok && result.credential.access_token).toBe('fresh-token');
    }
    expect(loadCodexCredential(email)?.refresh_token).toBe('fresh-refresh');
    expect(getCodexAccountStatus(email).accounts).toHaveLength(1);
  });

  const saved = (label: string, token: string): CodexCredential => ({
    access_token: token,
    refresh_token: `${token}-refresh`,
    token_type: 'Bearer',
    expires_at: null,
    account_label: label,
    status: 'connected',
  });
  const revokedTokens = (calls: unknown[][]) =>
    calls
      .filter(([url]) => String(url).endsWith('/oauth/revoke'))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

  it('disconnects one login and revokes its token', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(null, { status: 200 }));
    const work = saveCodexCredential(email, saved('me@work.test', 'work'));
    const home = saveCodexCredential(email, saved('me@home.test', 'home'));

    const { revoked } = disconnectCodexAccount(email, work);
    // Gone from this device at once, before OpenAI answers.
    expect(getCodexAccountStatus(email).accounts?.map(({ id }) => id)).toEqual([
      home,
    ]);
    expect(await revoked).toEqual([true]);
    expect(revokedTokens(fetchMock.mock.calls)).toEqual([
      {
        token: 'work-refresh',
        token_type_hint: 'refresh_token',
        client_id: DEFAULT_CODEX_OAUTH_CLIENT_ID,
      },
    ]);
  });

  it('disconnects every login while offline', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    saveCodexCredential(email, saved('me@work.test', 'work'));
    saveCodexCredential(email, {
      ...saved('me@home.test', 'home'),
      refresh_token: null,
    });

    const { revoked } = disconnectCodexAccount(email);
    expect(getCodexAccountStatus(email).connected).toBe(false);
    expect(fs.existsSync(getCodexAuthFilePath(email))).toBe(false);
    expect(await revoked).toEqual([false, false]);
  });

  it('does not bring a login back when a refresh ends after it is disconnected', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        if (String(input).endsWith('/oauth/revoke'))
          return new Response(null, { status: 200 });
        await gate;
        return new Response(
          JSON.stringify({
            access_token: 'fresh',
            refresh_token: 'fresh-refresh',
            expires_in: 3600,
          }),
          { status: 200 }
        );
      });
    const id = saveCodexCredential(email, {
      ...saved('me@work.test', 'old'),
      expires_at: '2000-01-01T00:00:00Z',
    });

    const refresh = getUsableCodexCredential(email, { accountId: id });
    disconnectCodexAccount(email, id);
    release();

    expect((await refresh).ok).toBe(false);
    expect(getCodexAccountStatus(email).connected).toBe(false);
    expect(
      revokedTokens(fetchMock.mock.calls).map(({ token }) => token)
    ).toEqual(['old-refresh', 'fresh-refresh']);
  });

  it('reports a login that is not saved', async () => {
    expect(await getUsableCodexCredential(email, { accountId: 'x' })).toEqual({
      ok: false,
      error_code: 'not_connected',
      expires_at: null,
    });
  });
});

describe('codexBackend', () => {
  beforeEach(() => {
    resetCodexClientVersion();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const jwt = (claims: Record<string, unknown>) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

  it('lists the models a picker shows, in the server order', () => {
    const models = parseCodexModels({
      models: [
        { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' },
        {
          slug: 'gpt-mini',
          display_name: 'GPT Mini',
          visibility: 'list',
          priority: 5,
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
          default_reasoning_level: 'low',
        },
        {
          slug: 'gpt-main',
          display_name: 'GPT Main',
          description: 'Best for most work',
          visibility: 'list',
          priority: 1,
        },
        { slug: 'gpt-main', display_name: 'Duplicate', priority: 0 },
        { display_name: 'No slug' },
        { slug: 'gpt-plain' },
      ],
    });
    expect(models.map((model) => model.slug)).toEqual([
      'gpt-main',
      'gpt-mini',
      'gpt-plain',
    ]);
    expect(models[0]).toEqual({
      slug: 'gpt-main',
      display_name: 'GPT Main',
      description: 'Best for most work',
      default_reasoning_level: null,
      supported_reasoning_levels: [],
    });
    expect(models[1].supported_reasoning_levels).toEqual(['low', 'high']);
    expect(models[2].display_name).toBe('gpt-plain');
    expect(parseCodexModels(null)).toEqual([]);
  });

  it('reads the plan usage windows', () => {
    const now = Date.parse('2026-12-17T12:00:00Z');
    const usage = parseCodexUsage(
      {
        plan_type: 'plus',
        rate_limit: {
          allowed: true,
          limit_reached: false,
          primary_window: {
            used_percent: 23.4,
            limit_window_seconds: 18000,
            reset_after_seconds: 3600,
            reset_at: now / 1000 + 3600,
          },
          secondary_window: {
            used_percent: 140,
            limit_window_seconds: 604800,
            reset_after_seconds: 86400,
          },
        },
      },
      now
    );
    expect(usage).toEqual({
      plan_type: 'plus',
      limit_reached: false,
      primary: {
        used_percent: 23.4,
        window_minutes: 300,
        resets_at: '2026-12-17T13:00:00.000Z',
      },
      secondary: {
        used_percent: 100,
        window_minutes: 10080,
        resets_at: '2026-12-18T12:00:00.000Z',
      },
      fetched_at: '2026-12-17T12:00:00.000Z',
    });
    expect(
      parseCodexUsage({ rate_limit: { allowed: false } }, now)
    ).toMatchObject({ limit_reached: true, primary: null, secondary: null });
  });

  it('asks for models as the signed-in ChatGPT account', async () => {
    const token = jwt({
      'https://api.openai.com/auth': { chatgpt_account_id: 'ws-123' },
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async (input) =>
          new Response(
            JSON.stringify(
              String(input) === CODEX_CLIENT_RELEASE_URL
                ? { version: '9.0.1' }
                : { models: [{ slug: 'gpt-main' }] }
            ),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      );
    const models = await fetchCodexModels(token);
    expect(models.map((model) => model.slug)).toEqual(['gpt-main']);
    // The release lookup carries nothing about the account.
    expect(JSON.stringify(fetchMock.mock.calls[0])).not.toContain(token);
    const [url, init] = fetchMock.mock.calls[1];
    expect(String(url)).toBe(
      'https://chatgpt.com/backend-api/codex/models?client_version=9.0.1'
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${token}`);
    expect(headers['chatgpt-account-id']).toBe('ws-123');
    expect(headers.originator).toBe('codex_cli_rs');
  });

  it('uses the configured Codex address and client version', async () => {
    vi.stubEnv('CODEX_MODEL_API_URL', 'https://proxy.example/codex/');
    vi.stubEnv('CODEX_CLIENT_VERSION', '1.2.3');
    vi.stubEnv('CODEX_USAGE_URL', 'https://proxy.example/usage');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () =>
          new Response(JSON.stringify({ models: [] }), { status: 200 })
      );
    await fetchCodexModels('token');
    await fetchCodexUsage('token');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://proxy.example/codex/models?client_version=1.2.3',
      'https://proxy.example/usage',
    ]);
  });

  it('names the newest Codex release, looked up once a day', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-29T12:00:00Z') });
    let version = '9.0.0';
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () => new Response(JSON.stringify({ version }), { status: 200 })
      );
    expect(
      await Promise.all([codexClientVersion(), codexClientVersion()])
    ).toEqual(['9.0.0', '9.0.0']);
    version = '9.1.0';
    vi.advanceTimersByTime(23 * 60 * 60 * 1000);
    expect(await codexClientVersion()).toBe('9.0.0');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    expect(await codexClientVersion()).toBe('9.1.0');
  });

  it.each([
    ['the registry is unreachable', () => Promise.reject(new Error('blocked'))],
    ['it answers an error', async () => new Response('', { status: 503 })],
    [
      'it names a pre-release',
      async () => new Response(JSON.stringify({ version: '9.0.0-alpha.1' })),
    ],
    [
      'it names an older release',
      async () => new Response(JSON.stringify({ version: '0.9.0' })),
    ],
  ])('uses the known Codex release when %s', async (_case, answer) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(answer);
    expect(await codexClientVersion()).toBe(DEFAULT_CODEX_CLIENT_VERSION);
  });

  it('reports a refused token as unauthorized', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 401 })
    );
    const error = await fetchCodexUsage('token').catch((cause) => cause);
    expect(error).toBeInstanceOf(CodexBackendError);
    expect(error).toMatchObject({
      status: 401,
      errorCode: 'codex_backend_unauthorized',
    });
  });
});

describe('resolverServer', () => {
  const email = 'resolver@example.com';
  let homeDir: string;
  let resolver: CodexResolverRuntime | null = null;

  beforeEach(() => {
    encryptionAvailable = true;
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-resolver-test-'));
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  });

  afterEach(async () => {
    if (resolver) {
      await resolver.close();
      resolver = null;
    }
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('requires the shared secret', async () => {
    resolver = await ensureCodexResolverServer();
    const response = await fetch(`${resolver.url}/codex/token`, {
      method: 'POST',
      body: JSON.stringify({ email }),
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).toEqual({ error_code: 'unauthorized' });
  });

  it('returns a local token only to authorized backend callers', async () => {
    saveCodexCredential(email, {
      access_token: 'resolver-token',
      refresh_token: null,
      token_type: 'Bearer',
      expires_at: null,
      status: 'connected_non_refreshable',
    });

    resolver = await ensureCodexResolverServer();
    const response = await fetch(`${resolver.url}/codex/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-eigent-resolver-secret': resolver.secret,
      },
      body: JSON.stringify({ email }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.access_token).toBe('resolver-token');
    expect(body.token_type).toBe('Bearer');
    expect(body.status).toBe('connected_non_refreshable');
  });

  it('refuses an expired non-refreshable token', async () => {
    saveCodexCredential(email, {
      access_token: 'expired-token',
      refresh_token: null,
      token_type: 'Bearer',
      expires_at: '2000-01-01T00:00:00Z',
      status: 'connected_non_refreshable',
    });

    resolver = await ensureCodexResolverServer();
    const response = await fetch(`${resolver.url}/codex/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-eigent-resolver-secret': resolver.secret,
      },
      body: JSON.stringify({ email }),
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).toMatchObject({
      error_code: 'token_expired',
      status: 'expired',
    });
    expect(JSON.stringify(body)).not.toContain('expired-token');
  });

  it('refreshes an expired token when a refresh token is available', async () => {
    vi.stubEnv('CODEX_OAUTH_TOKEN_URL', 'https://codex.example/token');
    vi.stubEnv('CODEX_OAUTH_CLIENT_ID', 'codex-client');
    const realFetch = globalThis.fetch.bind(globalThis);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === 'https://codex.example/token') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                access_token: 'fresh-token',
                refresh_token: 'fresh-refresh',
                token_type: 'Bearer',
                expires_in: 3600,
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }
            )
          );
        }
        return realFetch(input, init);
      });
    saveCodexCredential(email, {
      access_token: 'expired-token',
      refresh_token: 'old-refresh',
      token_type: 'Bearer',
      expires_at: '2000-01-01T00:00:00Z',
      status: 'connected',
    });

    resolver = await ensureCodexResolverServer();
    const response = await fetch(`${resolver.url}/codex/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-eigent-resolver-secret': resolver.secret,
      },
      body: JSON.stringify({ email }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.access_token).toBe('fresh-token');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://codex.example/token',
      expect.objectContaining({ method: 'POST' })
    );
    const saved = loadCodexCredential(email);
    expect(saved?.access_token).toBe('fresh-token');
    expect(saved?.refresh_token).toBe('fresh-refresh');
  });
});
