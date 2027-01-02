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

import fs from 'fs';
import path from 'path';

const fsp = fs.promises;

/**
 * File system calls in flight at once. libuv runs four at a time by default,
 * so this only bounds how many are queued behind them: enough to keep its
 * threads busy, few enough that other work in the process is not starved.
 */
const DEFAULT_COPY_CONCURRENCY = 16;

type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/**
 * Runs at most `maxActive` tasks at once. After the first failure the tasks
 * still waiting fail with the same error instead of running, so a failed copy
 * stops instead of grinding through the rest of the tree.
 */
function createLimiter(maxActive: number): Limiter {
  let active = 0;
  let failure: { error: unknown } | null = null;
  const waiting: Array<() => void> = [];

  return async (task) => {
    if (active >= maxActive) {
      // The finishing task hands its slot over, so `active` stays as it is.
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active += 1;
    }

    try {
      if (failure) throw failure.error;
      return await task();
    } catch (error) {
      failure ??= { error };
      throw error;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

async function copySymlink(from: string, to: string): Promise<void> {
  const target = await fsp.readlink(from);
  try {
    await fsp.symlink(target, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    await fsp.rm(to, { recursive: true, force: true });
    await fsp.symlink(target, to);
  }
}

async function copyDirectory(
  src: string,
  dest: string,
  limit: Limiter,
  onEntryCopied?: () => void
): Promise<void> {
  // The slot is released before the children start, so a deep tree cannot
  // use up every slot on directories that are waiting for their contents.
  const { entries, mode, created } = await limit(async () => {
    const srcStat = await fsp.stat(src);
    const firstCreated = await fsp.mkdir(dest, { recursive: true });
    return {
      entries: await fsp.readdir(src, { withFileTypes: true }),
      mode: srcStat.mode,
      created: firstCreated !== undefined,
    };
  });

  // Wait for every child, even after one fails, so that nothing is still
  // writing to the destination when the copy rejects.
  const results = await Promise.allSettled(
    entries.map((entry) => {
      const from = path.join(src, entry.name);
      const to = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        return copyDirectory(from, to, limit, onEntryCopied);
      }
      if (entry.isSymbolicLink()) {
        return limit(() => copySymlink(from, to)).then(onEntryCopied);
      }
      if (entry.isFile()) {
        return limit(() => fsp.copyFile(from, to)).then(onEntryCopied);
      }
      return limit(() =>
        Promise.reject(
          new Error(`Cannot copy ${from}: not a file, directory or symlink`)
        )
      );
    })
  );
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;

  // Set the mode after the children, as fs.cpSync does, so a read-only source
  // directory can still be filled. An existing directory keeps its mode.
  if (created) await limit(() => fsp.chmod(dest, mode));
}

/**
 * Copies a directory tree without blocking the event loop.
 *
 * The result matches `fs.cpSync(src, dest, { recursive: true,
 * verbatimSymlinks: true })`: files keep their mode, symlinks keep their
 * target as written, and files already at the destination are overwritten.
 * `fs.cpSync` holds the thread until the whole tree is copied, which freezes
 * the window when called from the Electron main process, and `fs.promises.cp`
 * copies one entry at a time, which is several times slower on a tree of
 * tens of thousands of files.
 *
 * Rejects if any entry cannot be copied, once the copies already started have
 * settled. The destination is then left partly written.
 *
 * `onEntryCopied` is called after each file or symlink is copied, so a caller
 * can show progress against `countDirectoryTreeEntries(src)`.
 */
export async function copyDirectoryTree(
  src: string,
  dest: string,
  concurrency: number = DEFAULT_COPY_CONCURRENCY,
  onEntryCopied?: () => void
): Promise<void> {
  const srcStat = await fsp.stat(src);
  if (!srcStat.isDirectory()) {
    throw new Error(`Cannot copy ${src}: not a directory`);
  }

  await copyDirectory(
    src,
    dest,
    createLimiter(Math.max(1, concurrency)),
    onEntryCopied
  );
}

/**
 * The number of entries `copyDirectoryTree(src, …)` copies one by one: every
 * file and symlink in the tree, without following symlinks. Directories are
 * not counted.
 */
export async function countDirectoryTreeEntries(
  src: string,
  concurrency: number = DEFAULT_COPY_CONCURRENCY
): Promise<number> {
  const limit = createLimiter(Math.max(1, concurrency));
  const count = async (dir: string): Promise<number> => {
    const entries = await limit(() =>
      fsp.readdir(dir, { withFileTypes: true })
    );
    const counts = await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? count(path.join(dir, entry.name))
          : Promise.resolve(1)
      )
    );
    return counts.reduce((sum, value) => sum + value, 0);
  };
  return count(src);
}
