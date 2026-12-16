import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CDPClient, probePlaywrightAvailability } from '../../electron/modules/browser/CDPClient';

const h = vi.hoisted(() => ({
  arch: vi.fn<() => string>(),
  executablePath: vi.fn<() => string>(),
  launch: vi.fn(),
  install: vi.fn(),
  files: new Set<string>(),
  directories: new Map<string, string[]>(),
}));

vi.mock('playwright', () => ({ chromium: { executablePath: h.executablePath, launch: h.launch } }));
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));
vi.mock('node:child_process', () => ({ execFile: h.install }));
vi.mock('node:os', () => ({ platform: () => 'darwin', arch: h.arch }));
vi.mock('node:fs', () => ({
  existsSync: (file: string) => h.files.has(file),
  readdirSync: (directory: string) => h.directories.get(directory) ?? [],
  statSync: (file: string) => (h.files.has(file) ? { isFile: () => true, size: 42 } : undefined),
}));
vi.mock('../../electron/modules/logger', () => ({
  loggerService: { createModuleLogger: () => ({ warn: vi.fn(), info: vi.fn() }) },
}));

const cache = join('test', 'cache');
const name = 'Google Chrome for Testing';
function bundle(revision: string, arch = 'arm64') {
  const contents = join(cache, revision, 'chrome-mac-' + arch, name + '.app', 'Contents');
  const framework = join(contents, 'Frameworks', name + ' Framework.framework');
  return {
    launcher: join(contents, 'MacOS', name),
    linked: join(framework, name + ' Framework'),
    versions: join(framework, 'Versions'),
  };
}
const current = bundle('chromium-1255');
const older = bundle('chromium-1217');

function fallback(allowPlaywrightAutoDownload = false, headless = false) {
  return new CDPClient({
    headless,
    policy: { tier: 'playwright-fallback', allowPlaywrightAutoDownload },
  });
}

beforeEach(() => {
  vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', cache);
  vi.stubEnv('ORIA_PLAYWRIGHT_EXECUTABLE_PATH', '');
  h.files.clear();
  h.directories.clear();
  h.directories.set(cache, ['chromium-1217', 'chromium-1255']);
  h.arch.mockReturnValue('arm64');
  h.executablePath.mockReturnValue(current.launcher);
  h.launch.mockReset().mockRejectedValue(new Error('mock launch reached'));
  h.install.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Playwright macOS Chromium bundle detection', () => {
  it('rejects an orphan cached launcher even when the framework directory remains', async () => {
    h.files.add(older.launcher);
    h.directories.set(older.versions, ['147.0']);
    expect(await probePlaywrightAvailability()).toEqual({
      playwrightAvailable: true,
      chromiumAvailable: false,
    });
    await expect(fallback().connect()).rejects.toThrow(/Chromium/);
    expect(h.launch).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
  });

  it('skips an incomplete explicit and default path and uses a complete versioned cache', async () => {
    vi.stubEnv('ORIA_PLAYWRIGHT_EXECUTABLE_PATH', current.launcher);
    h.files.add(current.launcher);
    h.files.add(older.launcher);
    h.directories.set(older.versions, ['147.0']);
    h.files.add(join(older.versions, '147.0', name + ' Framework'));
    expect((await probePlaywrightAvailability()).chromiumAvailable).toBe(true);
    expect(h.launch).not.toHaveBeenCalled();
    await expect(fallback(true).connect()).rejects.toThrow('mock launch reached');
    expect(h.launch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ executablePath: older.launcher })
    );
    expect(h.install).not.toHaveBeenCalled();
  });

  it('rescans after an allowed repair and uses a complete framework symlink', async () => {
    h.files.add(current.launcher);
    h.install.mockImplementation((_binary, _args, _opts, callback) => {
      h.files.add(current.linked);
      callback(null);
    });
    await expect(fallback(true).connect()).rejects.toThrow('mock launch reached');
    expect(h.install).toHaveBeenCalledOnce();
    expect(h.install.mock.calls[0][1]).toEqual([
      expect.any(String),
      'install',
      'chromium',
      '--force',
      '--no-shell',
      '--no-remove',
    ]);
    expect(h.launch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ executablePath: current.launcher })
    );
  });

  it('uses the normal installer for a missing default and an orphaned old revision', async () => {
    h.files.add(older.launcher);
    h.install.mockImplementation((_binary, _args, _opts, callback) => {
      h.files.add(current.launcher);
      h.files.add(current.linked);
      callback(null);
    });
    await expect(fallback(true).connect()).rejects.toThrow('mock launch reached');
    expect(h.install.mock.calls[0][1]).toEqual([expect.any(String), 'install', 'chromium']);
    expect(h.launch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ executablePath: current.launcher })
    );
  });

  it('finds a complete cached Intel bundle and preserves custom launcher priority', async () => {
    h.arch.mockReturnValue('x64');
    const intel = bundle('chromium-1217', 'x64');
    h.files.add(intel.launcher);
    h.files.add(intel.linked);
    expect((await probePlaywrightAvailability()).chromiumAvailable).toBe(true);
    const wrapper = join('test', 'bin', 'Chromium');
    vi.stubEnv('ORIA_PLAYWRIGHT_EXECUTABLE_PATH', wrapper);
    h.files.add(wrapper);
    await expect(fallback(true).connect()).rejects.toThrow('mock launch reached');
    expect(h.launch.mock.calls.map(([options]) => options.executablePath)).toEqual([
      wrapper,
      intel.launcher,
    ]);
    expect(h.install).not.toHaveBeenCalled();
  });

  it('does not implicitly retry the rejected default launcher after an ineffective install', async () => {
    h.files.add(current.launcher);
    h.install.mockImplementation((_binary, _args, _opts, callback) => callback(null));
    await expect(fallback(true).connect()).rejects.toThrow(/Chromium/);
    expect(h.install).toHaveBeenCalledOnce();
    expect(h.launch).not.toHaveBeenCalled();
  });

  it('still permits the separate Playwright headless shell without downloading', async () => {
    h.files.add(current.launcher);
    await expect(fallback(false, true).connect()).rejects.toThrow('mock launch reached');
    expect(h.launch).toHaveBeenCalledExactlyOnceWith({ headless: true, slowMo: 0 });
    expect(h.install).not.toHaveBeenCalled();
  });
});
