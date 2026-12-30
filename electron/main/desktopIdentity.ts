import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const DESKTOP_INSTANCE_ID_FILE = 'desktop-instance-id';
const VALID_DESKTOP_INSTANCE_ID = /^desk_[A-Za-z0-9_-]{16,128}$/;
const DEVICE_NAME_MAX = 80;

export function getOrCreateDesktopInstanceId(
  userDataPath: string,
  legacyRendererId?: string | null
): string {
  const identityPath = path.join(userDataPath, DESKTOP_INSTANCE_ID_FILE);
  try {
    const existing = fs.readFileSync(identityPath, 'utf-8').trim();
    if (VALID_DESKTOP_INSTANCE_ID.test(existing)) return existing;
  } catch (error: any) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const migrated = String(legacyRendererId || '').trim();
  const candidate = VALID_DESKTOP_INSTANCE_ID.test(migrated)
    ? migrated
    : `desk_${crypto.randomUUID().replaceAll('-', '')}`;
  try {
    fs.writeFileSync(identityPath, candidate, {
      encoding: 'utf-8',
      flag: 'wx',
      mode: 0o600,
    });
    return candidate;
  } catch (error: any) {
    if (error?.code !== 'EEXIST') throw error;
    const winner = fs.readFileSync(identityPath, 'utf-8').trim();
    if (!VALID_DESKTOP_INSTANCE_ID.test(winner)) {
      throw new Error('Desktop instance identity file is invalid');
    }
    return winner;
  }
}

/** The name set in macOS Settings, such as "Studio iMac"; empty on failure. */
async function readMacComputerName(): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)(
      '/usr/sbin/scutil',
      ['--get', 'ComputerName'],
      { timeout: 2000 }
    );
    return stdout;
  } catch {
    return '';
  }
}

/** The name people know this computer by, shown on the Spaces it holds. */
export async function getDesktopDeviceName(
  platform: string = process.platform,
  readComputerName: () => Promise<string> = readMacComputerName
): Promise<string> {
  const computerName =
    platform === 'darwin' ? (await readComputerName()).trim() : '';
  // A Mac's host name is the network form, such as "studio-imac.local".
  const name = computerName || os.hostname().replace(/\.local$/i, '');
  return name.trim().slice(0, DEVICE_NAME_MAX);
}
