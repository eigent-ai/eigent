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

// Desktop-local encrypted credential store for Codex subscription tokens.
//
// Design (see docs/models/codex-subscription-auth-review.md):
//   - Token material is encrypted at rest with Electron `safeStorage`
//     (OS keychain backed) and never leaves the user's machine.
//   - Non-sensitive metadata (status, label, expiry) is stored in plaintext
//     alongside the ciphertext so the UI can render status without decrypting.
//   - File lives under ~/.eigent/<tempEmail>/codex-auth.json, mode 0600.
//   - One Eigent user can save several ChatGPT logins. One of them is active:
//     runs and the token resolver use it unless a caller names another.
//
// This module is intentionally free of any Codex endpoint / OAuth-flow detail.
// It only persists/restores whatever credential the OAuth flow produces.

import { safeStorage } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type {
  CodexAccountStatus,
  CodexAccountStatusView,
  CodexAccountView,
  CodexCredential,
} from './types';

const FILE_NAME = 'codex-auth.json';
// v1 held one login: { v: 1, enc, meta }. v2 holds a list of them. A v1 file
// is read as a list of one and rewritten as v2 on the next save.
const LEGACY_FORMAT_VERSION = 1;
const FORMAT_VERSION = 2;

// Secret fields are encrypted; everything else is stored as plaintext metadata.
type SecretPayload = Pick<
  CodexCredential,
  'access_token' | 'refresh_token' | 'token_type'
>;

type MetaPayload = Omit<CodexCredential, keyof SecretPayload | 'account_id'>;

interface AccountRecord {
  id: string;
  // base64 of safeStorage-encrypted JSON(SecretPayload)
  enc: string;
  meta: MetaPayload;
}

interface OnDiskStore {
  v: typeof FORMAT_VERSION;
  active: string | null;
  accounts: AccountRecord[];
}

interface LegacyOnDiskRecord {
  v: typeof LEGACY_FORMAT_VERSION;
  enc: string;
  meta: MetaPayload;
}

// Mirror of envUtil.getEnvPath's email → folder derivation, kept local so this
// module has no side effects at import time.
function tempEmail(email: string): string {
  return email
    .split('@')[0]
    .replace(/[\\/*?:"<>|\s]/g, '_')
    .replace('.', '_');
}

export function getCodexAuthDir(email: string): string {
  return path.join(os.homedir(), '.eigent', tempEmail(email));
}

export function getCodexAuthFilePath(email: string): string {
  return path.join(getCodexAuthDir(email), FILE_NAME);
}

function assertEncryptionAvailable(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      'OS-level encryption (safeStorage) is unavailable; refusing to persist Codex tokens in plaintext.'
    );
  }
}

export function isConnectedCodexStatus(status: CodexAccountStatus): boolean {
  return status === 'connected' || status === 'connected_non_refreshable';
}

// The id a v1 file's single login gets, so it stays the same on every read.
const LEGACY_ACCOUNT_ID = 'default';

/**
 * Whether two saved logins are the same ChatGPT login. A workspace id alone is
 * not enough, since several people can share one Team workspace, so it is
 * paired with the person (email, else user id; v1 files saved no user id).
 */
function isSameCodexLogin(a: MetaPayload, b: MetaPayload): boolean {
  const person = (meta: MetaPayload) =>
    (meta.account_label || meta.external_user_id || '').toLowerCase();
  return (
    (a.external_account_id ?? '') === (b.external_account_id ?? '') &&
    person(a) === person(b)
  );
}

// A new login's local id: random, so it carries nothing about the account.
function newCodexAccountId(): string {
  return crypto.randomBytes(8).toString('hex');
}

function readStore(email: string): OnDiskStore | null {
  const file = getCodexAuthFilePath(email);
  if (!fs.existsSync(file)) return null;
  let parsed: Partial<OnDiskStore> | Partial<LegacyOnDiskRecord>;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.v === LEGACY_FORMAT_VERSION) {
    const legacy = parsed as LegacyOnDiskRecord;
    if (!legacy.enc || !legacy.meta) return null;
    return {
      v: FORMAT_VERSION,
      active: LEGACY_ACCOUNT_ID,
      accounts: [{ id: LEGACY_ACCOUNT_ID, enc: legacy.enc, meta: legacy.meta }],
    };
  }
  if (parsed.v !== FORMAT_VERSION) return null;
  const store = parsed as OnDiskStore;
  const accounts = Array.isArray(store.accounts)
    ? store.accounts.filter(
        (account): account is AccountRecord =>
          Boolean(account) &&
          typeof account.id === 'string' &&
          Boolean(account.id) &&
          typeof account.enc === 'string' &&
          Boolean(account.enc) &&
          Boolean(account.meta)
      )
    : [];
  if (!accounts.length) return null;
  return {
    v: FORMAT_VERSION,
    active: typeof store.active === 'string' ? store.active : null,
    accounts,
  };
}

function writeStore(email: string, store: OnDiskStore): void {
  const file = getCodexAuthFilePath(email);
  if (!store.accounts.length) {
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {
      // best-effort
    }
    return;
  }
  fs.mkdirSync(getCodexAuthDir(email), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(store), { mode: 0o600 });
  // writeFileSync's mode only applies on create; enforce on existing files too.
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // best-effort on platforms without POSIX perms
  }
}

// The login that runs use: the active one, else the first connected one,
// else the first saved one.
function activeRecord(store: OnDiskStore): AccountRecord {
  return (
    store.accounts.find((account) => account.id === store.active) ??
    store.accounts.find((account) =>
      isConnectedCodexStatus(account.meta.status)
    ) ??
    store.accounts[0]
  );
}

/**
 * Persist a credential, encrypting the secret fields at rest. A login that is
 * already saved (same ChatGPT workspace and person, or the `accountId` given)
 * is replaced; any other is added. Returns the login's local id.
 *
 * `activate` makes it the login that runs use. The first login saved is
 * always made active.
 */
export function saveCodexCredential(
  email: string,
  credential: CodexCredential,
  options: { activate?: boolean } = {}
): string {
  assertEncryptionAvailable();

  const secret: SecretPayload = {
    access_token: credential.access_token,
    refresh_token: credential.refresh_token ?? null,
    token_type: credential.token_type ?? null,
  };
  const meta: MetaPayload = {
    expires_at: credential.expires_at ?? null,
    account_label: credential.account_label ?? null,
    external_account_id: credential.external_account_id ?? null,
    external_user_id: credential.external_user_id ?? null,
    plan_type: credential.plan_type ?? null,
    scopes: credential.scopes ?? null,
    status: credential.status,
    last_error_code: credential.last_error_code ?? null,
    last_error_message: credential.last_error_message ?? null,
    updated_at: credential.updated_at ?? null,
  };
  const enc = safeStorage
    .encryptString(JSON.stringify(secret))
    .toString('base64');

  const store: OnDiskStore = readStore(email) ?? {
    v: FORMAT_VERSION,
    active: null,
    accounts: [],
  };
  const id =
    credential.account_id ||
    store.accounts.find((account) => isSameCodexLogin(account.meta, meta))
      ?.id ||
    newCodexAccountId();
  const record: AccountRecord = { id, enc, meta };
  const index = store.accounts.findIndex((account) => account.id === id);
  if (index >= 0) store.accounts[index] = record;
  else store.accounts.push(record);
  if (
    options.activate ||
    !store.accounts.some((account) => account.id === store.active)
  ) {
    store.active = id;
  }
  writeStore(email, store);
  return id;
}

/**
 * Load and decrypt a credential, or null if absent/unreadable. Without an
 * `accountId` it loads the active login.
 */
export function loadCodexCredential(
  email: string,
  accountId?: string | null
): CodexCredential | null {
  const store = readStore(email);
  if (!store) return null;
  const record = accountId
    ? store.accounts.find((account) => account.id === accountId)
    : activeRecord(store);
  if (!record) return null;
  assertEncryptionAvailable();
  let secret: SecretPayload;
  try {
    const plaintext = safeStorage.decryptString(
      Buffer.from(record.enc, 'base64')
    );
    secret = JSON.parse(plaintext) as SecretPayload;
  } catch {
    // Ciphertext unreadable (e.g. keychain rotated / different machine).
    return null;
  }
  return { ...record.meta, ...secret, account_id: record.id };
}

function accountView(record: AccountRecord, active: boolean): CodexAccountView {
  const { meta } = record;
  return {
    id: record.id,
    active,
    connected: isConnectedCodexStatus(meta.status),
    status: meta.status,
    account_label: meta.account_label ?? null,
    plan_type: meta.plan_type ?? null,
    expires_at: meta.expires_at ?? null,
    last_error_code: meta.last_error_code ?? null,
  };
}

/**
 * Read only the non-sensitive status view — no decryption, safe to hand to the
 * renderer. Returns a not_connected view when nothing is stored.
 */
export function getCodexAccountStatus(email: string): CodexAccountStatusView {
  const store = readStore(email);
  if (!store) {
    return { connected: false, status: 'not_connected' };
  }
  const active = activeRecord(store);
  const { meta } = active;
  return {
    connected: isConnectedCodexStatus(meta.status),
    status: meta.status,
    account_label: meta.account_label ?? null,
    expires_at: meta.expires_at ?? null,
    last_error_code: meta.last_error_code ?? null,
    active_account_id: active.id,
    accounts: store.accounts.map((account) =>
      accountView(account, account.id === active.id)
    ),
  };
}

/** The local ids of the saved logins. */
export function codexAccountIds(email: string): string[] {
  return readStore(email)?.accounts.map((account) => account.id) ?? [];
}

/** Make a saved login the one runs use. False when it is not saved. */
export function setActiveCodexAccount(
  email: string,
  accountId: string
): boolean {
  const store = readStore(email);
  if (!store?.accounts.some((account) => account.id === accountId)) {
    return false;
  }
  store.active = accountId;
  writeStore(email, store);
  return true;
}

/**
 * Remove a saved login (disconnect). Without an `accountId` every login is
 * removed. When the active login goes, the next connected one takes its
 * place. Idempotent.
 */
export function clearCodexCredential(
  email: string,
  accountId?: string | null
): void {
  const store = readStore(email);
  if (!store) {
    // Nothing readable: still remove an unreadable file on a full clear.
    if (!accountId)
      writeStore(email, { v: FORMAT_VERSION, active: null, accounts: [] });
    return;
  }
  if (!accountId) {
    writeStore(email, { ...store, accounts: [] });
    return;
  }
  const accounts = store.accounts.filter((account) => account.id !== accountId);
  if (accounts.length === store.accounts.length) return;
  const next: OnDiskStore = { ...store, accounts };
  if (
    store.active === accountId ||
    !accounts.some((a) => a.id === store.active)
  ) {
    next.active = accounts.length
      ? activeRecord({ ...next, active: null }).id
      : null;
  }
  writeStore(email, next);
}
