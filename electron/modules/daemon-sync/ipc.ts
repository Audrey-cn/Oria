import Database from 'better-sqlite3';
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { ch } from '../../shared/ipc-channels';
import { readOriaEnv } from '../../shared/oria-env';
import { windowRegistryService } from '../window-registry';
import { createDaemonAutoStartManager, type DaemonAutoStartOptions } from './daemon-autostart';
import type { GatewayStartupDecision } from './daemon-probe';
import { DaemonEventLog } from './event-log';
import { readDaemonSyncMode } from './runtime-mode';
export { publishDaemonSyncMode } from './runtime-mode';

const catchUpArgs = z.tuple([
  z.strictObject({
    sinceSeq: z.int().nonnegative(),
    limit: z.int().nonnegative().optional(),
  }),
]);
const markReadArgs = z.tuple([
  z.strictObject({ sessionId: z.string().refine((id) => id.trim().length > 0) }),
]);
const statusArgs = z.tuple([]);
const setAutoStartArgs = z.tuple([z.strictObject({ enabled: z.boolean() })]);
const execFileAsync = promisify(execFile);

export type DaemonCatchUpRequest = z.infer<typeof catchUpArgs>[0];
export type DaemonMarkReadRequest = z.infer<typeof markReadArgs>[0];

export interface DaemonSyncStatus {
  latestSeq: number;
  mode: GatewayStartupDecision['mode'];
  unreadTotal: number;
  autoStartEnabled: boolean;
  autoStartSupported: boolean;
  launcherAvailable: boolean;
}

function requireMainWindow(event: IpcMainInvokeEvent): void {
  if (
    event.sender.isDestroyed() ||
    windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main' ||
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame
  )
    throw new Error('Main window access required.');
}

function defaultAutoStartOptions(): DaemonAutoStartOptions {
  const instanceDir = app.getPath('userData');
  const executablePath =
    readOriaEnv('DAEMON_EXECUTABLE') ?? join(process.resourcesPath, 'oria-daemon');
  return { executablePath, instanceDir, logDir: join(instanceDir, 'logs') };
}

function requireDaemonLauncher(executablePath: string): void {
  if (!isAbsolute(executablePath)) throw new Error('The daemon launcher path must be absolute.');
  try {
    if (!existsSync(executablePath) || !statSync(executablePath).isFile()) {
      throw new Error('Invalid executable path.');
    }
    accessSync(executablePath, constants.X_OK);
  } catch {
    throw new Error('The Oria daemon launcher is missing or not executable.');
  }
}

function createLoginAutoStartManager() {
  return createDaemonAutoStartManager({
    async activate({ platform, servicePath }) {
      if (platform !== 'linux') return;
      // Register the unit for the next login without starting it in this desktop session.
      try {
        await execFileAsync('systemctl', ['--user', '--no-reload', 'enable', servicePath], {
          timeout: 5_000,
        });
      } catch (error) {
        await rm(servicePath, { force: true });
        throw error;
      }
    },
    async deactivate({ platform, servicePath }) {
      if (platform === 'linux') {
        await execFileAsync(
          'systemctl',
          ['--user', '--no-reload', 'disable', basename(servicePath)],
          {
            timeout: 5_000,
          }
        );
      }
    },
  });
}

export function registerDaemonSyncIpc({
  getMode = () => readDaemonSyncMode(app.getPath('userData')),
  autoStart = createLoginAutoStartManager(),
  getAutoStartOptions = defaultAutoStartOptions,
}: {
  getMode?: () => DaemonSyncStatus['mode'];
  autoStart?: ReturnType<typeof createDaemonAutoStartManager>;
  getAutoStartOptions?: () => DaemonAutoStartOptions;
} = {}): void {
  let log: DaemonEventLog | undefined;

  function eventLog(): DaemonEventLog {
    if (log) return log;
    const userData = app.getPath('userData');
    mkdirSync(userData, { recursive: true });
    const db = new Database(join(userData, 'daemon-sync.sqlite'));
    try {
      log = new DaemonEventLog(db);
    } catch (error) {
      db.close();
      throw error;
    }
    app.once('will-quit', () => db.close());
    return log;
  }

  ipcMain.handle(ch('daemon-sync:catch-up'), (event, ...args: unknown[]) => {
    requireMainWindow(event);
    const [request] = catchUpArgs.parse(args);
    return eventLog().catchUp(request);
  });
  ipcMain.handle(ch('daemon-sync:mark-read'), (event, ...args: unknown[]) => {
    requireMainWindow(event);
    const [{ sessionId }] = markReadArgs.parse(args);
    eventLog().markSessionRead(sessionId);
    return { ok: true as const };
  });
  ipcMain.handle(ch('daemon-sync:set-autostart'), async (event, ...args: unknown[]) => {
    requireMainWindow(event);
    const request = setAutoStartArgs.safeParse(args);
    if (!request.success) {
      throw new Error(
        'Expected exactly one daemon auto-start request with a boolean enabled field.'
      );
    }
    if (!autoStart.getStatus().supported) throw new Error('Daemon auto-start is unsupported.');
    if (request.data[0].enabled) {
      const options = getAutoStartOptions();
      requireDaemonLauncher(options.executablePath);
      await autoStart.enable(options);
    } else {
      await autoStart.disable();
    }
    return { ok: true as const };
  });
  ipcMain.handle(ch('daemon-sync:status'), (event, ...args: unknown[]): DaemonSyncStatus => {
    requireMainWindow(event);
    statusArgs.parse(args);
    const { latestSeq, unreadBySession } = eventLog().catchUp({ sinceSeq: 0, limit: 0 });
    const unreadTotal = Object.values(unreadBySession).reduce((total, unread) => total + unread, 0);
    const { enabled: autoStartEnabled, supported: autoStartSupported } = autoStart.getStatus();
    let launcherAvailable = false;
    try {
      requireDaemonLauncher(getAutoStartOptions().executablePath);
      launcherAvailable = true;
    } catch {
      // The desktop can report sync status even when the standalone launcher is unavailable.
    }
    return {
      latestSeq,
      mode: getMode(),
      unreadTotal,
      autoStartEnabled,
      autoStartSupported,
      launcherAvailable,
    };
  });
}
