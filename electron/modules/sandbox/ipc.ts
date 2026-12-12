import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import {
  SHARED_DESKTOP_IMAGE_PATTERN,
  SHARED_DESKTOP_RESOLUTION_PATTERN,
} from '../../shared/shared-desktop';
import {
  companionEndpointKey,
  type CompanionEndpoint,
  type CompanionHost,
  type CompanionHostWithStatus,
} from '../../shared/companion-screen';
import { sshService } from '../ssh/service';
import { windowRegistryService } from '../window-registry';
import { companionScreenManager, listLocalSshConfigHosts } from './companion-screen';
import {
  companionEndpointSchema,
  companionScreenOptionsSchema,
  companionScreenSaveCredentialSchema,
  companionVncBootstrapSchema,
} from './ipc-schemas';
import { sharedDesktopSandbox } from './desktop-sandbox';
import { probeCompanionHost, probeCompanionHosts } from './companion-host-probe';
import { sandboxService } from './service';
import {
  closeComputerWindow,
  computerWindowStatus,
  openComputerWindow,
  setComputerWindowConnection,
  setComputerWindowMode,
} from './computer-window';

const desktopOptions = z
  .strictObject({
    image: z.string().regex(SHARED_DESKTOP_IMAGE_PATTERN).optional(),
    resolution: z.string().regex(SHARED_DESKTOP_RESOLUTION_PATTERN).optional(),
  })
  .optional();

const computerModeOptions = z.strictObject({ takeover: z.boolean() });
const computerOpenOptions = computerModeOptions.extend({
  takeover: z.boolean().default(false),
  language: z.enum(['zh', 'en']).default('en'),
  title: z.string().max(256).optional(),
});

function assertWindowAuthorized(
  event: IpcMainInvokeEvent,
  roles: readonly ('main' | 'computer')[] = ['main']
): void {
  const sender = event?.sender;
  if (
    sender &&
    !sender.isDestroyed() &&
    event.senderFrame &&
    event.senderFrame === sender.mainFrame
  ) {
    const role = windowRegistryService.getByWebContentsId(sender.id)?.type;
    if (roles.some((allowed) => role === allowed)) return;
  }
  if (roles.length === 2) throw new Error('Main window or computer window access required.');
  throw new Error(
    roles[0] === 'main' ? 'Main window access required.' : 'Computer window access required.'
  );
}

function assertComputerCredentialEndpoint(event: IpcMainInvokeEvent, endpoint: CompanionEndpoint) {
  if (windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'computer') return;
  const active = companionScreenManager.status();
  if (active.state !== 'connected') {
    throw new Error('Computer window access requires the active companion endpoint.');
  }
  const requestedKey = companionEndpointKey(endpoint);
  const resolvedKey = companionEndpointKey({
    host: active.host,
    user: active.user,
    port: active.port,
    keyPath: active.keyPath,
    remoteVncPort: active.remoteVncPort,
    wslDistro: active.wslDistro,
  });
  if (companionEndpointKey(active) !== requestedKey && resolvedKey !== requestedKey) {
    throw new Error('Computer window access requires the active companion endpoint.');
  }
}

async function listCompanionHosts(): Promise<CompanionHost[]> {
  const [registry, discovered] = await Promise.all([
    sshService.list().catch(() => ({ connections: [] })),
    sshService.discoverLocalHosts().catch(() => []),
  ]);
  const saved: CompanionHost[] = [];
  for (const { host, username, port, keyPath } of registry.connections) {
    const parsed = companionScreenOptionsSchema.safeParse({
      host,
      user: username || undefined,
      port,
      keyPath: keyPath || undefined,
    });
    if (!parsed.success) continue;
    saved.push({
      alias: host,
      host,
      user: username || '',
      port: parsed.data.port ?? 22,
      keyPath: keyPath || '',
    });
  }
  const hosts: CompanionHost[] = (await listLocalSshConfigHosts(undefined, saved)).map((host) => ({
    ...host,
    source: 'ssh-config',
  }));
  const seenHosts = new Set(
    hosts.flatMap((entry) => [entry.alias.toLowerCase(), entry.host.toLowerCase()])
  );
  for (const item of discovered) {
    if (item.source !== 'tailscale') continue;
    const alias = item.name || item.host;
    if (seenHosts.has(item.host.toLowerCase()) || seenHosts.has(alias.toLowerCase())) continue;
    const omarchy = /omarchy/i.test(alias);
    const user = omarchy ? 'root' : item.username || '';
    const parsed = companionScreenOptionsSchema.safeParse({
      host: item.host,
      user: user || undefined,
      port: 22,
    });
    if (!parsed.success) continue;
    hosts.push({
      source: 'tailscale',
      alias,
      host: item.host,
      user,
      port: 22,
      keyPath: '',
      ...(omarchy ? { remoteVncPort: 5901 } : {}),
    });
    seenHosts.add(item.host.toLowerCase());
    seenHosts.add(alias.toLowerCase());
  }
  return hosts;
}

export function registerSandboxIpc(): void {
  let pendingProbe: Promise<CompanionHostWithStatus[]> | undefined;
  ipcMain.handle('sandbox:companion-hosts', (event) => {
    assertWindowAuthorized(event);
    return listCompanionHosts();
  });
  ipcMain.handle('sandbox:companion-probe-host', (event, input: unknown) => {
    assertWindowAuthorized(event);
    const endpoint = companionEndpointSchema.safeParse(input);
    if (!endpoint.success) throw new Error('Invalid companion endpoint.');
    return probeCompanionHost(endpoint.data);
  });
  ipcMain.handle('sandbox:companion-probe-hosts', (event) => {
    assertWindowAuthorized(event);
    // Overlapping refreshes share a scan and its five-socket concurrency limit.
    pendingProbe ??= listCompanionHosts()
      .then(probeCompanionHosts)
      .finally(() => {
        pendingProbe = undefined;
      });
    return pendingProbe;
  });
  ipcMain.handle('sandbox:computer-window-open', (event, options: unknown) => {
    assertWindowAuthorized(event);
    const parsed = computerOpenOptions.safeParse(options);
    if (!parsed.success) throw new Error('Invalid computer window options.');
    return openComputerWindow(parsed.data);
  });
  ipcMain.handle('sandbox:computer-window-close', (event) => {
    assertWindowAuthorized(event, ['main', 'computer']);
    return closeComputerWindow();
  });
  ipcMain.handle('sandbox:computer-window-status', (event) => {
    assertWindowAuthorized(event, ['main', 'computer']);
    return computerWindowStatus();
  });
  ipcMain.handle('sandbox:computer-window-set-mode', (event, options: unknown) => {
    assertWindowAuthorized(event, ['computer']);
    const parsed = computerModeOptions.safeParse(options);
    if (!parsed.success) throw new Error('Invalid computer window mode.');
    return setComputerWindowMode(parsed.data.takeover);
  });
  ipcMain.handle('sandbox:computer-window-set-connection', (event, connected: unknown) => {
    assertWindowAuthorized(event, ['computer']);
    if (typeof connected !== 'boolean') throw new Error('Invalid computer window connection.');
    setComputerWindowConnection(connected);
  });
  ipcMain.handle('sandbox:companion-screen-status', (event) => {
    assertWindowAuthorized(event, ['main', 'computer']);
    return companionScreenManager.status();
  });
  ipcMain.handle('sandbox:companion-screen-connect', (event, options: unknown) => {
    assertWindowAuthorized(event, ['main', 'computer']);
    const parsed = companionScreenOptionsSchema.safeParse(options);
    if (!parsed.success) throw new Error('Invalid companion connection options.');
    return companionScreenManager.connect(parsed.data);
  });
  ipcMain.handle('sandbox:companion-screen-bootstrap', (event, input: unknown) => {
    assertWindowAuthorized(event);
    const endpoint = companionVncBootstrapSchema.safeParse(input);
    if (!endpoint.success) throw new Error('Invalid companion endpoint.');
    return companionScreenManager.bootstrapRemoteVnc(endpoint.data);
  });
  ipcMain.handle('sandbox:companion-screen-disconnect', (event, expected?: unknown) => {
    assertWindowAuthorized(event);
    if (expected === undefined) return companionScreenManager.disconnect();
    const endpoint = companionEndpointSchema.safeParse(expected);
    if (!endpoint.success) throw new Error('Invalid companion endpoint.');
    return companionScreenManager.disconnect(endpoint.data);
  });
  ipcMain.handle('sandbox:companion-screen-save-credential', (event, input: unknown) => {
    assertWindowAuthorized(event, ['main', 'computer']);
    const parsed = companionScreenSaveCredentialSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid companion credential options.');
    const { password, remember, ...endpoint } = parsed.data;
    assertComputerCredentialEndpoint(event, endpoint);
    return companionScreenManager.saveCredential(endpoint, password, remember);
  });
  ipcMain.handle('sandbox:companion-screen-clear-credential', (event, input: unknown) => {
    assertWindowAuthorized(event, ['main', 'computer']);
    const endpoint = companionEndpointSchema.safeParse(input);
    if (!endpoint.success) throw new Error('Invalid companion endpoint.');
    assertComputerCredentialEndpoint(event, endpoint.data);
    return companionScreenManager.clearCredential(endpoint.data);
  });
  ipcMain.handle('sandbox:desktop-status', (event) => {
    // A running snapshot contains the credential used for human takeover.
    assertWindowAuthorized(event);
    return sharedDesktopSandbox.status();
  });
  ipcMain.handle('sandbox:desktop-start', (event, options: unknown) => {
    assertWindowAuthorized(event);
    const parsed = desktopOptions.safeParse(options);
    if (!parsed.success) throw new Error('Invalid shared desktop options.');
    return sharedDesktopSandbox.start(parsed.data);
  });
  ipcMain.handle('sandbox:desktop-stop', (event) => {
    assertWindowAuthorized(event);
    return sharedDesktopSandbox.stop();
  });
  ipcMain.handle('sandbox:validate-command', async (_event, command: string) => {
    return sandboxService.validateCommand(command);
  });

  ipcMain.handle(
    'sandbox:validate-file-path',
    async (_event, filePath: string, workingDir: string) => {
      return sandboxService.validateFilePath(filePath, workingDir);
    }
  );

  ipcMain.handle('sandbox:get-config', async () => {
    return sandboxService.getConfig();
  });

  ipcMain.handle(
    'sandbox:set-config',
    async (event, config: Parameters<typeof sandboxService.configure>[0]) => {
      assertWindowAuthorized(event);
      return sandboxService.configure(config);
    }
  );

  ipcMain.handle('sandbox:docker-available', async () => {
    const { dockerSandbox } = await import('./docker');
    return dockerSandbox.isDockerAvailable();
  });

  ipcMain.handle('sandbox:docker-run', async () => ({
    ok: false,
    error:
      'Direct renderer execution is disabled. Run container commands through an approved tool.',
  }));
}
