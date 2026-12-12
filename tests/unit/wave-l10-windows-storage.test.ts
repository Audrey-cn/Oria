import { renameSync } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { sanitizeOriaCorePythonEnvironment } from '../../electron/modules/oria-engine/python-env';
import * as worktreeDefaults from '../../electron/modules/worktree/default';
import * as durableFs from '../../electron/shared/durable-fs';

vi.mock('electron', () => ({ app: {} }));
vi.mock('../../electron/modules/session-store/service', () => ({ sessionStore: {} }));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rename: vi.fn(),
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  renameSync: vi.fn(),
}));

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe('atomic rename retries', () => {
  const asyncRename = vi.mocked(rename);
  const syncRename = vi.mocked(renameSync);

  beforeEach(() => {
    asyncRename.mockReset();
    syncRename.mockReset();
  });

  it.each(['EBUSY', 'EPERM', 'EACCES'])('retries %s on Windows', async (code) => {
    asyncRename.mockRejectedValueOnce(fsError(code)).mockResolvedValueOnce(undefined);

    await durableFs.renameWithRetry('staged', 'target', { platform: 'win32', baseDelayMs: 0 });

    expect(asyncRename.mock.calls).toEqual([
      ['staged', 'target'],
      ['staged', 'target'],
    ]);
  });

  it.each([
    { platform: 'win32', code: 'ENOENT' },
    { platform: 'linux', code: 'EBUSY' },
    { platform: 'darwin', code: 'EPERM' },
  ] as const)('propagates $code on $platform after one attempt', async ({ platform, code }) => {
    const failure = fsError(code);
    asyncRename.mockRejectedValue(failure);

    await expect(durableFs.renameWithRetry('staged', 'target', { platform })).rejects.toBe(failure);

    expect(asyncRename).toHaveBeenCalledTimes(1);
  });

  it('stops after the configured number of retries', async () => {
    const failure = fsError('EBUSY');
    asyncRename.mockRejectedValue(failure);

    await expect(
      durableFs.renameWithRetry('staged', 'target', {
        platform: 'win32',
        baseDelayMs: 0,
        maxRetries: 2,
      })
    ).rejects.toBe(failure);

    expect(asyncRename).toHaveBeenCalledTimes(3);
  });

  it('retries synchronous Windows renames', () => {
    syncRename.mockImplementationOnce(() => {
      throw fsError('EPERM');
    });

    durableFs.renameSyncWithRetry('staged', 'target', { platform: 'win32', baseDelayMs: 0 });

    expect(syncRename.mock.calls).toEqual([
      ['staged', 'target'],
      ['staged', 'target'],
    ]);
  });
});

describe('default worktree root', () => {
  const roaming = 'C:\\demo-profile\\AppData\\Roaming\\Oria';
  const local = 'C:\\demo-profile\\AppData\\Local';

  it('uses the short LocalAppData root on Windows', () => {
    expect(worktreeDefaults.resolveDefaultWorktreeRoot(roaming, 'win32', local)).toBe(
      'C:\\demo-profile\\AppData\\Local\\Oria\\wt'
    );
  });

  it.each([undefined, '', '   '])(
    'falls back to the short userData root for %s',
    (localAppData) => {
      expect(worktreeDefaults.resolveDefaultWorktreeRoot(roaming, 'win32', localAppData)).toBe(
        'C:\\demo-profile\\AppData\\Roaming\\Oria\\wt'
      );
    }
  );

  it.each(['darwin', 'linux'] as const)('preserves the userData default on %s', (platform) => {
    expect(worktreeDefaults.resolveDefaultWorktreeRoot('/user-data', platform, local)).toBe(
      '/user-data/managed-worktrees'
    );
  });
});

it('forces UTF-8 in the embedded Python environment', async () => {
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'oria-python-env-'));
  try {
    const instance = resolveNewCCOriaCoreInstance({ userDataPath, environment: {} });
    const source = { PYTHONUTF8: '0', PYTHONIOENCODING: 'cp936', pythonioencoding: 'cp936' };

    const env = sanitizeOriaCorePythonEnvironment(source, instance);

    expect(env.PYTHONUTF8).toBe('1');
    expect(env.PYTHONIOENCODING).toBe('utf-8');
    expect(env.pythonioencoding).toBeUndefined();
  } finally {
    await rm(userDataPath, { recursive: true, force: true });
  }
});
