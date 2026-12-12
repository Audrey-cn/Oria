// @vitest-environment node
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoUpdaterService } from '../../electron/modules/auto-updater/service';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  app: { isPackaged: true, getVersion: () => '1.0.0-beta.2' },
  exists: vi.fn(),
}));
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: h.exists,
}));
vi.mock('electron', () => ({
  app: h.app,
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send: h.send },
      },
    ],
  },
}));

const version = '1.0.0-beta.10';
const installer = `Oria-Setup-${version}.exe`;
const image = `Oria-${version}.AppImage`;
const payload = Buffer.alloc(123, 1);
const sha512 = createHash('sha512').update(payload).digest('base64');
function manifest(name = installer) {
  return { version, path: name, sha512, files: [{ url: name, size: 123, sha512 }] };
}
function release(names = ['latest.yml', installer]) {
  return {
    tag_name: 'v' + version,
    draft: false,
    prerelease: true,
    assets: names.map((name) => ({ name, size: 123 })),
  };
}
const fetchReleases = vi.fn();
const native = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(),
  downloadUpdate: vi.fn(),
  quitAndInstall: vi.fn(),
});
vi.mock('electron-updater', () => ({
  NsisUpdater: class {
    constructor() {
      return native;
    }
  },
  AppImageUpdater: class {
    constructor() {
      return native;
    }
  },
}));
function configure(platform = 'win32', arch = 'x64', env = {}) {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: platform },
      arch: { value: arch },
      env: { value: env },
      resourcesPath: { value: join('/app', 'resources') },
    })
  );
}
function response(data: unknown) {
  return { ok: true, json: async () => data };
}
let service: AutoUpdaterService;
let pendingFile: string;
beforeEach(() => {
  configure();
  h.app.isPackaged = true;
  h.exists.mockImplementation((file: string) => !file.endsWith('package-type'));
  vi.stubGlobal('fetch', fetchReleases.mockResolvedValue(response([release()])));
  native.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: manifest() });
  native.downloadUpdate.mockImplementation(async () => {
    native.emit('update-downloaded', { ...manifest(), downloadedFile: pendingFile });
    return [pendingFile];
  });
  service = new AutoUpdaterService();
});
afterEach(() => {
  native.removeAllListeners();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Oria release checks', () => {
  it('makes no requests in development or on initialization', async () => {
    service.initialize();
    expect(fetchReleases).not.toHaveBeenCalled();
    h.app.isPackaged = false;
    const development = new AutoUpdaterService();
    expect(development.isEnabled()).toBe(false);
    expect(await development.checkForUpdates()).toEqual({
      available: false,
      status: 'unavailable',
    });
    expect(fetchReleases).not.toHaveBeenCalled();
  });

  it('checks one public feed, selects by semver, and pins native metadata to the same tag', async () => {
    fetchReleases.mockResolvedValue(
      response([
        { ...release(), draft: true, tag_name: 'v2.0.0' },
        { ...release(), tag_name: 'v1.0.0-beta.3' },
        { ...release(), tag_name: 'v3.0.0/other' },
        release(),
      ])
    );
    expect(await service.downloadUpdate()).toBe(false);
    expect(await service.quitAndInstall()).toBe(false);
    const [a, b] = await Promise.all([service.checkForUpdates(), service.checkForUpdates()]);
    expect(a).toEqual({ available: true, status: 'available', canInstall: true, version });
    expect(b).toEqual(a);
    expect(fetchReleases).toHaveBeenCalledExactlyOnceWith(
      'https://api.github.com/repos/Audrey-cn/Oria/releases?per_page=100',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' })
    );
    expect(native.setFeedURL).toHaveBeenCalledExactlyOnceWith({
      provider: 'generic',
      channel: 'latest',
      url: `https://github.com/Audrey-cn/Oria/releases/download/v${version}/`,
    });
    expect(native).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowDowngrade: false,
      disableWebInstaller: true,
      requestHeaders: { 'x-user-staging-id': '' },
    });
    expect(native.downloadUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['darwin', 'x64', {}],
    ['linux', 'x64', {}],
    ['linux', 'x64', { APPDIR: '/other', APPIMAGE: '/other/Oria.AppImage' }],
    ['win32', 'arm64', {}],
    ['win32', 'x64', { PORTABLE_EXECUTABLE_FILE: 'portable.exe' }],
  ] as const)('offers manual updates on %s %s %j', async (platform, arch, env) => {
    configure(platform, arch, env);
    expect(service.isEnabled()).toBe(true);
    expect(await service.checkForUpdates()).toMatchObject({ version, canInstall: false });
    expect(await service.downloadUpdate()).toBe(false);
    expect(native.checkForUpdates).not.toHaveBeenCalled();
  });

  it('uses AppImage on Linux x64 when the beta manifest is present', async () => {
    configure('linux', 'x64', { APPDIR: '/app', APPIMAGE: '/downloads/Oria.AppImage' });
    fetchReleases.mockResolvedValue(response([release(['beta-linux.yml', image])]));
    native.checkForUpdates.mockResolvedValue({
      isUpdateAvailable: true,
      updateInfo: manifest(image),
    });
    expect(await service.checkForUpdates()).toMatchObject({ version, canInstall: true });
    expect(native.setFeedURL).toHaveBeenCalledWith(expect.objectContaining({ channel: 'beta' }));
  });

  it.each([
    null,
    { isUpdateAvailable: false, updateInfo: manifest() },
    { isUpdateAvailable: true, updateInfo: { ...manifest(), version: '1.0.0-beta.9' } },
    { isUpdateAvailable: true, updateInfo: manifest('https://example.com/file.exe') },
    { isUpdateAvailable: true, updateInfo: { ...manifest(), packages: {} } },
    { isUpdateAvailable: true, updateInfo: { ...manifest(), sha512: 'invalid' } },
  ])('rejects missing, unsupported or mismatched metadata (case %#)', async (result) => {
    native.checkForUpdates.mockResolvedValue(result);
    expect(await service.checkForUpdates()).toMatchObject({ version, canInstall: false });
    expect(await service.downloadUpdate()).toBe(false);
  });

  it('shows a manual update when native discovery fails and never calls it current', async () => {
    native.checkForUpdates.mockRejectedValueOnce(new Error('invalid metadata'));
    expect(await service.checkForUpdates()).toEqual({
      available: true,
      status: 'available',
      version,
      canInstall: false,
    });
    expect(h.send).toHaveBeenCalledExactlyOnceWith('auto-updater:update-available', {
      version,
      canInstall: false,
    });
    expect(await service.downloadUpdate()).toBe(false);
  });

  it.each([
    { ok: false },
    response([]),
    response({}),
    response([{ draft: false, tag_name: 'unversioned' }]),
  ])('treats unavailable release data as a failure (case %#)', async (data) => {
    fetchReleases.mockResolvedValueOnce(data);
    expect(await service.checkForUpdates()).toEqual({ available: false, status: 'error' });
    expect(h.send).toHaveBeenCalledExactlyOnceWith('auto-updater:error', expect.any(Object));
  });

  it('invalidates an earlier offer on missing metadata, network failure and older releases', async () => {
    await service.checkForUpdates();
    fetchReleases
      .mockResolvedValueOnce(response([release([installer])]))
      .mockRejectedValueOnce(new Error('private detail'))
      .mockResolvedValueOnce(response([{ ...release(), tag_name: 'v0.2.0' }]));
    expect(await service.checkForUpdates()).toMatchObject({ version, canInstall: false });
    expect(await service.downloadUpdate()).toBe(false);
    expect(await service.checkForUpdates()).toEqual({ available: false, status: 'error' });
    expect(h.send).not.toHaveBeenCalledWith('auto-updater:update-not-available');
    expect(JSON.stringify(h.send.mock.calls)).not.toContain('private detail');
    expect(await service.checkForUpdates()).toMatchObject({ available: false, status: 'current' });
    expect(await service.downloadUpdate()).toBe(false);
  });
});

describe('explicit download and restart', () => {
  let cache: string;
  beforeEach(async () => {
    cache = await mkdtemp(join(tmpdir(), 'oria-update-'));
    pendingFile = join(cache, installer);
    await writeFile(pendingFile, payload);
  });
  afterEach(async () => rm(cache, { recursive: true, force: true }));

  it('leaves the installer untouched when a download is cancelled', async () => {
    await service.checkForUpdates();
    native.downloadUpdate.mockRejectedValueOnce(new Error('cancelled'));
    expect(await service.downloadUpdate()).toBe(false);
    expect(await service.quitAndInstall()).toBe(false);
    expect(native.quitAndInstall).not.toHaveBeenCalled();
    expect(await service.downloadUpdate()).toBe(true);
    expect(native.quitAndInstall).not.toHaveBeenCalled();
  });

  it('retains progress and accepts restart only after both download signals agree', async () => {
    await service.checkForUpdates();
    let finish!: (files: string[]) => void;
    native.downloadUpdate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const first = service.downloadUpdate();
    const second = service.downloadUpdate();
    native.emit('download-progress', {
      percent: 42,
      bytesPerSecond: 1,
      transferred: 42,
      total: 100,
    });
    expect(h.send).toHaveBeenCalledWith(
      'auto-updater:download-progress',
      expect.objectContaining({ percent: 42 })
    );
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'downloading',
      version,
      percent: 42,
    });
    native.emit('update-downloaded', { ...manifest(), downloadedFile: pendingFile });
    expect(await service.quitAndInstall()).toBe(false);
    finish([pendingFile]);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(native.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'ready',
      version,
      percent: 100,
    });
    expect(fetchReleases).toHaveBeenCalledTimes(1);
    expect(native.quitAndInstall).not.toHaveBeenCalled();
    const installing = service.quitAndInstall();
    expect(native.quitAndInstall).not.toHaveBeenCalled();
    expect(await service.quitAndInstall()).toBe(false);
    expect(await installing).toBe(true);
    expect(await service.quitAndInstall()).toBe(false);
    expect(native.quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, true);
  });

  it.each(['removed', 'replaced'])(
    'refuses to install if the pending file was %s while waiting for confirmation',
    async (change) => {
      await service.checkForUpdates();
      expect(await service.downloadUpdate()).toBe(true);
      if (change === 'removed') await rm(pendingFile);
      else await writeFile(pendingFile, Buffer.alloc(payload.length, 2));
      expect(await service.quitAndInstall()).toBe(false);
      expect(native.quitAndInstall).not.toHaveBeenCalled();
      expect(await service.checkForUpdates()).toMatchObject({
        status: 'available',
        canInstall: true,
      });
    }
  );

  it('fails closed after the wrong version, allows a retry, and recovers from install errors', async () => {
    await service.checkForUpdates();
    native.downloadUpdate
      .mockImplementationOnce(async () => {
        native.emit('update-downloaded', {
          ...manifest(),
          version: '2.0.0',
          downloadedFile: pendingFile,
        });
        return [pendingFile];
      })
      .mockRejectedValueOnce(new Error('transfer interrupted'));
    expect(await service.downloadUpdate()).toBe(false);
    expect(await service.downloadUpdate()).toBe(false);
    expect(await service.quitAndInstall()).toBe(false);
    expect(await service.downloadUpdate()).toBe(true);
    native.quitAndInstall.mockImplementationOnce(() =>
      native.emit('error', new Error('private detail'))
    );
    expect(await service.quitAndInstall()).toBe(false);
    expect(await service.quitAndInstall()).toBe(false);
    expect(await service.checkForUpdates()).toMatchObject({
      status: 'available',
      canInstall: true,
    });
    expect(JSON.stringify(h.send.mock.calls)).not.toContain('private detail');
  });
});
