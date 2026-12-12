import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listLocalSshConfigHosts } from '@electron/modules/sandbox/companion-ssh-config';
import { createSandboxApi } from '@electron/preload-api/sandbox';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const desktop = vi.hoisted(() => ({ status: vi.fn(), start: vi.fn(), stop: vi.fn() }));
vi.mock('@electron/modules/sandbox/desktop-sandbox', () => ({ sharedDesktopSandbox: desktop }));

const computer = vi.hoisted(() => ({
  openComputerWindow: vi.fn(),
  closeComputerWindow: vi.fn(),
  computerWindowStatus: vi.fn(),
  setComputerWindowMode: vi.fn(),
  setComputerWindowConnection: vi.fn(),
}));
vi.mock('@electron/modules/sandbox/computer-window', () => computer);

const companion = vi.hoisted(() => ({
  status: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  bootstrapRemoteVnc: vi.fn(),
  saveCredential: vi.fn(),
  clearCredential: vi.fn(),
}));
const hosts = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const probe = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock('@electron/modules/sandbox/companion-host-probe', () => ({ probeCompanionHosts: probe }));
const savedHosts = vi.hoisted(() => vi.fn().mockResolvedValue({ connections: [] }));
const discoveredHosts = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock('@electron/modules/ssh/service', () => ({
  sshService: { list: savedHosts, discoverLocalHosts: discoveredHosts },
}));
vi.mock('@electron/modules/sandbox/companion-screen', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@electron/modules/sandbox/companion-screen')>()),
  companionScreenManager: companion,
  listLocalSshConfigHosts: hosts,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

describe('sandbox IPC boundary', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
  });

  it('restricts desktop credentials and controls to the main window and validates start options', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const registration = windowRegistryService.register('desktop-test', 198, 'main');
    const frame = {};
    const event = {
      sender: { id: 198, isDestroyed: () => false, mainFrame: frame },
      senderFrame: frame,
    };
    registerSandboxIpc();
    try {
      for (const channel of ['status', 'start', 'stop'] as const) {
        const invoke = handlers.get(`sandbox:desktop-${channel}`)!;
        expect(() => invoke({ ...event, senderFrame: {} })).toThrow('Main window');
        expect(() => invoke({ ...event, sender: { ...event.sender, id: 199 } })).toThrow(
          'Main window'
        );
        expect(desktop[channel]).not.toHaveBeenCalled();
      }
      const start = handlers.get('sandbox:desktop-start')!;
      for (const options of [null, { resolution: '0x0' }, { image: '-it' }, { env: {} }]) {
        expect(() => start(event, options)).toThrow('Invalid shared desktop options');
      }
      expect(desktop.start).not.toHaveBeenCalled();
      start(event, { resolution: '1280x800' });
      expect(desktop.start).toHaveBeenCalledWith({ resolution: '1280x800' });
    } finally {
      registration.dispose();
    }
  });

  it('authorizes companion metadata and all screen controls before validating arguments or invoking services', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const main = windowRegistryService.register('companion-main', 201, 'main');
    const thread = windowRegistryService.register('companion-thread', 202, 'thread');
    const frame = {};
    const sender = { id: 201, isDestroyed: () => false, mainFrame: frame };
    const event = { sender, senderFrame: frame };
    registerSandboxIpc();
    try {
      for (const [channel, service] of [
        ['companion-hosts', hosts],
        ['companion-probe-hosts', probe],
        ['companion-screen-status', companion.status],
        ['companion-screen-connect', companion.connect],
        ['companion-screen-bootstrap', companion.bootstrapRemoteVnc],
        ['companion-screen-disconnect', companion.disconnect],
      ] as const) {
        const invoke = handlers.get('sandbox:' + channel)!;
        for (const bad of [
          {},
          { ...event, senderFrame: {} },
          { ...event, sender: { ...sender, id: 202 } },
          { ...event, sender: { ...sender, isDestroyed: () => true } },
        ]) {
          expect(() => invoke(bad, null)).toThrow('Main window');
        }
        expect(service).not.toHaveBeenCalled();
        if (channel === 'companion-screen-connect') {
          for (const invalid of [
            undefined,
            null,
            { host: '' },
            { host: '-V' },
            { host: 'desk', user: '-l' },
            { host: 'desk', port: 0 },
            { host: 'desk', remoteVncPort: 65536 },
            { host: 'desk', vncPassword: 'x'.repeat(129) },
            { host: 'desk', env: {} },
            { host: 'desk', keyPath: '-----BEGIN OPENSSH PRIVATE KEY-----' },
          ]) {
            expect(() => invoke(event, invalid)).toThrow('Invalid companion connection options');
          }
          expect(service).not.toHaveBeenCalled();
          invoke(event, { host: 'desk', remoteVncPort: 5905 });
          expect(service).toHaveBeenCalledWith(
            expect.objectContaining({ host: 'desk', remoteVncPort: 5905 })
          );
        } else if (channel === 'companion-screen-bootstrap') {
          for (const invalid of [
            { host: 'desk', vncPassword: 'unexpected' },
            { host: 'desk', remoteVncPort: 5902 },
            { host: 'desk', wslDistro: 'Ubuntu&echo' },
            { host: 'desk;echo hello' },
          ])
            expect(() => invoke(event, invalid)).toThrow('Invalid companion endpoint');
          expect(service).not.toHaveBeenCalled();
          for (const remoteVncPort of [5900, 5901]) {
            await invoke(event, { host: 'desk', remoteVncPort });
            expect(service).toHaveBeenCalledWith({ host: 'desk', remoteVncPort });
          }
        } else {
          await invoke(event);
          if (channel === 'companion-hosts') expect(service).toHaveBeenCalledWith(undefined, []);
          else if (channel === 'companion-probe-hosts') expect(service).toHaveBeenCalledWith([]);
          else expect(service).toHaveBeenCalledWith();
          if (channel === 'companion-screen-disconnect') {
            expect(() => invoke(event, { host: 'work', vncPassword: 'bad' })).toThrow(
              'Invalid companion endpoint'
            );
            await invoke(event, { host: 'work', remoteVncPort: 5905 });
            expect(service).toHaveBeenLastCalledWith({ host: 'work', remoteVncPort: 5905 });
          }
        }
      }
    } finally {
      main.dispose();
      thread.dispose();
    }
  });

  it('limits the native computer window controls and rejects connection details in window options', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const roles = ['main', 'computer', 'thread', 'quick'] as const;
    const registrations = roles.map((role, index) =>
      windowRegistryService.register(role, 230 + index, role)
    );
    const frame = {};
    const eventFor = (id: number) => ({
      sender: { id, mainFrame: frame, isDestroyed: () => false },
      senderFrame: frame,
    });
    const main = eventFor(230);
    const viewer = eventFor(231);
    registerSandboxIpc();
    const options = { language: 'zh', takeover: false, title: '工作电脑' };
    try {
      for (const [name, service, allowed] of [
        ['computer-window-open', computer.openComputerWindow, ['main']],
        ['computer-window-close', computer.closeComputerWindow, ['main', 'computer']],
        ['computer-window-status', computer.computerWindowStatus, ['main', 'computer']],
        ['computer-window-set-mode', computer.setComputerWindowMode, ['computer']],
        ['computer-window-set-connection', computer.setComputerWindowConnection, ['computer']],
        ['companion-screen-status', companion.status, ['main', 'computer']],
        ['companion-screen-connect', companion.connect, ['main', 'computer']],
      ] as const) {
        const invoke = handlers.get('sandbox:' + name)!;
        for (const [index, role] of roles.entries()) {
          const event = eventFor(230 + index);
          const arg =
            name === 'computer-window-set-mode'
              ? { takeover: true }
              : name === 'computer-window-set-connection'
                ? true
                : name === 'companion-screen-connect'
                  ? { host: 'desk' }
                  : options;
          expect(() => invoke({ ...event, senderFrame: {} }, arg)).toThrow(
            'window access required'
          );
          expect(() =>
            invoke({ ...event, sender: { ...event.sender, isDestroyed: () => true } }, arg)
          ).toThrow('window access required');
          if (allowed.some((value) => value === role)) {
            invoke(event, arg);
          } else {
            expect(() => invoke(event, arg)).toThrow('window access required');
          }
        }
        expect(() => invoke(eventFor(280), options)).toThrow('window access required');
        expect(service).toHaveBeenCalledTimes(allowed.length);
      }
      expect(computer.openComputerWindow).toHaveBeenCalledExactlyOnceWith(options);
      expect(computer.setComputerWindowMode).toHaveBeenCalledExactlyOnceWith(true);
      expect(computer.setComputerWindowConnection).toHaveBeenCalledExactlyOnceWith(true);
      expect(() => handlers.get('sandbox:computer-window-set-connection')!(viewer, 'true')).toThrow(
        'Invalid computer window connection'
      );
      const open = handlers.get('sandbox:computer-window-open')!;
      for (const extra of [
        { vncPassword: 'private' },
        { wsUrl: 'ws://localhost:9000' },
        { host: 'desk' },
        { url: 'https://example.com' },
        { language: 'fr' },
        { takeover: 'true' },
        { title: 'x'.repeat(257) },
      ]) {
        expect(() => open(main, { ...options, ...extra })).toThrow(
          /^Invalid computer window options\.$/
        );
      }
      expect(computer.openComputerWindow).toHaveBeenCalledOnce();
      open(main, {});
      expect(computer.openComputerWindow).toHaveBeenLastCalledWith({
        language: 'en',
        takeover: false,
      });
      expect(() =>
        handlers.get('sandbox:computer-window-set-mode')!(viewer, {
          takeover: true,
          wsUrl: 'ignored',
        })
      ).toThrow('Invalid computer window mode');
      expect(() => handlers.get('sandbox:companion-screen-connect')!(viewer, null)).toThrow(
        'Invalid companion connection options.'
      );
      for (const name of [
        'desktop-start',
        'desktop-status',
        'desktop-stop',
        'companion-hosts',
        'companion-probe-hosts',
        'companion-screen-bootstrap',
        'companion-screen-disconnect',
      ]) {
        expect(() => handlers.get('sandbox:' + name)!(viewer, null)).toThrow(
          'Main window access required'
        );
      }
    } finally {
      registrations.forEach((registration) => registration.dispose());
    }
  });

  it('allows viewer credential changes only for the connected companion endpoint', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const registration = windowRegistryService.register('computer', 241, 'computer');
    const frame = {};
    const event = {
      senderFrame: frame,
      sender: { id: 241, mainFrame: frame, isDestroyed: () => false },
    };
    registerSandboxIpc();
    try {
      for (const [name, service, input] of [
        ['save', companion.saveCredential, { host: 'desk', password: 'fixture', remember: true }],
        ['clear', companion.clearCredential, { host: 'desk' }],
      ] as const) {
        const invoke = handlers.get('sandbox:companion-screen-' + name + '-credential')!;
        companion.status.mockReturnValue({ state: 'disconnected' });
        expect(() => invoke(event, input)).toThrow('active companion endpoint');
        companion.status.mockReturnValue({ state: 'connected', host: 'desk' });
        expect(() => invoke(event, { ...input, host: 'other' })).toThrow(
          'active companion endpoint'
        );
        expect(() => invoke({ ...event, senderFrame: {} }, input)).toThrow(
          'window access required'
        );
        expect(service).not.toHaveBeenCalled();
        invoke(event, input);
        expect(service).toHaveBeenCalledOnce();
      }
    } finally {
      registration.dispose();
      companion.status.mockReset();
    }
  });

  it('merges OpenSSH aliases with safe saved destinations when the SSH feature is off', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const main = windowRegistryService.register('companion-picker', 203, 'main');
    const senderFrame = {};
    const event = {
      senderFrame,
      sender: { id: 203, mainFrame: senderFrame, isDestroyed: () => false },
    };
    const alias = { alias: 'lab-win', host: 'desktop.example', user: 'me', port: 22, keyPath: '' };
    const home = await mkdtemp(join(tmpdir(), 'oria-picker-'));
    await mkdir(join(home, '.ssh'));
    await writeFile(
      join(home, '.ssh', 'config'),
      [
        'Host lab-win',
        '  HostName desktop.example',
        '  User me',
        'Host launcher',
        '  RemoteCommand start session',
        'Host launch-*',
        '  RemoteCommand start session',
      ].join('\n')
    );
    hosts.mockImplementationOnce((_home, saved) => listLocalSshConfigHosts(home, saved));
    savedHosts.mockResolvedValueOnce({
      connections: [
        { host: 'lab-win', username: 'me', port: 22 },
        {
          host: 'studio',
          username: 'artist',
          port: 2222,
          keyPath: '~/.ssh/studio',
          password: 'redacted',
          status: 'connected',
        },
        { host: '-invalid', port: 22 },
        { host: 'launcher', port: 2222 },
        { host: 'launch-registry-only', port: 22 },
      ],
    });
    registerSandboxIpc();
    try {
      expect(await handlers.get('sandbox:companion-hosts')!(event)).toEqual([
        { ...alias, source: 'ssh-config' },
        {
          source: 'ssh-config',
          alias: 'studio',
          host: 'studio',
          user: 'artist',
          port: 2222,
          keyPath: '~/.ssh/studio',
        },
      ]);
    } finally {
      main.dispose();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('uses Omarchy defaults for discovered Tailscale peers without overriding saved hosts', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const main = windowRegistryService.register('omarchy-picker', 205, 'main');
    const frame = {};
    const event = {
      senderFrame: frame,
      sender: { id: 205, mainFrame: frame, isDestroyed: () => false },
    };
    const saved = {
      alias: 'saved-omarchy',
      host: '100.1.1.2',
      user: 'custom',
      port: 2222,
      keyPath: '',
    };
    hosts.mockResolvedValueOnce([saved]);
    discoveredHosts.mockResolvedValueOnce([
      { source: 'tailscale', name: 'K90-Omarchy', host: '100.1.1.1', username: 'local' },
      { source: 'tailscale', name: 'saved-omarchy', host: '100.1.1.2', username: 'local' },
      { source: 'tailscale', name: 'other', host: '100.1.1.3', username: 'local' },
    ]);
    registerSandboxIpc();
    try {
      expect(await handlers.get('sandbox:companion-hosts')!(event)).toEqual([
        { ...saved, source: 'ssh-config' },
        {
          source: 'tailscale',
          alias: 'K90-Omarchy',
          host: '100.1.1.1',
          user: 'root',
          port: 22,
          keyPath: '',
          remoteVncPort: 5901,
        },
        {
          source: 'tailscale',
          alias: 'other',
          host: '100.1.1.3',
          user: 'local',
          port: 22,
          keyPath: '',
        },
      ]);
    } finally {
      main.dispose();
    }
  });

  it('coalesces overlapping probes and lets a later refresh discover the hosts again', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const main = windowRegistryService.register('companion-probe', 204, 'main');
    const senderFrame = {};
    const event = {
      senderFrame,
      sender: { id: 204, mainFrame: senderFrame, isDestroyed: () => false },
    };
    const configured = { alias: 'desk', host: 'desk.example', user: '', port: 22, keyPath: '' };
    const result = [{ ...configured, reachable: 'online' }];
    hosts.mockResolvedValueOnce([configured]);
    const pending = Promise.withResolvers<typeof result>();
    probe.mockReturnValueOnce(pending.promise);
    registerSandboxIpc();
    const invoke = vi.fn((channel: string) => handlers.get(channel)!(event));
    const api = createSandboxApi({ invoke } as never);
    try {
      const first = api.companionProbeHosts();
      const second = api.companionProbeHosts();
      pending.resolve(result);
      expect(await first).toEqual(result);
      expect(await second).toEqual(result);
      expect(invoke.mock.calls).toEqual([
        ['sandbox:companion-probe-hosts'],
        ['sandbox:companion-probe-hosts'],
      ]);
      expect(hosts).toHaveBeenCalledOnce();
      expect(probe).toHaveBeenCalledExactlyOnceWith([{ ...configured, source: 'ssh-config' }]);
      expect(await api.companionProbeHosts()).toEqual([]);
      expect(hosts).toHaveBeenCalledTimes(2);
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      main.dispose();
    }
  });

  it('never executes a renderer-supplied Docker command directly', async () => {
    const { registerSandboxIpc } = await import('@electron/modules/sandbox/ipc');
    registerSandboxIpc();
    const dockerRun = handlers.get('sandbox:docker-run');

    expect(dockerRun).toBeDefined();
    await expect(
      dockerRun?.({}, { image: 'alpine', command: ['sh', '-c', 'echo bypass'] })
    ).resolves.toEqual({
      ok: false,
      error:
        'Direct renderer execution is disabled. Run container commands through an approved tool.',
    });
  });
});
