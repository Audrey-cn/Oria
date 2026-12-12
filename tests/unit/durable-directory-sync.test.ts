import { describe, expect, it, vi } from 'vitest';
import { fsyncDirectorySync, fsyncFileSync } from '@electron/shared/durable-fs';

function runtime(platform: NodeJS.Platform) {
  return {
    platform,
    openSync: vi.fn(() => 41),
    fsyncSync: vi.fn(),
    closeSync: vi.fn(),
  };
}

describe('durable directory sync', () => {
  it('does not request unsupported directory fsync on Windows', () => {
    const windows = runtime('win32');

    expect(() => fsyncDirectorySync('C:\\state', windows)).not.toThrow();
    expect(windows.openSync).not.toHaveBeenCalled();
    expect(windows.fsyncSync).not.toHaveBeenCalled();
    expect(windows.closeSync).not.toHaveBeenCalled();
  });

  it('keeps directory fsync durability on POSIX', () => {
    const posix = runtime('linux');

    fsyncDirectorySync('/state', posix);

    expect(posix.openSync).toHaveBeenCalledWith('/state', 'r');
    expect(posix.fsyncSync).toHaveBeenCalledWith(41);
    expect(posix.closeSync).toHaveBeenCalledWith(41);
  });

  it('closes the POSIX directory descriptor and propagates sync failures', () => {
    const posix = runtime('darwin');
    posix.fsyncSync.mockImplementation(() => {
      throw Object.assign(new Error('disk failure'), { code: 'EIO' });
    });

    expect(() => fsyncDirectorySync('/state', posix)).toThrow('disk failure');
    expect(posix.closeSync).toHaveBeenCalledWith(41);
  });
});

describe('durable file sync', () => {
  it('opens existing Windows files with write access before syncing', () => {
    const windows = runtime('win32');

    fsyncFileSync('C:\\state\\registry.json', windows);

    expect(windows.openSync).toHaveBeenCalledWith('C:\\state\\registry.json', 'r+');
    expect(windows.fsyncSync).toHaveBeenCalledWith(41);
    expect(windows.closeSync).toHaveBeenCalledWith(41);
  });

  it('keeps read-only path opens for existing POSIX files', () => {
    const posix = runtime('linux');

    fsyncFileSync('/state/registry.json', posix);

    expect(posix.openSync).toHaveBeenCalledWith('/state/registry.json', 'r');
    expect(posix.fsyncSync).toHaveBeenCalledWith(41);
    expect(posix.closeSync).toHaveBeenCalledWith(41);
  });

  it('closes the file descriptor and propagates sync failures', () => {
    const windows = runtime('win32');
    windows.fsyncSync.mockImplementation(() => {
      throw Object.assign(new Error('disk failure'), { code: 'EIO' });
    });

    expect(() => fsyncFileSync('C:\\state\\registry.json', windows)).toThrow('disk failure');
    expect(windows.closeSync).toHaveBeenCalledWith(41);
  });
});
