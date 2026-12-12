import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock fs/promises
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const patched = {
    ...actual,
    readFile: vi.fn(),
    writeFile: vi.fn().mockResolvedValue(undefined),
    mkdir: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    rm: vi.fn().mockResolvedValue(undefined),
  };
  return { ...patched, default: patched };
});

import {
  PersistenceManager,
  setChangeTrackerMetadataDir,
  workspaceMetadataDir,
} from '../../electron/modules/change-tracker/persistence';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

const mockReadFile = vi.mocked(readFile);
const mockWriteFile = vi.mocked(writeFile);
const mockMkdir = vi.mocked(mkdir);
const mockRename = vi.mocked(rename);
const mockRm = vi.mocked(rm);

beforeEach(() => {
  mockReadFile
    .mockReset()
    .mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
  mockWriteFile.mockReset().mockResolvedValue(undefined);
  mockMkdir.mockReset().mockResolvedValue(undefined);
  mockRename.mockReset().mockResolvedValue(undefined);
  mockRm.mockReset().mockResolvedValue(undefined);
  setChangeTrackerMetadataDir('/metadata');
});

afterEach(() => setChangeTrackerMetadataDir(null));

// ── PersistenceManager ─────────────────────────────────────────────────

describe('PersistenceManager', () => {
  describe('load', () => {
    it('returns parsed state from file', async () => {
      const state = {
        version: '1.0',
        rootPath: '/project',
        changes: {},
        updatedAt: '2024-01-01',
      };
      mockReadFile.mockResolvedValueOnce(JSON.stringify(state));

      const pm = new PersistenceManager('/project');
      const result = await pm.load();
      expect(result).toEqual(state);
    });

    it('returns null when file does not exist', async () => {
      mockReadFile.mockRejectedValueOnce(new Error('ENOENT'));
      const pm = new PersistenceManager('/project');
      expect(await pm.load()).toBeNull();
    });

    it('rejects corrupt current JSON instead of reviving legacy state', async () => {
      mockReadFile.mockResolvedValueOnce('not json');
      const pm = new PersistenceManager('/project');
      await expect(pm.load()).rejects.toThrow(/corrupt/i);
    });

    it('rejects current state without a valid workspace root', async () => {
      mockReadFile.mockResolvedValueOnce(JSON.stringify({ version: '1.0', rootPath: null }));
      const pm = new PersistenceManager('/project');
      await expect(pm.load()).rejects.toThrow(/corrupt/i);
    });

    it('rejects current state without a changes map', async () => {
      mockReadFile.mockResolvedValueOnce(
        JSON.stringify({
          version: '1.0',
          rootPath: '/project',
          changes: null,
          updatedAt: '2024-01-01',
        })
      );
      const pm = new PersistenceManager('/project');
      await expect(pm.load()).rejects.toThrow(/corrupt/i);
    });
  });

  describe('save', () => {
    it('creates directory and writes state', async () => {
      const pm = new PersistenceManager('/project');
      const state = {
        version: '1.0',
        rootPath: '/project',
        changes: {},
        updatedAt: '2024-01-01',
      };
      await pm.save(state);

      const stateFile = join(workspaceMetadataDir('/project')!, 'review', 'changes.json');
      expect(mockMkdir).toHaveBeenCalledWith(join(workspaceMetadataDir('/project')!, 'review'), {
        recursive: true,
      });
      expect(mockWriteFile).toHaveBeenCalledWith(
        expect.stringContaining('.changes-'),
        JSON.stringify(state, null, 2),
        { encoding: 'utf-8', flag: 'wx', mode: 0o600 }
      );
      expect(mockRename).toHaveBeenCalledWith(expect.stringContaining('.changes-'), stateFile);
    });
  });

  describe('updateChange', () => {
    it('creates initial state if none exists', async () => {
      mockReadFile.mockRejectedValueOnce(new Error('ENOENT'));
      const pm = new PersistenceManager('/project');
      await pm.updateChange('file.ts', 'accepted', 'diff');

      expect(mockWriteFile).toHaveBeenCalled();
      const written = JSON.parse(mockWriteFile.mock.calls[0][1] as string);
      expect(written.changes['file.ts'].status).toBe('accepted');
      expect(written.changes['file.ts'].diff).toBe('diff');
    });

    it('updates existing state', async () => {
      const existing = {
        version: '1.0',
        rootPath: '/project',
        changes: { 'old.ts': { status: 'added', timestamp: '2024-01-01' } },
        updatedAt: '2024-01-01',
      };
      mockReadFile.mockResolvedValueOnce(JSON.stringify(existing));

      const pm = new PersistenceManager('/project');
      await pm.updateChange('new.ts', 'reverted');

      const written = JSON.parse(mockWriteFile.mock.calls[0][1] as string);
      expect(written.changes['old.ts']).toBeDefined();
      expect(written.changes['new.ts'].status).toBe('reverted');
    });
  });

  describe('saveHunkStatus', () => {
    it('creates hunks structure if none exists', async () => {
      mockReadFile.mockRejectedValueOnce(new Error('ENOENT'));
      const pm = new PersistenceManager('/project');
      await pm.saveHunkStatus('file.ts', 0, 'accepted');

      const written = JSON.parse(mockWriteFile.mock.calls[0][1] as string);
      expect(written.hunks['file.ts'][0]).toBe('accepted');
    });
  });

  describe('batchUpdate', () => {
    it('applies multiple updates at once', async () => {
      mockReadFile.mockRejectedValueOnce(new Error('ENOENT'));
      const pm = new PersistenceManager('/project');
      await pm.batchUpdate([
        { filePath: 'a.ts', status: 'accepted' },
        { filePath: 'b.ts', status: 'reverted', diff: 'diff-b' },
      ]);

      const written = JSON.parse(mockWriteFile.mock.calls[0][1] as string);
      expect(written.changes['a.ts'].status).toBe('accepted');
      expect(written.changes['b.ts'].status).toBe('reverted');
      expect(written.changes['b.ts'].diff).toBe('diff-b');
    });
  });

  describe('clear', () => {
    it('writes an empty current-state tombstone and leaves legacy repo metadata untouched', async () => {
      const pm = new PersistenceManager('/project');
      await pm.clear();
      const written = JSON.parse(mockWriteFile.mock.calls[0][1] as string);
      expect(written.changes).toEqual({});
      expect(mockRename).toHaveBeenCalled();
      expect(mockRm).not.toHaveBeenCalledWith('/project/.newcc', expect.anything());
    });
  });
});
