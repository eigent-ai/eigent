import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getDesktopDeviceName,
  getOrCreateDesktopInstanceId,
} from '../../../electron/main/desktopIdentity';

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eigent-device-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('main-process desktop identity', () => {
  it('atomically persists and reuses the first installation identity', () => {
    const directory = temporaryDirectory();
    const first = getOrCreateDesktopInstanceId(
      directory,
      'desk_migratedrendereridentity123'
    );
    const replay = getOrCreateDesktopInstanceId(
      directory,
      'desk_differentrendereridentity45'
    );

    expect(first).toBe('desk_migratedrendereridentity123');
    expect(replay).toBe(first);
    expect(
      fs.readFileSync(path.join(directory, 'desktop-instance-id'), 'utf-8')
    ).toBe(first);
  });

  it('generates a valid identity when no trusted migration value exists', () => {
    const identity = getOrCreateDesktopInstanceId(
      temporaryDirectory(),
      'browser-forgery'
    );

    expect(identity).toMatch(/^desk_[A-Za-z0-9_-]{16,128}$/);
  });
});

describe('getDesktopDeviceName', () => {
  it('uses the name set in macOS Settings', async () => {
    await expect(
      getDesktopDeviceName('darwin', async () => 'Studio iMac\n')
    ).resolves.toBe('Studio iMac');
  });

  it('falls back to the host name without its network suffix', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('studio-imac.local');
    await expect(getDesktopDeviceName('darwin', async () => '')).resolves.toBe(
      'studio-imac'
    );
  });

  it('uses the computer name on Windows and never asks macOS', async () => {
    vi.spyOn(os, 'hostname').mockReturnValue('DESKTOP-7Q');
    const readMacName = vi.fn(async () => 'unused');
    await expect(getDesktopDeviceName('win32', readMacName)).resolves.toBe(
      'DESKTOP-7Q'
    );
    expect(readMacName).not.toHaveBeenCalled();
  });
});
