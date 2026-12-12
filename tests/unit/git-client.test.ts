import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockExecFile } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
}));

type ExecFileCallback = (error: Error | null, result?: { stdout: string; stderr: string }) => void;

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const patched = { ...actual, execFile: mockExecFile };
  return { ...patched, default: patched };
});

vi.mock('util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('util')>();
  return {
    ...actual,
    promisify: (fn: (...args: unknown[]) => unknown) => {
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          fn(...args, (err: Error | null, result: unknown) => {
            if (err) reject(err);
            else resolve(result);
          });
        });
    },
  };
});

import {
  readGitStatus,
  readGitStatusLine,
  readGitDiff,
  readGitNumstat,
  restoreGitFile,
} from '../../electron/modules/change-tracker/git-client';

beforeEach(() => {
  vi.clearAllMocks();
});

function mockSuccess(stdout: string) {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
      cb(null, { stdout, stderr: '' });
    }
  );
}

function mockError(err: Error = new Error('git not found')) {
  mockExecFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
      cb(err);
    }
  );
}

// ── readGitStatus ──────────────────────────────────────────────────────

describe('readGitStatus', () => {
  it('parses porcelain status output', async () => {
    mockSuccess(' M file.ts\0A  new.ts\0?? untracked.ts\0');
    const result = await readGitStatus('/project');
    expect(result).toBeDefined();
    expect(result!.get('file.ts')).toBe('modified: M');
    expect(result!.get('new.ts')).toBe('added:new');
    expect(result!.get('untracked.ts')).toBe('untracked:new');
  });

  it('handles renamed files', async () => {
    mockSuccess('R  new.ts\0old.ts\0');
    const result = await readGitStatus('/project');
    expect(result!.get('new.ts')).toBe('renamed:old.ts');
  });

  it('returns undefined on git error', async () => {
    mockError();
    expect(await readGitStatus('/project')).toBeUndefined();
  });

  it('handles empty output', async () => {
    mockSuccess('');
    const result = await readGitStatus('/project');
    expect(result!.size).toBe(0);
  });

  it('preserves raw whitespace and newline characters in paths', async () => {
    mockSuccess(' M  file.ts \0?? nested/new\nfile.ts\0');
    const result = await readGitStatus('/project');
    expect(result!.get(' file.ts ')).toBe('modified: M');
    expect(result!.get('nested/new\nfile.ts')).toBe('untracked:new');
  });
});

// ── readGitStatusLine ──────────────────────────────────────────────────

describe('readGitStatusLine', () => {
  it('returns the status line for a file', async () => {
    mockSuccess(' M file.ts\n');
    const result = await readGitStatusLine('/project', 'file.ts');
    expect(result).toBe(' M file.ts');
  });

  it('returns undefined on error', async () => {
    mockError();
    expect(await readGitStatusLine('/project', 'file.ts')).toBeUndefined();
  });

  it('returns undefined for empty output', async () => {
    mockSuccess('');
    expect(await readGitStatusLine('/project', 'file.ts')).toBeUndefined();
  });
});

// ── readGitDiff ────────────────────────────────────────────────────────

describe('readGitDiff', () => {
  it('returns unstaged diff if available', async () => {
    mockSuccess('diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts');
    const result = await readGitDiff('/project', 'file.ts');
    expect(result).toContain('diff --git');
  });

  it('falls back to cached diff if unstaged is empty', async () => {
    let callCount = 0;
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        callCount++;
        if (callCount === 1) {
          cb(null, { stdout: '', stderr: '' });
        } else {
          cb(null, { stdout: 'cached diff content', stderr: '' });
        }
      }
    );
    const result = await readGitDiff('/project', 'file.ts');
    expect(result).toBe('cached diff content');
  });

  it('returns empty string if both diffs are empty', async () => {
    mockSuccess('');
    const result = await readGitDiff('/project', 'file.ts');
    expect(result).toBe('');
  });

  it('returns empty string on error', async () => {
    mockError();
    expect(await readGitDiff('/project', 'file.ts')).toBe('');
  });
});

// ── readGitNumstat ─────────────────────────────────────────────────────

describe('readGitNumstat', () => {
  it('parses numstat output', async () => {
    let callCount = 0;
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        callCount++;
        if (callCount === 1) {
          cb(null, { stdout: '10\t5\tfile.ts\n3\t0\tnew.ts\n', stderr: '' });
        } else {
          cb(null, { stdout: '', stderr: '' });
        }
      }
    );
    const result = await readGitNumstat('/project');
    expect(result.get('file.ts')).toEqual({ additions: 10, deletions: 5 });
    expect(result.get('new.ts')).toEqual({ additions: 3, deletions: 0 });
  });

  it('handles binary files (dash values)', async () => {
    mockSuccess('-\t-\timage.png\n');
    const result = await readGitNumstat('/project');
    expect(result.get('image.png')).toEqual({ additions: 0, deletions: 0 });
  });

  it('merges unstaged and cached numstat', async () => {
    let callCount = 0;
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, cb: ExecFileCallback) => {
        callCount++;
        if (callCount === 1) {
          cb(null, { stdout: '5\t2\tfile.ts\n', stderr: '' });
        } else {
          cb(null, { stdout: '3\t1\tfile.ts\n', stderr: '' });
        }
      }
    );
    const result = await readGitNumstat('/project');
    expect(result.get('file.ts')).toEqual({ additions: 8, deletions: 3 });
  });

  it('returns empty map on error', async () => {
    mockError();
    const result = await readGitNumstat('/project');
    expect(result.size).toBe(0);
  });

  it('skips malformed lines', async () => {
    mockSuccess('10\t5\tfile.ts\nbadline\n3\t0\n');
    const result = await readGitNumstat('/project');
    expect(result.size).toBe(1);
  });
});

// ── restoreGitFile ─────────────────────────────────────────────────────

describe('restoreGitFile', () => {
  it('calls git restore', async () => {
    mockSuccess('');
    await restoreGitFile('/project', 'file.ts');
    expect(mockExecFile).toHaveBeenCalled();
    const args = mockExecFile.mock.calls[0][1] as string[];
    expect(args).toContain('restore');
  });

  it('falls back to git checkout on restore failure', async () => {
    let callCount = 0;
    mockExecFile.mockImplementation(
      (_cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
        callCount++;
        if (callCount === 1) {
          cb(new Error('restore failed'));
        } else {
          expect(args).toContain('checkout');
          cb(null, { stdout: '', stderr: '' });
        }
      }
    );
    await restoreGitFile('/project', 'file.ts');
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });
});
