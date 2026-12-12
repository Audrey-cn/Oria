import { describe, expect, it, vi } from 'vitest';
import { packagedSkipReason, resolvePackagedExecutable } from '../electron/packaged-test-gate';

describe('packagedSkipReason', () => {
  it('lets the explicit skip win even when a stale executable exists', () => {
    const executableExists = vi.fn(() => true);

    expect(
      packagedSkipReason({
        executablePath: '/tmp/Oria',
        skipValue: '1',
        executableExists,
      })
    ).toContain('NEW_CC_SKIP_PACKAGED_E2E=0');
    expect(executableExists).not.toHaveBeenCalled();
  });

  it('requires an existing executable after explicit opt-in', () => {
    expect(
      packagedSkipReason({
        executablePath: '/tmp/missing',
        skipValue: '0',
        executableExists: () => false,
      })
    ).toContain('does not exist');
  });

  it('runs only with opt-in and an existing executable', () => {
    expect(
      packagedSkipReason({
        executablePath: '/tmp/Oria',
        skipValue: '0',
        executableExists: () => true,
      })
    ).toBeUndefined();
  });
});

describe('resolvePackagedExecutable', () => {
  it('maps macOS architecture targets to electron-builder output directories', () => {
    expect(
      resolvePackagedExecutable({
        platform: 'darwin',
        target: 'darwin-arm64',
        cwd: '/workspace',
      })
    ).toBe('/workspace/release/mac-arm64/Oria.app/Contents/MacOS/Oria');
    expect(
      resolvePackagedExecutable({
        platform: 'darwin',
        target: 'darwin-x64',
        cwd: '/workspace',
      })
    ).toBe('/workspace/release/mac/Oria.app/Contents/MacOS/Oria');
  });

  it('maps Windows and Linux to their unpacked output directories', () => {
    expect(
      resolvePackagedExecutable({ platform: 'win32', target: 'win32-x64', cwd: '/workspace' })
    ).toBe('/workspace/release/win-unpacked/Oria.exe');
    expect(
      resolvePackagedExecutable({ platform: 'win32', target: 'win32-arm64', cwd: '/workspace' })
    ).toBe('/workspace/release/win-arm64-unpacked/Oria.exe');
    expect(resolvePackagedExecutable({ platform: 'linux', cwd: '/workspace' })).toBe(
      '/workspace/release/linux-unpacked/oria'
    );
  });
});
