import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join, resolve } from 'node:path';

// Mock fs/promises
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const patched = {
    ...actual,
    lstat: vi.fn().mockResolvedValue({ isFile: () => true, isSymbolicLink: () => false }),
    mkdir: vi.fn().mockResolvedValue(undefined),
    readdir: vi.fn().mockResolvedValue([]),
    readFile: vi.fn().mockResolvedValue(Buffer.from('')),
    rename: vi.fn().mockResolvedValue(undefined),
    rm: vi.fn().mockResolvedValue(undefined),
    stat: vi.fn().mockResolvedValue({ size: 100, mtimeMs: 1000 }),
    writeFile: vi.fn().mockResolvedValue(undefined),
  };
  return { ...patched, default: patched };
});

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const patched = {
    ...actual,
    createHash: () => ({
      update: () => ({
        digest: () => 'mockhash123',
      }),
    }),
    randomUUID: vi.fn(() => '00000000-0000-4000-8000-000000000001'),
  };
  return { ...patched, default: patched };
});

// Mock crypto to make hash deterministic
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  const patched = {
    ...actual,
    createHash: () => ({
      update: () => ({
        digest: () => 'mockhash123',
      }),
    }),
    randomUUID: vi.fn(() => '00000000-0000-4000-8000-000000000001'),
  };
  return { ...patched, default: patched };
});

import {
  captureFilesystem,
  saveSnapshotFiles,
  restoreSnapshotFile,
  SNAPSHOT_DIR,
  MAX_SNAPSHOT_FILES,
  MAX_FILE_BYTES,
  IGNORED_DIRS,
} from '../../electron/modules/change-tracker/snapshot-manager';
import { setChangeTrackerMetadataDir } from '../../electron/modules/change-tracker/persistence';
import { lstat, mkdir, readdir, readFile, rename, stat, writeFile } from 'fs/promises';

const mockReaddir = vi.mocked(readdir);
const mockLstat = vi.mocked(lstat);
const mockReadFile = vi.mocked(readFile);
const mockWriteFile = vi.mocked(writeFile);
const mockMkdir = vi.mocked(mkdir);
const mockRename = vi.mocked(rename);
const mockStat = vi.mocked(stat);
const WORKSPACE_ROOT = resolve('snapshot-workspace');
const METADATA_ROOT = resolve('snapshot-metadata');
const TARGET_FILE = join(WORKSPACE_ROOT, 'file.txt');

beforeEach(() => {
  mockLstat
    .mockReset()
    .mockResolvedValue({ isFile: () => true, isSymbolicLink: () => false } as never);
  mockReaddir.mockReset().mockResolvedValue([]);
  mockReadFile.mockReset().mockResolvedValue(Buffer.from(''));
  mockWriteFile.mockReset().mockResolvedValue(undefined);
  mockMkdir.mockReset().mockResolvedValue(undefined);
  mockRename.mockReset().mockResolvedValue(undefined);
  mockStat.mockReset().mockResolvedValue({ size: 100, mtimeMs: 1000 } as never);
  setChangeTrackerMetadataDir(METADATA_ROOT);
});

afterEach(() => setChangeTrackerMetadataDir(null));

function snapshotIndex(relativePath: string): string {
  return JSON.stringify([{ relativePath, hash: 'hash' }]);
}

// ── constants ──────────────────────────────────────────────────────────

describe('snapshot-manager constants', () => {
  it('exports SNAPSHOT_DIR', () => {
    expect(SNAPSHOT_DIR).toBe('.oria-snapshots');
  });

  it('exports MAX_SNAPSHOT_FILES', () => {
    expect(MAX_SNAPSHOT_FILES).toBe(800);
  });

  it('exports MAX_FILE_BYTES', () => {
    expect(MAX_FILE_BYTES).toBe(512 * 1024);
  });

  it('exports IGNORED_DIRS with common dirs', () => {
    expect(IGNORED_DIRS.has('.git')).toBe(true);
    expect(IGNORED_DIRS.has('node_modules')).toBe(true);
    expect(IGNORED_DIRS.has('dist')).toBe(true);
  });
});

// ── captureFilesystem ──────────────────────────────────────────────────

describe('captureFilesystem', () => {
  it('returns empty map for empty directory', async () => {
    mockReaddir.mockResolvedValueOnce([]);
    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.size).toBe(0);
  });

  it('hashes file contents', async () => {
    mockReaddir
      .mockResolvedValueOnce([
        { name: 'file.txt', isFile: () => true, isDirectory: () => false },
      ] as never[])
      .mockResolvedValue([]);
    mockStat.mockResolvedValueOnce({ size: 100, mtimeMs: 1000 } as never);
    mockReadFile.mockResolvedValueOnce(Buffer.from('hello'));

    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.size).toBe(1);
    expect(result.get('file.txt')).toBe('mockhash123');
  });

  it('recurses into subdirectories', async () => {
    mockReaddir
      .mockResolvedValueOnce([
        { name: 'sub', isFile: () => false, isDirectory: () => true },
      ] as never[])
      .mockResolvedValueOnce([
        { name: 'nested.txt', isFile: () => true, isDirectory: () => false },
      ] as never[]);
    mockStat.mockResolvedValueOnce({ size: 50, mtimeMs: 1000 } as never);
    mockReadFile.mockResolvedValueOnce(Buffer.from('content'));

    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.size).toBe(1);
    expect(result.get('sub/nested.txt')).toBe('mockhash123');
  });

  it('skips dotfiles except .env', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: '.gitignore', isFile: () => true, isDirectory: () => false },
      { name: '.env', isFile: () => true, isDirectory: () => false },
    ] as never[]);
    mockStat.mockResolvedValue({ size: 10, mtimeMs: 1000 } as never);
    mockReadFile.mockResolvedValue(Buffer.from('x'));

    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.has('.gitignore')).toBe(false);
    expect(result.has('.env')).toBe(true);
  });

  it('skips IGNORED_DIRS', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'node_modules', isFile: () => false, isDirectory: () => true },
      { name: 'src', isFile: () => false, isDirectory: () => true },
    ] as never[]);
    // src directory returns empty
    mockReaddir.mockResolvedValueOnce([]);

    await captureFilesystem(WORKSPACE_ROOT);
    // node_modules should be skipped, no further readdir for it
    expect(mockReaddir).toHaveBeenCalledTimes(2); // root + src
  });

  it('marks large files with size prefix', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'big.bin', isFile: () => true, isDirectory: () => false },
    ] as never[]);
    mockStat.mockResolvedValueOnce({
      size: MAX_FILE_BYTES + 1,
      mtimeMs: 5000,
    } as never);

    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.get('big.bin')).toContain('large:');
  });

  it('stops at MAX_SNAPSHOT_FILES limit', async () => {
    const entries = Array.from({ length: 900 }, (_, i) => ({
      name: `file${i}.txt`,
      isFile: () => true,
      isDirectory: () => false,
    }));
    mockReaddir.mockResolvedValueOnce(entries as never[]);
    mockStat.mockResolvedValue({ size: 10, mtimeMs: 1000 } as never);
    mockReadFile.mockResolvedValue(Buffer.from('x'));

    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.size).toBeLessThanOrEqual(MAX_SNAPSHOT_FILES);
  });

  it('handles readdir errors gracefully', async () => {
    mockReaddir.mockRejectedValueOnce(new Error('ENOENT'));
    const result = await captureFilesystem('/nonexistent');
    expect(result.size).toBe(0);
  });

  it('handles file read errors gracefully', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'locked.txt', isFile: () => true, isDirectory: () => false },
    ] as never[]);
    mockStat.mockRejectedValueOnce(new Error('EPERM'));

    const result = await captureFilesystem(WORKSPACE_ROOT);
    expect(result.size).toBe(0);
  });
});

// ── saveSnapshotFiles ──────────────────────────────────────────────────

describe('saveSnapshotFiles', () => {
  it('creates snapshot directory', async () => {
    const tracked = new Map<string, string>();
    await saveSnapshotFiles(WORKSPACE_ROOT, tracked);
    expect(mockMkdir).toHaveBeenCalled();
  });

  it('writes index.json with entries', async () => {
    const tracked = new Map([['file.txt', 'hash1']]);
    mockReadFile.mockResolvedValueOnce(Buffer.from('content'));

    await saveSnapshotFiles(WORKSPACE_ROOT, tracked);

    // writeFile should be called twice: once for file content, once for index.json
    expect(mockWriteFile).toHaveBeenCalledTimes(2);
    const indexCall = mockWriteFile.mock.calls.find((call) =>
      String(call[0]).includes('index.json')
    );
    expect(indexCall).toBeDefined();
    const entries = JSON.parse(String(indexCall![1]));
    expect(entries).toHaveLength(1);
    expect(entries[0].relativePath).toBe('file.txt');
  });

  it('skips files that cannot be read', async () => {
    const tracked = new Map([['missing.txt', 'hash1']]);
    mockReadFile.mockRejectedValueOnce(new Error('ENOENT'));

    await saveSnapshotFiles(WORKSPACE_ROOT, tracked);

    // Only index.json should be written
    const indexCall = mockWriteFile.mock.calls.find((call) =>
      String(call[0]).includes('index.json')
    );
    const entries = JSON.parse(String(indexCall![1]));
    expect(entries).toHaveLength(0);
  });

  it('handles multiple files', async () => {
    const tracked = new Map([
      ['a.txt', 'h1'],
      ['b.txt', 'h2'],
    ]);
    mockReadFile.mockResolvedValueOnce(Buffer.from('a')).mockResolvedValueOnce(Buffer.from('b'));

    await saveSnapshotFiles(WORKSPACE_ROOT, tracked);

    // 2 file writes + 1 index.json
    expect(mockWriteFile).toHaveBeenCalledTimes(3);
  });
});

// ── restoreSnapshotFile ────────────────────────────────────────────────

describe('restoreSnapshotFile', () => {
  it('throws when no snapshot directory exists', async () => {
    mockReaddir.mockRejectedValueOnce(new Error('ENOENT'));
    await expect(restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt')).rejects.toThrow(
      'No snapshot found'
    );
  });

  it('throws when no snap- directories found', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'other', isDirectory: () => true, isFile: () => false },
    ] as never[]);
    await expect(restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt')).rejects.toThrow(
      'No snapshot found'
    );
  });

  it('restores file from latest snapshot', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'snap-1000', isDirectory: () => true, isFile: () => false },
      { name: 'snap-2000', isDirectory: () => true, isFile: () => false },
    ] as never[]);
    mockReadFile
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockResolvedValueOnce(Buffer.from('restored content'));

    await restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt');

    expect(mockWriteFile).toHaveBeenCalledWith(TARGET_FILE, Buffer.from('restored content'));
  });

  it('tries next snapshot if first fails', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'snap-2000', isDirectory: () => true, isFile: () => false },
      { name: 'snap-1000', isDirectory: () => true, isFile: () => false },
    ] as never[]);
    mockReadFile
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockRejectedValueOnce(new Error('ENOENT'))
      .mockResolvedValueOnce(Buffer.from('fallback'));

    await restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt');

    expect(mockWriteFile).toHaveBeenCalledWith(TARGET_FILE, Buffer.from('fallback'));
  });

  it('throws when no snapshot has the file', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'snap-1000', isDirectory: () => true, isFile: () => false },
    ] as never[]);
    mockReadFile
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockRejectedValue(new Error('ENOENT'));

    await expect(restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt')).rejects.toThrow(
      'No snapshot content found'
    );
  });

  it('creates target directory if needed', async () => {
    mockReaddir.mockResolvedValueOnce([
      { name: 'snap-1000', isDirectory: () => true, isFile: () => false },
    ] as never[]);
    mockReadFile
      .mockResolvedValueOnce(snapshotIndex('deep/dir/file.txt'))
      .mockResolvedValueOnce(Buffer.from('content'));

    await restoreSnapshotFile(
      WORKSPACE_ROOT,
      join(WORKSPACE_ROOT, 'deep', 'dir', 'file.txt'),
      'deep/dir/file.txt'
    );

    expect(mockMkdir).toHaveBeenCalledWith(join(WORKSPACE_ROOT, 'deep', 'dir'), {
      recursive: true,
    });
  });

  it('reads a legacy repository-local snapshot as a read-only fallback', async () => {
    mockReaddir
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { name: 'snap-1000', isDirectory: () => true, isFile: () => false },
      ] as never[]);
    mockReadFile
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockResolvedValueOnce(Buffer.from('legacy baseline'));

    await restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt');

    expect(mockReadFile).toHaveBeenCalledWith(
      join(WORKSPACE_ROOT, '.newcc-snapshots', 'snap-1000', 'ZmlsZS50eHQ')
    );
    expect(mockWriteFile).toHaveBeenCalledWith(TARGET_FILE, Buffer.from('legacy baseline'));
  });

  it('prefers userData snapshots over legacy snapshots even if a legacy name sorts newer', async () => {
    mockReaddir
      .mockResolvedValueOnce([
        { name: 'snap-1000', isDirectory: () => true, isFile: () => false },
      ] as never[])
      .mockResolvedValueOnce([
        { name: 'snap-9999', isDirectory: () => true, isFile: () => false },
      ] as never[]);
    mockReadFile
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockResolvedValueOnce(snapshotIndex('file.txt'))
      .mockResolvedValueOnce(Buffer.from('userData baseline'));

    await restoreSnapshotFile(WORKSPACE_ROOT, TARGET_FILE, 'file.txt');

    expect(mockReadFile).toHaveBeenCalledWith(
      expect.stringContaining(
        join('change-tracker', 'workspaces', 'mockhash123', 'snapshots', 'snap-1000')
      )
    );
    expect(mockWriteFile).toHaveBeenCalledWith(TARGET_FILE, Buffer.from('userData baseline'));
  });

  it('rejects restore targets outside the workspace before reading metadata', async () => {
    await expect(
      restoreSnapshotFile(
        WORKSPACE_ROOT,
        join(dirname(WORKSPACE_ROOT), 'outside.txt'),
        '../outside.txt'
      )
    ).rejects.toThrow(/outside the selected workspace/i);
    expect(mockReaddir).not.toHaveBeenCalled();
  });
});
