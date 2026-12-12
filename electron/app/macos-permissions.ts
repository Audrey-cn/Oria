import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as electron from 'electron';

export type OriaPrivacyPane = 'screen-capture' | 'accessibility' | 'microphone' | 'notifications';

export type MacOSPermissionStatus = 'granted' | 'denied' | 'not-determined' | 'unknown';

export const MACOS_PRIVACY_URLS: Record<OriaPrivacyPane, string> = {
  'screen-capture': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
};

interface MacOSPermissionDeps {
  platform: NodeJS.Platform;
  getMediaAccessStatus: (kind: 'screen' | 'microphone') => string;
  askForMediaAccess: (kind: 'microphone') => Promise<boolean>;
  isTrustedAccessibilityClient: (prompt: boolean) => boolean;
  getSources: (options: Electron.SourcesOptions) => Promise<unknown>;
  isNotificationSupported: () => boolean;
  openExternal: (url: string) => Promise<void>;
}

export function createMacOSPermissionHelpers(deps: MacOSPermissionDeps) {
  const pendingRequests = new Map<OriaPrivacyPane, Promise<MacOSPermissionStatus>>();

  function getMacOSPermissionStatus(pane: OriaPrivacyPane): MacOSPermissionStatus {
    if (deps.platform !== 'darwin') return 'unknown';
    try {
      if (pane === 'notifications') return 'unknown';
      if (pane === 'accessibility') {
        return deps.isTrustedAccessibilityClient(false) ? 'granted' : 'denied';
      }
      const status = deps.getMediaAccessStatus(pane === 'screen-capture' ? 'screen' : 'microphone');
      switch (status) {
        case 'granted':
        case 'not-determined':
        case 'denied':
          return status;
        case 'restricted':
          return 'denied';
        default:
          return 'unknown';
      }
    } catch {
      return 'unknown';
    }
  }

  async function requestNativePermission(pane: OriaPrivacyPane): Promise<MacOSPermissionStatus> {
    try {
      switch (pane) {
        case 'microphone':
          return (await deps.askForMediaAccess('microphone')) ? 'granted' : 'denied';
        case 'accessibility':
          return deps.isTrustedAccessibilityClient(true) ? 'granted' : 'denied';
        case 'screen-capture':
          if (getMacOSPermissionStatus(pane) === 'granted') return 'granted';
          await deps.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
          break;
        case 'notifications':
          // In Electron 44 this initializes the macOS notification presenter, which requests
          // authorization. Electron exposes system support but no read-only authorization API.
          deps.isNotificationSupported();
          break;
      }
    } catch {
      // A failed native request can still be followed by a status read and settings fallback.
    }
    return getMacOSPermissionStatus(pane);
  }

  async function requestMacOSPermission(
    pane: OriaPrivacyPane,
    opts?: { openSettingsFallback?: boolean }
  ): Promise<MacOSPermissionStatus> {
    if (deps.platform !== 'darwin') return 'unknown';

    let request = pendingRequests.get(pane);
    if (!request) {
      request = requestNativePermission(pane).finally(() => pendingRequests.delete(pane));
      pendingRequests.set(pane, request);
    }
    const status = await request;
    if (pane === 'notifications') {
      try {
        await deps.openExternal('x-apple.systempreferences:com.apple.preference.notifications');
      } catch {
        await deps.openExternal(MACOS_PRIVACY_URLS.notifications);
      }
    } else if (opts?.openSettingsFallback && status !== 'granted') {
      await deps.openExternal(MACOS_PRIVACY_URLS[pane]);
    }
    return status;
  }

  return { getMacOSPermissionStatus, requestMacOSPermission };
}

export const { getMacOSPermissionStatus, requestMacOSPermission } = createMacOSPermissionHelpers({
  platform: process.platform,
  getMediaAccessStatus: (kind) => electron.systemPreferences.getMediaAccessStatus(kind),
  askForMediaAccess: (kind) => electron.systemPreferences.askForMediaAccess(kind),
  isTrustedAccessibilityClient: (prompt) =>
    electron.systemPreferences.isTrustedAccessibilityClient(prompt),
  getSources: (options) => electron.desktopCapturer.getSources(options),
  isNotificationSupported: () => electron.Notification.isSupported(),
  openExternal: (url) => electron.shell.openExternal(url),
});

const LAUNCH_AGENT_LABEL = 'ai.oria.desktop';
const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '\r': '&#13;',
};

interface OpenAtLoginDeps {
  platform: NodeJS.Platform;
  app: {
    readonly isPackaged: boolean;
    getPath?: (name: 'exe') => string;
    getLoginItemSettings: () => { openAtLogin: boolean };
    setLoginItemSettings: (settings: Electron.Settings) => void;
  };
  homeDirectory?: string;
  executablePath?: string;
}

function validateExecutable(executable: string | undefined): string {
  if (
    !executable ||
    !path.isAbsolute(executable) ||
    /(?![\t\n\r])\p{Cc}|[\uFFFE\uFFFF]/u.test(executable)
  ) {
    throw new Error('Open at login requires an absolute app executable path.');
  }
  if (!fs.statSync(executable).isFile()) {
    throw new Error('Open at login requires an app executable file.');
  }
  fs.accessSync(executable, fs.constants.X_OK);
  return executable;
}

function writeLaunchAgent(plistPath: string, executable: string): void {
  const escaped = executable.replace(/[&<>\r]/g, (character) => XML_ESCAPES[character]);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${escaped}</string></array>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  const temporaryPath = `${plistPath}.${randomUUID()}.tmp`;
  const temporaryFile = fs.openSync(temporaryPath, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(temporaryFile, plist);
    } finally {
      fs.closeSync(temporaryFile);
    }
    fs.renameSync(temporaryPath, plistPath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

export function createOpenAtLoginHelpers(deps: OpenAtLoginDeps) {
  const plistPath = path.join(
    deps.homeDirectory ?? os.homedir(),
    'Library',
    'LaunchAgents',
    `${LAUNCH_AGENT_LABEL}.plist`
  );

  function readNativeStatus(): boolean | undefined {
    try {
      return deps.app.getLoginItemSettings().openAtLogin;
    } catch {
      return undefined;
    }
  }

  function getOpenAtLoginStatus(): boolean | undefined {
    const nativeStatus = readNativeStatus();
    if (deps.platform !== 'darwin' || nativeStatus === true) return nativeStatus;
    try {
      return fs.lstatSync(plistPath, { throwIfNoEntry: false })?.isFile() ? true : nativeStatus;
    } catch {
      return undefined;
    }
  }

  function setOpenAtLoginEnabled(openAtLogin: boolean): boolean {
    let nativeError: unknown;
    const settings = { openAtLogin, openAsHidden: false };
    try {
      deps.app.setLoginItemSettings(settings);
    } catch (error) {
      nativeError = error;
    }
    const nativeStatus = readNativeStatus();
    if (deps.platform === 'darwin') {
      if (!openAtLogin || nativeStatus === true) {
        fs.rmSync(plistPath, { force: true });
      } else {
        const executable =
          deps.executablePath ?? (deps.app.isPackaged ? deps.app.getPath?.('exe') : undefined);
        writeLaunchAgent(plistPath, validateExecutable(executable));
      }
    }

    const verifiedStatus = getOpenAtLoginStatus();
    if (verifiedStatus !== openAtLogin) {
      throw new Error('Could not verify the requested open-at-login state.', {
        cause: nativeError,
      });
    }
    return verifiedStatus;
  }

  return { getOpenAtLoginStatus, setOpenAtLoginEnabled };
}

export const { getOpenAtLoginStatus, setOpenAtLoginEnabled } = createOpenAtLoginHelpers({
  platform: process.platform,
  app: {
    get isPackaged() {
      return electron.app.isPackaged;
    },
    getPath: (name) => electron.app.getPath(name),
    getLoginItemSettings: () => electron.app.getLoginItemSettings(),
    setLoginItemSettings: (settings) => electron.app.setLoginItemSettings(settings),
  },
});
