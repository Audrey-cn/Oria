import { closeSync, fsyncSync, openSync, renameSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

interface RenameRetryOptions {
  platform?: NodeJS.Platform;
  maxRetries?: number;
  baseDelayMs?: number;
}

function isTransientRenameError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function renameRetryDelay(baseDelayMs: number, attempt: number): number {
  return Math.min(baseDelayMs * 2 ** attempt, 200);
}

export async function renameWithRetry(
  from: string,
  to: string,
  { platform = process.platform, maxRetries = 5, baseDelayMs = 20 }: RenameRetryOptions = {}
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (platform !== 'win32' || !(attempt < maxRetries) || !isTransientRenameError(error)) {
        throw error;
      }
      const retryDelay = renameRetryDelay(baseDelayMs, attempt);
      if (retryDelay > 0) await delay(retryDelay);
    }
  }
}

export function renameSyncWithRetry(
  from: string,
  to: string,
  { platform = process.platform, maxRetries = 5, baseDelayMs = 20 }: RenameRetryOptions = {}
): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (platform !== 'win32' || !(attempt < maxRetries) || !isTransientRenameError(error)) {
        throw error;
      }
      const retryDelay = renameRetryDelay(baseDelayMs, attempt);
      if (retryDelay > 0) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelay);
      }
    }
  }
}

export interface DirectorySyncRuntime {
  readonly platform: NodeJS.Platform;
  readonly openSync: (path: string, flags: string) => number;
  readonly fsyncSync: (descriptor: number) => void;
  readonly closeSync: (descriptor: number) => void;
}

const nodeRuntime: DirectorySyncRuntime = {
  platform: process.platform,
  openSync,
  fsyncSync,
  closeSync,
};

/**
 * Flush a directory entry after an atomic rename where the platform supports it.
 * Windows rejects directory fsync with EPERM, while staged-file fsync remains
 * the durability boundary available through Node on that platform.
 */
export function fsyncDirectorySync(
  path: string,
  runtime: DirectorySyncRuntime = nodeRuntime
): void {
  if (runtime.platform === 'win32') return;
  const descriptor = runtime.openSync(path, 'r');
  try {
    runtime.fsyncSync(descriptor);
  } finally {
    runtime.closeSync(descriptor);
  }
}

/**
 * Flush an existing file through a descriptor with the access Windows requires.
 * Windows rejects fsync on read-only descriptors, while POSIX does not require
 * write access and should retain its narrower read-only open.
 */
export function fsyncFileSync(path: string, runtime: DirectorySyncRuntime = nodeRuntime): void {
  const descriptor = runtime.openSync(path, runtime.platform === 'win32' ? 'r+' : 'r');
  try {
    runtime.fsyncSync(descriptor);
  } finally {
    runtime.closeSync(descriptor);
  }
}
