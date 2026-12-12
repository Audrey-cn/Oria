import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMacOSPermissionHelpers, createOpenAtLoginHelpers } from './macos-permissions';

function permissionFixture() {
  const deps = {
    platform: 'darwin' as NodeJS.Platform,
    getMediaAccessStatus: vi.fn<(kind: 'microphone' | 'screen') => string>(() => 'not-determined'),
    askForMediaAccess: vi.fn(async () => false),
    isTrustedAccessibilityClient: vi.fn(() => false),
    getSources: vi.fn<() => Promise<unknown>>(async () => []),
    isNotificationSupported: vi.fn(() => true),
    openExternal: vi.fn<(url: string) => Promise<void>>(async () => {}),
  };
  return { deps, ...createMacOSPermissionHelpers(deps) };
}

describe('macOS permissions', () => {
  it('reads permission state without triggering native requests', () => {
    const { deps, getMacOSPermissionStatus } = permissionFixture();
    deps.getMediaAccessStatus.mockImplementation((kind) =>
      kind === 'screen' ? 'restricted' : 'not-determined'
    );
    expect(getMacOSPermissionStatus('screen-capture')).toBe('denied');
    expect(getMacOSPermissionStatus('microphone')).toBe('not-determined');
    expect(getMacOSPermissionStatus('accessibility')).toBe('denied');
    expect(deps.isTrustedAccessibilityClient).toHaveBeenCalledWith(false);
    expect(getMacOSPermissionStatus('notifications')).toBe('unknown');
    expect(deps.isNotificationSupported).not.toHaveBeenCalled();
    expect(deps.askForMediaAccess).not.toHaveBeenCalled();
    expect(deps.getSources).not.toHaveBeenCalled();
  });

  it('does not call a macOS API on Windows', async () => {
    const { deps } = permissionFixture();
    const { requestMacOSPermission, getMacOSPermissionStatus } = createMacOSPermissionHelpers({
      ...deps,
      platform: 'win32',
    });
    expect(getMacOSPermissionStatus('microphone')).toBe('unknown');
    await expect(
      requestMacOSPermission('microphone', { openSettingsFallback: true })
    ).resolves.toBe('unknown');
    expect(deps.getMediaAccessStatus).not.toHaveBeenCalled();
    expect(deps.askForMediaAccess).not.toHaveBeenCalled();
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('requests microphone access before opening its settings on denial', async () => {
    const { deps, requestMacOSPermission } = permissionFixture();
    deps.openExternal.mockImplementation(async () => {
      expect(deps.askForMediaAccess).toHaveBeenCalledWith('microphone');
    });
    await expect(
      requestMacOSPermission('microphone', { openSettingsFallback: true })
    ).resolves.toBe('denied');
    expect(deps.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
    );
  });

  it('shares an in-flight native microphone request and skips settings on grant', async () => {
    const { deps, requestMacOSPermission } = permissionFixture();
    let grant!: (allowed: boolean) => void;
    deps.askForMediaAccess.mockReturnValue(
      new Promise((resolve) => {
        grant = resolve;
      })
    );
    const first = requestMacOSPermission('microphone', { openSettingsFallback: true });
    const second = requestMacOSPermission('microphone');
    grant(true);
    await expect(Promise.all([first, second])).resolves.toEqual(['granted', 'granted']);
    expect(deps.askForMediaAccess).toHaveBeenCalledTimes(1);
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('requests Accessibility trust and opens its pane if still untrusted', async () => {
    const { deps, requestMacOSPermission } = permissionFixture();
    await expect(
      requestMacOSPermission('accessibility', { openSettingsFallback: true })
    ).resolves.toBe('denied');
    expect(deps.isTrustedAccessibilityClient).toHaveBeenCalledWith(true);
    expect(deps.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    );
  });

  it('probes screen capture with a 1px thumbnail and reads back a grant', async () => {
    const { deps, requestMacOSPermission } = permissionFixture();
    deps.getMediaAccessStatus.mockReturnValueOnce('denied').mockReturnValue('granted');
    await expect(
      requestMacOSPermission('screen-capture', { openSettingsFallback: true })
    ).resolves.toBe('granted');
    expect(deps.getSources).toHaveBeenCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    });
    await requestMacOSPermission('screen-capture');
    expect(deps.getSources).toHaveBeenCalledTimes(1);
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('offers Screen Recording settings when the native probe rejects', async () => {
    const { deps, requestMacOSPermission } = permissionFixture();
    deps.getMediaAccessStatus.mockReturnValue('denied');
    deps.getSources.mockRejectedValue(new Error('permission denied'));
    await expect(requestMacOSPermission('screen-capture')).resolves.toBe('denied');
    expect(deps.openExternal).not.toHaveBeenCalled();
    await expect(
      requestMacOSPermission('screen-capture', { openSettingsFallback: true })
    ).resolves.toBe('denied');
    expect(deps.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    );
  });

  it('initializes notification authorization before trying the modern settings fallback', async () => {
    const { deps, requestMacOSPermission } = permissionFixture();
    deps.openExternal.mockImplementationOnce(async () => {
      expect(deps.isNotificationSupported).toHaveBeenCalledOnce();
      throw new Error('legacy settings URL unavailable');
    });
    await expect(
      requestMacOSPermission('notifications', { openSettingsFallback: true })
    ).resolves.toBe('unknown');
    expect(deps.openExternal).toHaveBeenNthCalledWith(
      2,
      'x-apple.systempreferences:com.apple.Notifications-Settings.extension'
    );
  });
});

describe('open at login', () => {
  let home: string;
  let plist: string;
  let executablePath: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'oria-login-test-'));
    plist = path.join(home, 'Library', 'LaunchAgents', 'ai.oria.desktop.plist');
    executablePath = path.join(home, 'Oria & Co');
    fs.writeFileSync(executablePath, '#!/bin/sh\n', { mode: 0o700 });
  });

  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  function loginFixture(platform: NodeJS.Platform = 'darwin') {
    const setLoginItemSettings = vi.fn<(settings: Electron.Settings) => void>();
    const getLoginItemSettings = vi.fn(() => ({ openAtLogin: false }));
    const app = { isPackaged: false, setLoginItemSettings, getLoginItemSettings };
    return {
      setLoginItemSettings,
      getLoginItemSettings,
      ...createOpenAtLoginHelpers({
        platform,
        homeDirectory: home,
        executablePath,
        app,
      }),
    };
  }

  it('prefers a verified native login item and removes any previous fallback', () => {
    const {
      getOpenAtLoginStatus,
      setOpenAtLoginEnabled,
      setLoginItemSettings,
      getLoginItemSettings,
    } = loginFixture();
    setOpenAtLoginEnabled(true);
    expect(fs.existsSync(plist)).toBe(true);
    getLoginItemSettings.mockReturnValue({ openAtLogin: true });
    setOpenAtLoginEnabled(true);
    expect(setLoginItemSettings).toHaveBeenLastCalledWith({
      openAtLogin: true,
      openAsHidden: false,
    });
    expect(getOpenAtLoginStatus()).toBe(true);
    expect(fs.existsSync(plist)).toBe(false);
  });

  it('installs a LaunchAgent when native enable does not stick and unlinks it on disable', () => {
    const { getOpenAtLoginStatus, setOpenAtLoginEnabled, setLoginItemSettings } = loginFixture();
    expect(getOpenAtLoginStatus()).toBe(false);
    expect(setOpenAtLoginEnabled(true)).toBe(true);
    expect(fs.readFileSync(plist, 'utf8')).toContain('Oria &amp; Co');
    expect(fs.readFileSync(plist, 'utf8')).toContain('<key>RunAtLoad</key>');
    expect(getOpenAtLoginStatus()).toBe(true);
    expect(setOpenAtLoginEnabled(false)).toBe(false);
    expect(setLoginItemSettings).toHaveBeenLastCalledWith({
      openAtLogin: false,
      openAsHidden: false,
    });
    expect(fs.existsSync(plist)).toBe(false);
    expect(getOpenAtLoginStatus()).toBe(false);
  });

  it('uses the packaged executable when native registration throws', () => {
    const { setOpenAtLoginEnabled } = createOpenAtLoginHelpers({
      platform: 'darwin',
      homeDirectory: home,
      app: {
        isPackaged: true,
        getPath: () => executablePath,
        getLoginItemSettings: () => ({ openAtLogin: false }),
        setLoginItemSettings: () => {
          throw new Error('SMAppService unavailable');
        },
      },
    });
    expect(setOpenAtLoginEnabled(true)).toBe(true);
    expect(fs.existsSync(plist)).toBe(true);
  });

  it('rejects an invalid explicit executable without installing an agent', () => {
    fs.chmodSync(executablePath, 0o600);
    const { getOpenAtLoginStatus, setOpenAtLoginEnabled } = loginFixture();
    expect(() => setOpenAtLoginEnabled(true)).toThrow();
    expect(getOpenAtLoginStatus()).toBe(false);
    expect(fs.existsSync(plist)).toBe(false);
  });

  it('does not install an agent for an unpackaged app without an explicit executable', () => {
    const getPath = vi.fn(() => executablePath);
    const { setOpenAtLoginEnabled } = createOpenAtLoginHelpers({
      platform: 'darwin',
      homeDirectory: home,
      app: {
        isPackaged: false,
        getPath,
        getLoginItemSettings: () => ({ openAtLogin: false }),
        setLoginItemSettings: vi.fn(),
      },
    });
    expect(() => setOpenAtLoginEnabled(true)).toThrow();
    expect(getPath).not.toHaveBeenCalled();
    expect(fs.existsSync(plist)).toBe(false);
  });

  it('does not install a LaunchAgent on Windows when native enable fails', () => {
    const { setOpenAtLoginEnabled } = loginFixture('win32');
    expect(() => setOpenAtLoginEnabled(true)).toThrow();
    expect(fs.existsSync(plist)).toBe(false);
  });

  it('removes the fallback on disable even if native disable fails to stick', () => {
    const { getOpenAtLoginStatus, setOpenAtLoginEnabled, getLoginItemSettings } = loginFixture();
    setOpenAtLoginEnabled(true);
    getLoginItemSettings.mockReturnValue({ openAtLogin: true });
    expect(() => setOpenAtLoginEnabled(false)).toThrow();
    expect(fs.existsSync(plist)).toBe(false);
    expect(getOpenAtLoginStatus()).toBe(true);
  });

  it('cannot report a verified disabled state when native status cannot be read', () => {
    const { getOpenAtLoginStatus, setOpenAtLoginEnabled, getLoginItemSettings } = loginFixture();
    setOpenAtLoginEnabled(true);
    getLoginItemSettings.mockImplementation(() => {
      throw new Error('status unavailable');
    });
    expect(getOpenAtLoginStatus()).toBe(true);
    expect(() => setOpenAtLoginEnabled(false)).toThrow();
    expect(getOpenAtLoginStatus()).toBeUndefined();
  });
});
