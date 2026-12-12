import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix } from 'node:path';

const MACOS_LABEL = 'ai.oria.daemon';
const LINUX_UNIT_NAME = 'oria-daemon.service';
const WINDOWS_LAUNCHER_NAME = 'OriaDaemon.cmd';
const INSTANCE_DIR_FLAG = '--instance-dir';

interface DaemonLaunchPaths {
  executablePath: string;
  instanceDir: string;
}

export interface DaemonAutoStartOptions extends DaemonLaunchPaths {
  logDir: string;
}

interface DaemonService {
  platform: 'darwin' | 'linux' | 'win32';
  servicePath: string;
}

export interface DaemonAutoStartDeps {
  platform?: NodeJS.Platform;
  homeDirectory?: string;
  /** Register or reload the service after its new definition is installed. */
  activate?: (service: DaemonService) => void | Promise<void>;
  /** Stop and unregister the service while its definition is still available. */
  deactivate?: (service: DaemonService) => void | Promise<void>;
}

export interface DaemonAutoStartStatus {
  supported: boolean;
  /** Whether the service definition is installed. */
  enabled: boolean;
  platform: NodeJS.Platform;
  servicePath: string | null;
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

function requireAbsolutePath(value: string, name: string): void {
  if (
    typeof value !== 'string' ||
    !posix.isAbsolute(value) ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\uFFFE\uFFFF]/u.test(value)
  ) {
    throw new Error(`${name} must be an absolute path without control characters or line breaks.`);
  }
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character]);
}

function quoteSystemdArgument(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&').replace(/%/g, '%%')}"`;
}

export function buildMacOSDaemonPlist({
  executablePath,
  instanceDir,
  logDir,
}: DaemonAutoStartOptions): string {
  requireAbsolutePath(executablePath, 'executablePath');
  requireAbsolutePath(instanceDir, 'instanceDir');
  requireAbsolutePath(logDir, 'logDir');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MACOS_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(executablePath)}</string>
    <string>${INSTANCE_DIR_FLAG}</string>
    <string>${escapeXml(instanceDir)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>Nice</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(posix.join(logDir, 'oria-daemon.stdout.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(posix.join(logDir, 'oria-daemon.stderr.log'))}</string>
</dict>
</plist>
`;
}

export function buildLinuxSystemdUnit({ executablePath, instanceDir }: DaemonLaunchPaths): string {
  requireAbsolutePath(executablePath, 'executablePath');
  // systemd validates the executable name after unquoting the command line.
  if (/["'\\*?[]/.test(executablePath) || /\/(?:\.{1,2})?$/.test(executablePath)) {
    throw new Error('executablePath must name a file that systemd can execute directly.');
  }
  requireAbsolutePath(instanceDir, 'instanceDir');
  // ExecStart runs directly. The ':' prefix also disables systemd's dollar expansion.
  return `[Unit]
Description=Oria daemon

[Service]
ExecStart=:${quoteSystemdArgument(executablePath)} ${INSTANCE_DIR_FLAG} ${quoteSystemdArgument(instanceDir)}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
}

function requireSafeWindowsPath(value: string, name: string): void {
  if (
    typeof value !== 'string' ||
    (!posix.isAbsolute(value) && !/^[A-Za-z]:[\\/]/.test(value)) ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\uFFFE\uFFFF"%&|<>^]/u.test(value)
  ) {
    throw new Error(
      `${name} must be an absolute path without shell metacharacters or control characters.`
    );
  }
}

export function buildWindowsDaemonLauncher({
  executablePath,
  instanceDir,
}: DaemonLaunchPaths): string {
  requireSafeWindowsPath(executablePath, 'executablePath');
  requireSafeWindowsPath(instanceDir, 'instanceDir');
  return `@echo off\r\nstart "" /B "${executablePath}" ${INSTANCE_DIR_FLAG} "${instanceDir}"\r\n`;
}

async function writeServiceDefinition(servicePath: string, definition: string): Promise<void> {
  const directory = posix.dirname(servicePath);
  await mkdir(directory, { recursive: true });
  const temporaryPath = posix.join(directory, `.${randomUUID()}.tmp`);
  const file = await open(temporaryPath, 'wx', 0o600);
  try {
    try {
      await file.writeFile(definition, 'utf8');
      await file.chmod(0o644);
    } finally {
      await file.close();
    }
    await rename(temporaryPath, servicePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function resolveService(platform: NodeJS.Platform, homeDirectory: string): DaemonService | null {
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') return null;
  if (platform === 'win32') {
    requireSafeWindowsPath(homeDirectory, 'homeDirectory');
    const servicePath = posix.join(
      homeDirectory.replace(/\\/g, '/'),
      'AppData',
      'Roaming',
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Startup',
      WINDOWS_LAUNCHER_NAME
    );
    return { platform, servicePath };
  }
  requireAbsolutePath(homeDirectory, 'homeDirectory');
  const servicePath =
    platform === 'darwin'
      ? posix.join(homeDirectory, 'Library', 'LaunchAgents', `${MACOS_LABEL}.plist`)
      : posix.join(homeDirectory, '.config', 'systemd', 'user', LINUX_UNIT_NAME);
  return { platform, servicePath };
}

function isInstalled(servicePath: string): boolean {
  return lstatSync(servicePath, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function createDaemonAutoStartManager(deps: DaemonAutoStartDeps = {}) {
  const platform = deps.platform ?? process.platform;
  const service = resolveService(platform, deps.homeDirectory ?? homedir());
  let pending = Promise.resolve();

  function enqueue(operation: () => Promise<void>): Promise<void> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  function getStatus(): DaemonAutoStartStatus {
    return {
      supported: service !== null,
      enabled: service !== null && isInstalled(service.servicePath),
      platform,
      servicePath: service?.servicePath ?? null,
    };
  }

  async function enable(options: DaemonAutoStartOptions): Promise<void> {
    if (!service) throw new Error(`Daemon auto-start is unsupported on ${platform}.`);

    const definition =
      service.platform === 'darwin'
        ? buildMacOSDaemonPlist(options)
        : service.platform === 'win32'
          ? buildWindowsDaemonLauncher(options)
          : buildLinuxSystemdUnit(options);
    const { logDir } = options;
    if (service.platform === 'linux') requireAbsolutePath(logDir, 'logDir');
    if (service.platform === 'win32') requireSafeWindowsPath(logDir, 'logDir');

    await enqueue(async () => {
      if (service.platform === 'darwin') await mkdir(logDir, { recursive: true });
      await writeServiceDefinition(service.servicePath, definition);
      await deps.activate?.(service);
    });
  }

  function disable(): Promise<void> {
    return enqueue(async () => {
      if (!service || !isInstalled(service.servicePath)) return;
      await deps.deactivate?.(service);
      await rm(service.servicePath, { force: true });
    });
  }

  return { getStatus, enable, disable };
}
