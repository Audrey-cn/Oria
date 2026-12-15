import { app, BrowserWindow, ipcMain } from 'electron';
import { z } from 'zod';
import { configureOriaKnownHosts, HostKeyTrustError, trustHostKey } from './host-keys';
import { sshService } from './service';
import type { SshConnection } from './types';
import { isEnabled } from '../../shared/featureFlags';
import type { SshTerminalLaunch } from '../../shared/ssh-terminal';
import { terminalService } from '../terminal/service';
import { isMainWindowSender, type MainWindowIpcEvent } from '../window-registry';

const MAX_REMOTE_SNIPPET_BYTES = 256 * 1024;
const terminalHost = z.string().min(1).max(255);
const terminalTargetSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('saved'), id: z.string().min(1).max(128) }).strict(),
  z.object({ source: z.literal('ssh-config'), host: terminalHost }).strict(),
  z
    .object({
      source: z.literal('tailscale'),
      host: terminalHost,
      username: z.string().min(1).max(128),
    })
    .strict(),
]);

function assertMainWindowAuthorized(event: MainWindowIpcEvent): void {
  if (!isMainWindowSender(event)) {
    throw new Error('Main window access required.');
  }
}

function requireSshFlag(): void {
  if (!isEnabled('enableSSH')) {
    throw new Error('SSH is disabled by feature flag enableSSH.');
  }
}

export type SshStatusChangedEvent = Pick<SshConnection, 'id' | 'status' | 'errorMessage'>;

function notifyWindows({ id, status, errorMessage }: SshStatusChangedEvent): void {
  const payload: SshStatusChangedEvent = {
    id,
    status,
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && isMainWindowSender({ sender: win.webContents })) {
      win.webContents.send('ssh:status-changed', payload);
    }
  }
}

export function registerSshIpc(): void {
  configureOriaKnownHosts(app.getPath('userData'));
  sshService.onStatusChange(() => {
    void sshService.list().then(
      ({ connections }) => connections.forEach(notifyWindows),
      (error) => console.warn('[SSH IPC] Could not read connection statuses.', error)
    );
  });
  app.once('will-quit', () => sshService.closeAll());
  // Every SSH channel requires BOTH the main window (authorization) and the
  // enableSSH flag (capability). They are independent controls: the flag gate
  // alone let any full-preload window reach the user's configured SSH hosts.
  ipcMain.handle('ssh:list', async (event) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      return sshService.list();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('ssh:discover-local-hosts', async (event) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    return sshService.discoverLocalHosts();
  });

  ipcMain.handle(
    'ssh:open-terminal',
    async (event, request: unknown): Promise<SshTerminalLaunch> => {
      assertMainWindowAuthorized(event);
      requireSshFlag();
      const target = terminalTargetSchema.parse(request);
      const { sessionId, status } = await terminalService.createSshSession(
        sshService.buildTerminalArgs(target),
        event.sender
      );
      return { sessionId, exited: status === 'exited' };
    }
  );

  ipcMain.handle('ssh:add', async (event, request) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      const result = await sshService.add(request);
      notifyWindows(result);
      return result;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('ssh:update', async (event, request) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      const result = await sshService.update(request);
      notifyWindows(result);
      return result;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('ssh:remove', async (event, id: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      await sshService.remove(id);
      notifyWindows({ id, status: 'disconnected' });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('ssh:connect', async (event, id: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      return await sshService.connect(id);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('ssh:list-workspace', async (event, id: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    return sshService.listWorkspace(id);
  });

  ipcMain.handle('ssh:list-remote-dir', async (event, id: string, remoteDir = '.') => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    if (typeof id !== 'string' || typeof remoteDir !== 'string') {
      throw new TypeError('Invalid SSH directory request.');
    }
    return sshService.listRemoteDirectory(id, remoteDir);
  });

  ipcMain.handle(
    'ssh:read-remote-snippet',
    async (event, id: string, remotePath: string, maxBytes?: number) => {
      assertMainWindowAuthorized(event);
      requireSshFlag();
      if (typeof id !== 'string' || typeof remotePath !== 'string') {
        throw new TypeError('Invalid SSH file request.');
      }
      if (
        maxBytes !== undefined &&
        (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_REMOTE_SNIPPET_BYTES)
      ) {
        throw new RangeError('Invalid remote file preview size.');
      }
      return sshService.readRemoteFileSnippet(id, remotePath, maxBytes);
    }
  );

  ipcMain.handle('ssh:get-remote-git-diff', async (event, id: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    if (typeof id !== 'string') throw new TypeError('Invalid SSH connection id.');
    return sshService.getRemoteGitDiffSummary(id);
  });

  ipcMain.handle('ssh:get-health-status', async (event, id: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    if (typeof id !== 'string') throw new TypeError('Invalid SSH connection id.');
    return sshService.getHealthStatus(id);
  });

  ipcMain.handle('ssh:read-workspace-text', async (event, id: string, name: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    if (typeof id !== 'string' || typeof name !== 'string')
      throw new Error('Invalid SSH file request.');
    return sshService.readWorkspaceText(id, name);
  });

  ipcMain.handle(
    'ssh:create-workspace-text',
    async (event, id: string, name: string, text: string) => {
      assertMainWindowAuthorized(event);
      requireSshFlag();
      if (typeof id !== 'string' || typeof name !== 'string' || typeof text !== 'string') {
        throw new Error('Invalid SSH file request.');
      }
      return sshService.createWorkspaceText(id, name, text);
    }
  );

  ipcMain.handle(
    'ssh:update-workspace-text',
    async (event, id: string, name: string, original: string, text: string) => {
      assertMainWindowAuthorized(event);
      requireSshFlag();
      if ([id, name, original, text].some((value) => typeof value !== 'string')) {
        throw new Error('Invalid SSH file request.');
      }
      return sshService.updateWorkspaceText(id, name, original, text);
    }
  );

  ipcMain.handle('ssh:run-workspace-command', async (event, id: string, command: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    if (typeof id !== 'string' || typeof command !== 'string')
      throw new Error('Invalid SSH command request.');
    return sshService.runWorkspaceCommand(id, command);
  });

  ipcMain.handle('ssh:test', async (event, request) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      return await sshService.test(request);
    } catch (error) {
      return {
        ok: false,
        errorClass: 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });

  const trustRequestSchema = z
    .object({
      host: z.string().min(1).max(255),
      port: z.number().int().min(1).max(65535),
      hostKeyAlias: z.string().min(1).max(255).optional(),
      fingerprints: z.array(z.string().max(64)).min(1).max(8),
    })
    .strict();
  ipcMain.handle('ssh:trust-host-key', async (event, request: unknown) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    const parsed = trustRequestSchema.safeParse(request);
    if (!parsed.success) return { ok: false, reason: 'invalid' };
    try {
      await trustHostKey(parsed.data, { file: configureOriaKnownHosts(app.getPath('userData')) });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error instanceof HostKeyTrustError ? error.reason : 'failed' };
    }
  });

  ipcMain.handle('ssh:disconnect', async (event, id: string) => {
    assertMainWindowAuthorized(event);
    requireSshFlag();
    try {
      const result = await sshService.disconnect(id);
      notifyWindows(result);
      return result;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
