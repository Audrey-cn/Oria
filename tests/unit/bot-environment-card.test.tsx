import { parse } from 'postcss';
import { readFileSync } from 'node:fs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CompanionEndpoint,
  CompanionScreenOptions,
  CompanionHostWithStatus,
  CompanionScreenStatus,
} from '../../electron/shared/companion-screen';
import { BotEnvironmentCard } from '../../src/modules/bot-shell/components/BotEnvironmentCard';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import {
  getCachedCompanionConfig,
  invalidateCompanionConfigCache,
  readCompanionConfig,
  useBotEnvironment,
} from '../../src/modules/bot-shell/hooks/useBotEnvironment';
import { useCompanionScreen } from '../../src/modules/bot-shell/hooks/useCompanionScreen';
import { getCompanionPipState } from '../../src/shared/events/companionPipState';
import { companionEndpointKey } from '../../electron/shared/companion-screen';

const rfb = vi.hoisted(() => ({
  create: vi.fn(),
  disconnect: vi.fn(),
  sendCtrlAltDel: vi.fn(),
  sendCredentials: vi.fn(),
}));
vi.mock('@novnc/novnc', () => ({
  default: class extends EventTarget {
    viewOnly = true;
    scaleViewport = false;
    resizeSession = false;
    disconnect = rfb.disconnect;
    sendCtrlAltDel = rfb.sendCtrlAltDel;
    sendCredentials = rfb.sendCredentials;
    focus() {}
    constructor(target: HTMLElement, url: string, options: unknown) {
      super();
      target.appendChild(document.createElement('canvas'));
      rfb.create(this, target, url, options);
    }
  },
}));

type OriaCoreRuntime = NonNullable<NonNullable<Window['electronAPI']>['oriaCoreRuntime']>;
type Ssh = NonNullable<NonNullable<Window['electronAPI']>['ssh']>;
type Sandbox = NonNullable<NonNullable<Window['electronAPI']>['sandbox']>;
type ProbeHost = NonNullable<Sandbox['companionProbeHost']>;
type BackendState = Awaited<ReturnType<OriaCoreRuntime['getTerminalBackends']>>;
type BackendStatus = BackendState['backends'][number]['status'];
type WorkspaceConfig = Awaited<ReturnType<OriaCoreRuntime['getWorkspaceConfig']>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const workstation = {
  id: 'build-host',
  name: 'Build workstation',
  host: 'build.example',
  username: 'builder',
  port: 2202,
  authMethod: 'key',
  keyPath: '/home/test/.ssh/build',
  status: 'disconnected',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
} satisfies Awaited<ReturnType<Ssh['list']>>['connections'][number];

function backendState(
  active = 'local',
  statuses: Record<string, BackendStatus> = {}
): BackendState {
  return {
    active,
    backends: ['local', 'docker', 'ssh', 'modal'].map((name) => ({
      name,
      label: name,
      description: `Runs on ${name}`,
      active: name === active,
      status: statuses[name] ?? 'ready',
      detail: '',
    })),
  };
}

function workspaceValues() {
  return {
    terminalCwd: '/work/alpha',
    repoScanEnabled: true,
    repoScanRoots: [],
    repoScanExcludePaths: [],
    codeExecutionMode: 'project' as const,
    persistentShell: true,
    envPassthrough: [],
    fileReadMaxChars: 100_000,
    dockerImage: 'python:3.12-slim',
    sshHost: '',
    sshUser: '',
    sshPort: 22,
    sshKey: '',
    deviceAlias: null,
    remoteVncPort: null,
  };
}

function installRuntime(
  initial = backendState(),
  initialValues: Partial<WorkspaceConfig['values']> = {},
  defaultValues: Partial<WorkspaceConfig['values']> = {}
) {
  const configs = new Map<string, WorkspaceConfig['values']>();
  const terminals = new Map<string, BackendState>();
  const key = (profile: string | null) => profile?.toLowerCase() ?? 'default';
  const valuesFor = (profile: string | null) =>
    configs.get(key(profile)) ?? {
      ...workspaceValues(),
      ...(key(profile) === 'default' ? defaultValues : initialValues),
    };
  const terminalFor = (profile: string | null) => terminals.get(key(profile)) ?? initial;
  const oriaCoreRuntime = {
    getTerminalBackends: vi.fn<OriaCoreRuntime['getTerminalBackends']>(async ({ profile }) =>
      terminalFor(profile)
    ),
    getWorkspaceConfig: vi.fn<OriaCoreRuntime['getWorkspaceConfig']>(async ({ profile }) => ({
      profile,
      values: valuesFor(profile),
    })),
    selectTerminalBackend: vi.fn<OriaCoreRuntime['selectTerminalBackend']>(
      async ({ profile, backend }) => {
        terminals.set(key(profile), {
          active: backend,
          backends: terminalFor(profile).backends.map((row) => ({
            ...row,
            active: row.name === backend,
          })),
        });
        return { ok: true, backend };
      }
    ),
    saveWorkspaceConfig: vi.fn<OriaCoreRuntime['saveWorkspaceConfig']>(
      async ({ profile, patch }) => {
        const values = { ...valuesFor(profile), ...patch };
        configs.set(key(profile), values);
        return { ok: true, values };
      }
    ),
  };
  const ssh = { list: vi.fn<Ssh['list']>(async () => ({ connections: [workstation] })) };
  const studio = {
    alias: 'studio',
    host: 'studio.example',
    user: 'artist',
    port: 2022,
    keyPath: '~/.ssh/studio',
  };
  const registered = {
    alias: workstation.host,
    host: workstation.host,
    user: workstation.username,
    port: workstation.port,
    keyPath: workstation.keyPath,
  };
  const sandbox = {
    companionProbeHost: undefined as ProbeHost | undefined,
    companionProbeHosts: vi.fn(async (): Promise<CompanionHostWithStatus[]> => [
      { ...studio, alias: 'sleeping', reachable: 'offline' },
      { ...studio, reachable: 'online' },
      { ...registered, reachable: 'online' },
    ]),
    companionHosts: vi.fn(async () => [studio, registered]),
    companionScreenStatus: vi.fn(async (): Promise<CompanionScreenStatus> => ({
      state: 'disconnected',
    })),
    companionScreenConnect:
      vi.fn<(options: CompanionScreenOptions) => Promise<CompanionScreenStatus>>(),
    bootstrapRemoteVnc: vi.fn<(endpoint: CompanionEndpoint) => Promise<CompanionScreenStatus>>(),
    companionScreenDisconnect: vi.fn(async (): Promise<CompanionScreenStatus> => ({
      state: 'disconnected',
    })),
  };
  type ControlState = { isActive: boolean; source?: string };
  const controlListeners = new Set<(state: ControlState) => void>();
  const computerUse = {
    onStateChanged: (listener: (state: ControlState) => void) => {
      controlListeners.add(listener);
      return () => controlListeners.delete(listener);
    },
  };
  const startControl = async (source = 'desktop') => {
    await act(async () => {
      for (const listener of controlListeners) listener({ isActive: true, source });
    });
  };
  vi.stubGlobal('electronAPI', { oriaCoreRuntime, ssh, sandbox, computerUse });
  return { oriaCoreRuntime, ssh, sandbox, startControl };
}

function card(profile: string | null = 'alpha', language: 'en' | 'zh' = 'en', botRunning = false) {
  return (
    <BotEnvironmentCard
      profile={profile}
      botName="Atlas"
      language={language}
      botRunning={botRunning}
    />
  );
}

function infoDrawer(
  running: boolean,
  drawerTab: 'tasks' | 'settings' | null,
  tasksController?: BotTasksController,
  profile = 'alpha'
) {
  const controller = {
    drawerTab,
    selectedBot: { id: profile, profile, displayName: 'Atlas', running },
    info: { routines: [], errors: {} },
    modelState: { catalog: null, selection: null },
  } as unknown as BotShellController;
  return (
    <BotInfoDrawer
      language="en"
      controller={controller}
      tasksController={tasksController}
      onClose={vi.fn()}
    />
  );
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const routeLabel = 'Route this Bot’s terminal to this host';
const field = (name: string | RegExp) => screen.getByLabelText<HTMLInputElement>(name);
const routeSwitch = () => screen.getByRole<HTMLInputElement>('switch', { name: routeLabel });
const change = (name: string | RegExp, value: string) =>
  fireEvent.change(field(name), { target: { value } });
const group = () => document.querySelector<HTMLElement>('.bot-env[role=group]')!;
const dialog = () => screen.getByRole('dialog');
const close = () => fireEvent.keyDown(dialog(), { key: 'Escape' });
async function openSettings(configured = false, advanced = true) {
  const trigger = await screen.findByRole<HTMLButtonElement>('button', {
    name: configured ? 'Device settings' : 'Add device',
  });
  await waitFor(() => expect(trigger.disabled).toBe(false));
  await act(async () => {
    fireEvent.click(trigger);
  });
  if (advanced) fireEvent.click(within(dialog()).getByText('Advanced settings'));
}
const running = {
  host: 'worker',
  state: 'connected',
  remoteOs: 'linux',
  vncPassword: 'test-only',
  wsUrl: 'ws://127.0.0.1:49175/0123456789abcdef0123456789abcdef',
} as const;
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  localStorage.removeItem('oria.bot-companion-detached.v1');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('BotEnvironmentCard', () => {
  const savedPreview = 'data:image/jpeg;base64,c2F2ZWQ=';
  const storageKey = 'oria.desktop-snapshots.v1';
  beforeAll(() => {
    const hosts = [...Array.from({ length: 7 }, (_, i) => `old-preview-${i}`), 'saved-preview'];
    const snapshots = Object.fromEntries(
      hosts.map((host) => [companionEndpointKey({ host }), savedPreview])
    );
    localStorage.setItem(storageKey, JSON.stringify(snapshots));
  });
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:,');
  });

  it('keeps a verified shared desktop mounted through a conversation switch, polling and local pause', async () => {
    vi.useFakeTimers();
    const host = 'preview-shared-worker';
    const session = { ...running, host };
    const { sandbox, oriaCoreRuntime } = installRuntime(backendState(), {}, { sshHost: host });
    sandbox.companionScreenStatus.mockImplementation(async () => ({ ...session }));
    await readCompanionConfig(oriaCoreRuntime as unknown as OriaCoreRuntime, 'preview-beta');
    const { rerender } = await act(async () =>
      render(infoDrawer(false, 'tasks', undefined, 'preview-alpha'))
    );
    await vi.waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    const [client, hostElement] = rfb.create.mock.calls[0];
    const canvas = hostElement.querySelector('canvas');
    act(() => client.dispatchEvent(new Event('connect')));
    rerender(infoDrawer(false, 'tasks', undefined, 'preview-beta'));
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(group().querySelector('canvas')).toBe(canvas);
    expect(rfb.disconnect).not.toHaveBeenCalled();
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    fireEvent.click(button('Pause preview'));
    rerender(infoDrawer(false, 'tasks', undefined, 'preview-alpha'));
    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(button('Resume preview')).toBeTruthy();
    expect(rfb.create).toHaveBeenCalledOnce();
    fireEvent.click(button('Resume preview'));
    await vi.waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(2));
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
  });

  it('keeps a disabled standby thumbnail opaque, and removes its visual layer over live video during revalidation', async () => {
    const host = 'preview-styles-worker';
    const { sandbox, oriaCoreRuntime } = installRuntime(backendState(), { sshHost: host });
    const style = document.createElement('style');
    style.textContent = readFileSync(
      'src/modules/bot-shell/components/bot-environment-card.css',
      'utf8'
    );
    document.head.append(style);
    try {
      render(card('preview-styles'));
      const standby = await screen.findByRole<HTMLButtonElement>('button', {
        name: 'Connect companion screen',
      });
      await waitFor(() => expect(standby.disabled).toBe(false));
      const pending = deferred<WorkspaceConfig>();
      oriaCoreRuntime.getWorkspaceConfig.mockImplementationOnce(() => pending.promise);
      act(() => window.dispatchEvent(new Event('oria:default-companion-changed')));
      expect(standby.disabled).toBe(true);
      expect(getComputedStyle(standby).opacity).toBe('1');
      sandbox.companionScreenStatus.mockResolvedValue({ ...running, host });
      await act(async () =>
        pending.resolve({
          profile: 'preview-styles',
          values: { ...workspaceValues(), sshHost: host },
        })
      );
      // An explicitly opened tunnel uses the same standby button underneath its bezel.
      sandbox.companionScreenConnect.mockResolvedValue({ ...running, host });
      await act(async () => fireEvent.click(standby));
      await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
      const recheck = deferred<WorkspaceConfig>();
      oriaCoreRuntime.getWorkspaceConfig.mockImplementationOnce(() => recheck.promise);
      act(() => window.dispatchEvent(new Event('oria:default-companion-changed')));
      expect(standby.disabled).toBe(true);
      expect(getComputedStyle(standby).visibility).toBe('hidden');
      await act(async () =>
        recheck.resolve({
          profile: 'preview-styles',
          values: { ...workspaceValues(), sshHost: host },
        })
      );
    } finally {
      style.remove();
    }
  });

  it('rechecks an unreadable status without tearing down the verified canvas, then honors ownership changes', async () => {
    vi.useFakeTimers();
    const host = 'preview-poll-worker';
    const { sandbox } = installRuntime(backendState(), { sshHost: host });
    const session = { ...running, host };
    sandbox.companionScreenStatus.mockResolvedValue(session);
    await act(async () => render(card('preview-poll')));
    await vi.waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    const canvas = group().querySelector('canvas');
    act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
    sandbox.companionScreenStatus.mockRejectedValueOnce(new Error('IPC temporarily unavailable'));
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(group().querySelector('canvas')).toBe(canvas);
    expect(rfb.disconnect).not.toHaveBeenCalled();
    sandbox.companionScreenStatus.mockResolvedValue({ ...session, user: 'another-account' });
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(group().querySelector('canvas')).toBeNull();
    expect(rfb.disconnect).toHaveBeenCalledOnce();
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
  });

  it.each(['repeated outage', 'access denied', 'disconnect'] as const)(
    'releases and recovers the local viewer after %s without waking the host',
    async (failure) => {
      vi.useFakeTimers();
      const host = 'preview-status-recovery';
      const { sandbox } = installRuntime(backendState(), { sshHost: host });
      const session = { ...running, host };
      sandbox.companionScreenStatus.mockResolvedValue(session);
      await act(async () => render(card('preview-recovery')));
      await vi.waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
      act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
      if (failure === 'disconnect')
        sandbox.companionScreenStatus.mockResolvedValueOnce({ state: 'disconnected' });
      else if (failure === 'access denied')
        sandbox.companionScreenStatus.mockRejectedValueOnce(
          new Error('Main window or computer window access required.')
        );
      else
        sandbox.companionScreenStatus
          .mockRejectedValueOnce(new Error('IPC unavailable'))
          .mockRejectedValueOnce(new Error('IPC unavailable'));
      await act(async () =>
        vi.advanceTimersByTimeAsync(failure === 'repeated outage' ? 4_500 : 4_000)
      );
      expect(group().querySelector('canvas')).toBeNull();
      expect(rfb.disconnect).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(4_000));
      expect(rfb.create).toHaveBeenCalledTimes(2);
      expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    }
  );

  it.each(['own', 'shared'] as const)(
    'keeps the verified canvas on a transient %s binding read and hides it on revocation',
    async (failedBinding) => {
      const profile = 'preview-revalidate';
      const host = 'preview-retained';
      const { oriaCoreRuntime, sandbox } = installRuntime(backendState(), {}, { sshHost: host });
      sandbox.companionScreenStatus.mockResolvedValue({ ...running, host });
      render(card(profile));
      await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
      act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
      const canvas = group().querySelector('canvas');
      const original = oriaCoreRuntime.getWorkspaceConfig.getMockImplementation()!;
      let message = 'ETIMEDOUT';
      oriaCoreRuntime.getWorkspaceConfig.mockImplementation(async (input) => {
        if (input.profile === (failedBinding === 'own' ? profile : null)) throw new Error(message);
        return original(input);
      });
      await act(async () => window.dispatchEvent(new Event('oria:default-companion-changed')));
      expect(group().querySelector('canvas')).toBe(canvas);
      expect(rfb.disconnect).not.toHaveBeenCalled();
      message = 'HTTP 404: profile not found';
      await act(async () => window.dispatchEvent(new Event('oria:default-companion-changed')));
      expect(group().querySelector('img, canvas')).toBeNull();
      expect(rfb.disconnect).toHaveBeenCalledOnce();
      expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    }
  );

  it('invalidates missing or mismatched bindings, including a pending default alias read', async () => {
    const host = 'saved-preview';
    const { oriaCoreRuntime, sandbox } = installRuntime(
      backendState(),
      { sshHost: host },
      { sshHost: host }
    );
    const api = oriaCoreRuntime as unknown as OriaCoreRuntime;
    const profile = 'preview-revoked';
    await readCompanionConfig(api, profile);
    oriaCoreRuntime.getWorkspaceConfig.mockRejectedValueOnce(new Error('temporary IPC failure'));
    await readCompanionConfig(api, profile);
    expect(getCachedCompanionConfig(profile)?.sshHost).toBe(host);
    oriaCoreRuntime.getWorkspaceConfig.mockResolvedValueOnce({
      profile: 'another-account',
      values: workspaceValues(),
    });
    await readCompanionConfig(api, profile);
    expect(getCachedCompanionConfig(profile)).toBeUndefined();
    await readCompanionConfig(api, profile);
    oriaCoreRuntime.getWorkspaceConfig.mockRejectedValueOnce(
      new Error('HTTP 404: profile not found')
    );
    await readCompanionConfig(api, profile);
    expect(getCachedCompanionConfig(profile)).toBeUndefined();
    for (const error of ['401 Unauthorized', 'Unexpected workspace rejection']) {
      await readCompanionConfig(api, profile);
      oriaCoreRuntime.getWorkspaceConfig.mockRejectedValueOnce(new Error(error));
      await readCompanionConfig(api, profile);
      expect(getCachedCompanionConfig(profile)).toBeUndefined();
    }
    const stale = deferred<WorkspaceConfig>();
    oriaCoreRuntime.getWorkspaceConfig.mockReturnValueOnce(stale.promise);
    const pending = readCompanionConfig(api, 'Default');
    await act(async () => {});
    invalidateCompanionConfigCache(null);
    await readCompanionConfig(api, null);
    stale.resolve({ profile: null, values: { ...workspaceValues(), sshHost: 'old-binding' } });
    expect(await pending).toBeUndefined();
    expect(getCachedCompanionConfig('default')?.sshHost).toBe(host);
    oriaCoreRuntime.getWorkspaceConfig.mockRejectedValue(new Error('HTTP 404'));
    render(card(profile));
    await act(async () => {});
    expect(group().querySelector('img,canvas')).toBeNull();
    expect(sandbox.companionScreenStatus).not.toHaveBeenCalled();
  });

  it('withholds a shared desktop until an unseen profile has confirmed its binding', async () => {
    const host = 'saved-preview';
    const { sandbox, oriaCoreRuntime } = installRuntime(backendState(), {}, { sshHost: host });
    sandbox.companionScreenStatus.mockResolvedValue({ ...running, host });
    await readCompanionConfig(oriaCoreRuntime as unknown as OriaCoreRuntime, null);
    invalidateCompanionConfigCache('preview-unknown');
    const pending = deferred<WorkspaceConfig>();
    const read = oriaCoreRuntime.getWorkspaceConfig.getMockImplementation()!;
    oriaCoreRuntime.getWorkspaceConfig.mockImplementation((input) =>
      input.profile === 'preview-unknown' ? pending.promise : read(input)
    );
    render(card('preview-unknown'));
    await act(async () => {});
    expect(group().querySelector('img, canvas')).toBeNull();
    expect(sandbox.companionScreenStatus).not.toHaveBeenCalled();
    await act(async () =>
      pending.resolve({
        profile: 'preview-unknown',
        values: { ...workspaceValues(), sshHost: 'private-override' },
      })
    );
    expect(group().getAttribute('aria-label')).toBe('private-override');
    expect(group().querySelector('img, canvas')).toBeNull();
    expect(rfb.create).not.toHaveBeenCalled();
  });

  it('closes the previous Bot’s editor and drops its manually bound devices when the drawer switches profiles', async () => {
    const { oriaCoreRuntime } = installRuntime();
    oriaCoreRuntime.getWorkspaceConfig.mockImplementation(async ({ profile }) => ({
      profile,
      values: { ...workspaceValues(), sshHost: profile ? `private-${profile}.example` : '' },
    }));
    const view = render(infoDrawer(false, 'tasks', undefined, 'alpha'));
    await openSettings(true);
    change('Host', 'draft-alpha.example');
    view.rerender(infoDrawer(false, 'tasks', undefined, 'beta'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await openSettings(true);
    expect(field('Host').value).toBe('private-beta.example');
    expect(within(dialog()).queryByText('private-alpha.example')).toBeNull();
  });

  it('restores the last desktop snapshot from storage on cold standby', async () => {
    installRuntime(backendState(), { sshHost: 'saved-preview' });
    render(card());
    const preview = await screen.findByRole('button', { name: 'Connect companion screen' });
    expect(preview.querySelector('img')?.getAttribute('src')).toBe(savedPreview);
  });

  it('preserves the newer offline result when a startup probe completes after a failed connection', async () => {
    const { sandbox } = installRuntime();
    const probe = deferred<Awaited<ReturnType<ProbeHost>>>();
    sandbox.companionProbeHost = () => probe.promise;
    sandbox.companionScreenConnect.mockResolvedValue({
      host: 'worker',
      state: 'error',
      message: 'SSH connection timed out. Check that the companion host is online and reachable.',
    });
    const { result } = renderHook(() => useCompanionScreen({ host: 'worker' }));
    await waitFor(() => expect(result.current.status.state).toBe('disconnected'));
    await act(async () => {
      await result.current.perform('connect');
    });
    expect(result.current.reachable).toBe('offline');
    await act(async () => probe.resolve({ reachable: 'online' }));
    expect(result.current.reachable).toBe('offline');
  });

  it('marks a reachable startup device on standby and connects when its preview is resumed', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    const probe = vi.fn<ProbeHost>().mockResolvedValue({ reachable: 'online' });
    sandbox.companionProbeHost = probe;
    sandbox.companionScreenConnect.mockResolvedValue(running);
    const { rerender } = render(card('alpha', 'zh'));
    expect(await screen.findByText('SSH 端口可达')).toBeTruthy();
    expect(rfb.create).not.toHaveBeenCalled();
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    expect(sandbox.companionProbeHosts).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ host: 'worker' }));
    rerender(card('alpha', 'zh'));
    expect(probe).toHaveBeenCalledOnce();
    fireEvent.click(button('恢复预览'));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
  });

  it.each([
    ['en', 'Device settings', 'SSH port reachable'],
    ['zh', '设备设置', 'SSH 端口可达'],
  ] as const)(
    'shows an online standby device in %s device settings',
    async (lang, settings, asleep) => {
      const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
      sandbox.companionProbeHost = vi.fn<ProbeHost>().mockResolvedValue({ reachable: 'online' });
      render(card('alpha', lang));
      await screen.findByText(asleep);
      await act(async () => fireEvent.click(button(settings)));
      expect(within(dialog()).getByText(asleep).getAttribute('data-state')).toBe('standby');
    }
  );

  it('shows a new snapshot immediately and preserves it when later frames are black', async () => {
    vi.useFakeTimers();
    const { sandbox } = installRuntime(backendState(), { sshHost: 'snapshot-worker' });
    sandbox.companionScreenStatus.mockResolvedValue({ ...running, host: 'snapshot-worker' });
    const image = 'data:image/jpeg;base64,Y29sb3I=';
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(image);
    let red = 80;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4).fill(red),
      }),
    } as unknown as CanvasRenderingContext2D);
    render(card());
    await act(async () => {});
    await vi.waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    const canvas = rfb.create.mock.calls[0][1].querySelector('canvas') as HTMLCanvasElement;
    canvas.width = 1920;
    canvas.height = 1080;
    act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(drawImage).toHaveBeenCalledWith(canvas, 0, 0, 480, 270);
    expect(encode).toHaveBeenCalledWith('image/jpeg', 0.68);
    const backdrop = group().querySelector('.bot-env-standby-backdrop')!;
    expect(backdrop.querySelector('img')?.getAttribute('src')).toBe(image);
    const endpoint = companionEndpointKey({ host: 'snapshot-worker' });
    const snapshots = JSON.parse(localStorage.getItem(storageKey)!);
    expect(snapshots[endpoint]).toBe(image);
    expect(Object.keys(snapshots)).toHaveLength(8);
    expect(snapshots[companionEndpointKey({ host: 'old-preview-0' })]).toBeUndefined();

    red = 0;
    encode.mockReturnValue('data:image/jpeg;base64,YmxhY2s=');
    await act(async () => vi.advanceTimersByTimeAsync(2300));
    expect(drawImage).toHaveBeenCalledTimes(2);
    fireEvent.click(button('Pause preview'));
    expect(button('Resume preview').querySelector('img')?.getAttribute('src')).toBe(image);
    expect(JSON.parse(localStorage.getItem(storageKey)!)[endpoint]).toBe(image);
  });

  it('removes saved screen pixels on an authentication challenge, including after remount', async () => {
    const host = 'old-preview-6';
    const { sandbox } = installRuntime(backendState(), { sshHost: host });
    sandbox.companionScreenStatus.mockResolvedValue({ ...running, host });
    const { unmount } = render(card('preview-auth'));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    act(() =>
      rfb.create.mock.calls[0][0].dispatchEvent(
        new CustomEvent('credentialsrequired', { detail: { types: ['password'] } })
      )
    );
    expect(group().querySelector('.bot-env-standby-backdrop img')).toBeNull();
    unmount();
    sandbox.companionScreenStatus.mockResolvedValue({ state: 'disconnected' });
    render(card('preview-auth'));
    await screen.findByRole('button', { name: /Connect companion screen|Resume preview/ });
    expect(group().querySelector('img')).toBeNull();
  });

  it('keeps the probed Tailscale IP as the SSH destination and its hostname as the label', async () => {
    const { sandbox, oriaCoreRuntime } = installRuntime();
    sandbox.companionProbeHosts.mockResolvedValue([
      {
        alias: 'k90-omarchy',
        host: '100.101.102.103',
        user: 'root',
        port: 22,
        keyPath: '',
        reachable: 'online',
      },
    ]);
    render(card());
    await openSettings(false, false);
    fireEvent.click(await screen.findByRole('button', { name: 'Bind k90-omarchy' }));
    await waitFor(() =>
      expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledWith({
        profile: 'alpha',
        patch: expect.objectContaining({
          sshHost: '100.101.102.103',
          deviceAlias: 'k90-omarchy',
        }),
      })
    );
  });

  it('preserves an explicit SSH config alias even when its HostName is an IP', async () => {
    const { sandbox, oriaCoreRuntime } = installRuntime();
    sandbox.companionProbeHosts.mockResolvedValue([
      {
        alias: 'studio',
        host: '100.101.102.103',
        source: 'ssh-config',
        user: 'artist',
        port: 22,
        keyPath: '',
        reachable: 'online',
      },
    ]);
    render(card());
    await openSettings(false, false);
    fireEvent.click(await screen.findByRole('button', { name: 'Bind studio' }));
    await waitFor(() =>
      expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledWith({
        profile: 'alpha',
        patch: expect.objectContaining({ sshHost: 'studio' }),
      })
    );
  });

  it('opens manual setup automatically when no devices are discovered', async () => {
    const { sandbox } = installRuntime();
    sandbox.companionProbeHosts.mockResolvedValue([]);
    render(card());
    await openSettings(false, false);
    await screen.findByText('No devices found. Add a host in advanced settings.');
    expect(screen.getByText('Advanced settings').closest('details')?.open).toBe(true);
  });

  it('refreshes an open modal draft when saved configuration changes', async () => {
    const { oriaCoreRuntime } = installRuntime(backendState('local', { local: 'unavailable' }), {
      sshHost: 'worker',
      deviceAlias: 'Original label',
    });
    render(card());
    await openSettings(true);
    expect(field('Device alias (optional)').value).toBe('Original label');
    oriaCoreRuntime.getWorkspaceConfig.mockResolvedValue({
      profile: 'alpha',
      values: { ...workspaceValues(), sshHost: 'worker', deviceAlias: 'Updated label' },
    });
    fireEvent.click(button('Recheck status'));
    await waitFor(() => expect(field('Device alias (optional)').value).toBe('Updated label'));
  });

  it('gives desktop previews a full-width 16:10 frame with a minimum height', () => {
    const css = parse(
      readFileSync('src/modules/bot-shell/components/bot-environment-card.css', 'utf8')
    );
    const styles: Record<string, string> = {};
    for (const selector of ['.bot-env-card', '.bot-env-card-preview']) {
      css.walkRules(selector, (rule) => {
        rule.walkDecls((decl) => {
          styles[decl.prop] = decl.value;
        });
      });
    }
    expect(styles.width).toBe('100%');
    expect(styles['min-height']).toBe('164px');
    expect(styles['aspect-ratio']).toBe('16 / 10');
    expect(styles['box-sizing']).toBe('border-box');
    expect(styles.overflow).toBe('hidden');
  });
  it('waits for the first tunnel status, connects once when running and unbinds cleanly', async () => {
    vi.useFakeTimers();
    const { sandbox, startControl } = installRuntime(backendState(), { sshHost: 'worker' });
    const pending = deferred<CompanionScreenStatus>();
    sandbox.companionScreenStatus.mockReturnValueOnce(pending.promise);
    sandbox.companionScreenConnect.mockResolvedValue(running);
    const { rerender } = render(card());
    await act(async () => {});
    expect(sandbox.companionScreenStatus).toHaveBeenCalledOnce();
    rerender(card('alpha', 'en', true));
    await startControl();
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ state: 'disconnected' }));
    expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
    const settings = button('Device settings');
    expect(settings.classList.contains('bot-env-card-copy')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Picture-in-picture' })).toBeNull();
    expect(group().querySelector('.bot-env-settings')).toBeNull();
    await act(async () => fireEvent.click(settings));
    expect(within(dialog()).queryByRole('button', { name: 'Disconnect screen' })).toBeNull();
    await act(async () => fireEvent.click(button('Remove device')));
    expect(sandbox.companionScreenDisconnect).toHaveBeenCalledOnce();
  });

  it('leaves another endpoint in control and waits for its tunnel to become idle', async () => {
    vi.useFakeTimers();
    const { sandbox, startControl } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenStatus.mockResolvedValueOnce({ ...running, user: 'other-user' });
    sandbox.companionScreenConnect.mockResolvedValue(running);
    render(card('alpha', 'en', true));
    await act(async () => {});
    await startControl();
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
  });

  it('pauses after an automatic failure and lets the user retry from device settings', async () => {
    vi.useFakeTimers();
    const { sandbox, startControl } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenConnect
      .mockRejectedValueOnce(new Error('unreachable'))
      .mockResolvedValue(running);
    render(card('alpha', 'en', true));
    await act(async () => {});
    await startControl();
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => fireEvent.click(button('Device settings')));
    expect(within(dialog()).getByRole('alert').textContent).toMatch(/could not connect/i);
    await act(async () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Retry' })));
    expect(sandbox.companionScreenConnect).toHaveBeenCalledTimes(2);
    await act(async () => fireEvent.click(button('Device settings')));
    expect(button('Remove device')).toBeTruthy();
  });

  it('requires desktop activity to connect, releases hidden thumbnails and leaves PiP to takeover', async () => {
    const { sandbox, startControl } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenConnect.mockResolvedValue(running);
    const { rerender, unmount } = render(infoDrawer(false, null));
    expect(sandbox.companionScreenStatus).not.toHaveBeenCalled();
    rerender(infoDrawer(true, null));
    await waitFor(() => expect(sandbox.companionScreenStatus).toHaveBeenCalledOnce());
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    await startControl('browser');
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    await startControl();
    await waitFor(() => expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce());
    expect(getCompanionPipState()).toEqual({ active: false });
    expect(rfb.create).not.toHaveBeenCalled();
    rerender(infoDrawer(true, 'tasks'));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    expect(getCompanionPipState()).toEqual({ active: false });
    rerender(infoDrawer(true, null));
    expect(rfb.disconnect).toHaveBeenCalledOnce();
    expect(getCompanionPipState()).toEqual({ active: false });
    expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
    unmount();
    expect(getCompanionPipState()).toEqual({ active: false });
  });

  it('keeps a paused preview across drawer tabs and starts fresh for a replacement tunnel', async () => {
    vi.useFakeTimers();
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenStatus.mockResolvedValue(running);
    const { rerender } = render(infoDrawer(false, 'tasks'));
    await act(async () => {});
    await vi.waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    const snapshot = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,c25hcA==');
    act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(snapshot).toHaveBeenCalled();
    expect(
      screen
        .getByRole('button', { name: 'Resume preview' })
        .querySelector('img')
        ?.getAttribute('src')
    ).toBe('data:image/jpeg;base64,c25hcA==');
    expect(screen.getByText('Preview paused')).toBeTruthy();
    rerender(infoDrawer(false, 'settings'));
    rerender(infoDrawer(false, 'tasks'));
    await act(async () => {});
    expect(screen.getByText('Preview paused')).toBeTruthy();
    expect(rfb.create).toHaveBeenCalledOnce();
    sandbox.companionScreenStatus.mockResolvedValue({
      ...running,
      wsUrl: 'ws://127.0.0.1:49176/' + 'b'.repeat(32),
    });
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(rfb.create).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Preview paused')).toBeNull();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
  });

  it('wakes an asleep connected preview when its host is saved', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenStatus.mockResolvedValue(running);
    render(card());
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
    fireEvent.click(button('Pause preview'));
    expect(button('Resume preview')).toBeTruthy();
    await openSettings(true);
    fireEvent.click(button('Save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Resume preview' })).toBeNull();
  });

  it('keeps the standby layer inaccessible while the live preview is active', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenStatus.mockResolvedValue(running);
    render(card());
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
    fireEvent.click(button('Pause preview'));
    const standby = button('Resume preview');
    fireEvent.click(standby);
    await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Resume preview' })).toBeNull();
    expect(standby.getAttribute('aria-hidden')).toBe('true');
    expect(standby.getAttribute('tabindex')).toBe('-1');
    expect(standby.isConnected).toBe(true);
  });

  it('shows an ambient surface without a desktop silhouette on a cold standby', async () => {
    installRuntime(backendState(), { sshHost: 'cold-glass-host' });
    render(card());
    const preview = await screen.findByRole('button', { name: 'Connect companion screen' });
    expect(preview.querySelector('.bot-env-standby-silhouette')).toBeTruthy();
    expect(preview.querySelector('img')).toBeNull();
    const css = parse(
      readFileSync('src/modules/bot-shell/components/bot-environment-card.css', 'utf8')
    );
    expect(css.nodes).not.toContainEqual(
      expect.objectContaining({ selector: '.bot-env-standby-silhouette::after' })
    );
  });

  it('keeps a challenged desktop out of the PiP when the user closes the drawer', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenStatus.mockResolvedValue(running);
    const { rerender } = render(infoDrawer(true, 'tasks'));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
    act(() =>
      rfb.create.mock.calls[0][0].dispatchEvent(
        new CustomEvent('credentialsrequired', { detail: { types: ['password'] } })
      )
    );
    expect(within(dialog()).getByText('Screen sharing sign-in')).toBeTruthy();
    rerender(infoDrawer(true, null));
    expect(getCompanionPipState()).toEqual({ active: false });
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    expect(rfb.disconnect).toHaveBeenCalledOnce();
    rerender(infoDrawer(true, 'tasks'));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(2));
    act(() => rfb.create.mock.calls[1][0].dispatchEvent(new Event('connect')));
    rerender(infoDrawer(true, null));
    expect(getCompanionPipState()).toEqual({ active: false });
    expect(rfb.disconnect).toHaveBeenCalledTimes(2);
  });

  it('only listens for desktop activity for the selected Bot’s running task', async () => {
    const { sandbox, startControl } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenConnect.mockResolvedValue(running);
    const ledger = (botId: string) =>
      ({
        tasks: [{ botId, status: 'running' }],
      }) as BotTasksController;
    const { rerender } = render(infoDrawer(false, null, ledger('beta')));
    await act(async () => {});
    expect(sandbox.companionScreenStatus).not.toHaveBeenCalled();
    rerender(infoDrawer(false, null, ledger('alpha')));
    await waitFor(() => expect(sandbox.companionScreenStatus).toHaveBeenCalledOnce());
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    await startControl();
    expect(getCompanionPipState()).toEqual({ active: false });
    expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
    expect(rfb.create).not.toHaveBeenCalled();
  });
  it('keeps the local sidebar free of inputs and opens an accessible device dialog from the bezel', async () => {
    const { oriaCoreRuntime, sandbox } = installRuntime();
    render(card(null));
    expect(await screen.findByRole('heading', { name: 'No device' })).toBeTruthy();
    expect(await screen.findByText('/work/alpha')).toBeTruthy();
    expect(screen.queryByText('This Computer')).toBeNull();
    expect(screen.queryByText('Access allowed')).toBeNull();
    expect(screen.queryByText('Preview paused')).toBeNull();
    expect(group().querySelector('input, select')).toBeNull();
    expect(within(group()).getAllByRole('button')).toHaveLength(1);
    expect(sandbox.companionScreenStatus).not.toHaveBeenCalled();
    expect(sandbox.companionProbeHosts).not.toHaveBeenCalled();
    expect(oriaCoreRuntime.getWorkspaceConfig).toHaveBeenCalledWith({ profile: null });
    expect(button('Add device').getAttribute('title')).toBe(
      'Connect remote hosts for terminal & Agent takeover'
    );
    fireEvent.click(button('Add device'));
    expect((await screen.findByRole('dialog')).getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('Advanced settings').closest('details')?.open).toBe(false);
    expect(group().querySelector('input, select')).toBeNull();
  });

  it.each([
    ['local', 'ready', 'Offline'],
    ['docker', 'unavailable', 'Current terminal backend · Docker (unavailable)'],
    ['ssh', 'needs_setup', 'SSH terminal needs setup'],
    ['ssh', 'ready', 'Offline'],
    ['ssh', 'unavailable', 'SSH terminal unavailable'],
    ['local', 'unavailable', 'Local terminal unavailable'],
    ['modal', 'ready', 'Current terminal backend · modal'],
  ] as const)(
    'reflects terminal %s with status %s and leaves it unchanged',
    async (active, status, label) => {
      const { oriaCoreRuntime, sandbox } = installRuntime(
        backendState(active, { [active]: status }),
        { sshHost: 'worker' }
      );
      render(card());
      expect(await screen.findByText(label)).toBeTruthy();
      expect(screen.getByText('worker:22')).toBeTruthy();
      expect(screen.queryByText('Primary')).toBeNull();
      await openSettings(true);
      expect(routeSwitch().checked).toBe(active === 'ssh');
      expect(group().querySelector('input, select')).toBeNull();
      expect(oriaCoreRuntime.selectTerminalBackend).not.toHaveBeenCalled();
      expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    }
  );

  it('localizes device state, actions and advanced setup', async () => {
    installRuntime(backendState(), { sshHost: 'work', sshUser: 'lee' });
    render(card('alpha', 'zh'));
    expect(await screen.findByRole('heading', { name: 'work' })).toBeTruthy();
    expect(await screen.findByText('离线')).toBeTruthy();
    expect(screen.queryByText('预览已休眠 · 远端在线')).toBeNull();
    expect(screen.queryByText('此电脑')).toBeNull();
    expect(screen.queryByText('已允许访问')).toBeNull();
    expect(screen.queryByText('主终端')).toBeNull();
    expect(screen.queryByRole('button', { name: '终端切到副主机' })).toBeNull();
    await act(async () => fireEvent.click(button('设备设置')));
    fireEvent.click(within(dialog()).getByText('高级设置'));
    expect(field('远程 VNC 端口').value).toBe('5900');
    expect(field('用此主机运行这个 Bot 的终端').checked).toBe(false);
  });

  it('probes on open, keeps offline hosts collapsed and saves an online SSH alias in one click', async () => {
    const { oriaCoreRuntime, sandbox } = installRuntime();
    render(card());
    await openSettings(false, false);
    expect(await screen.findByRole('button', { name: 'Bind studio' })).toBeTruthy();
    const offline = screen.getByText('Unreachable hosts (1)').closest('details')!;
    expect(offline.open).toBe(false);
    expect(within(offline).getByText('sleeping')).toBeTruthy();
    expect(within(offline).getByText('Offline')).toBeTruthy();
    expect(button('Bind Build workstation')).toBeTruthy();
    expect(sandbox.companionProbeHosts).toHaveBeenCalledTimes(1);
    expect(sandbox.companionHosts).not.toHaveBeenCalled();
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    fireEvent.click(button('Bind studio'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('artist@studio:2022')).toBeTruthy();
    expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledWith({
      profile: 'alpha',
      patch: {
        deviceAlias: '',
        sshHost: 'studio',
        sshUser: 'artist',
        sshPort: 2022,
        sshKey: '~/.ssh/studio',
        remoteVncPort: 5900,
      },
    });
    expect(oriaCoreRuntime.selectTerminalBackend).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(sandbox.companionScreenConnect).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'studio' })
      )
    );
    expect(group().querySelector('input, select')).toBeNull();
  });

  describe('host key gate when binding a device', () => {
    const fingerprint = 'SHA256:LNpZcwbOQU4d0OLCQOQ929uBmlUSSzDSMn05GPNhVqg';
    const hostKey = {
      host: 'studio.example',
      port: 2022,
      keyType: 'ssh-ed25519',
      fingerprint,
      keys: [{ keyType: 'ssh-ed25519', fingerprint }],
    };
    function installProbe(result: unknown) {
      const runtime = installRuntime();
      const test = vi.fn(async (_conn: unknown) => result);
      const trustHostKey = vi.fn(async (_request: unknown) => ({ ok: true }));
      vi.stubGlobal('electronAPI', {
        ...(window.electronAPI as object),
        ssh: { ...(window.electronAPI?.ssh as object), test, trustHostKey },
      });
      return { ...runtime, test, trustHostKey };
    }

    it('shows the fingerprint, writes nothing, and binds only after an explicit trust', async () => {
      const { oriaCoreRuntime, test, trustHostKey } = installProbe({
        ok: false,
        errorClass: 'host-key-unknown',
        message: 'unknown',
        hostKey,
      });
      render(card());
      await openSettings(false, false);
      fireEvent.click(await screen.findByRole('button', { name: 'Bind studio' }));
      expect(await screen.findByText(fingerprint)).toBeTruthy();
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
      expect(trustHostKey).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Trust this host' }));
      await waitFor(() =>
        expect(trustHostKey).toHaveBeenCalledWith({
          host: 'studio.example',
          port: 2022,
          fingerprints: [fingerprint],
        })
      );
      await waitFor(() =>
        expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledWith({
          profile: 'alpha',
          patch: expect.objectContaining({ sshHost: 'studio' }),
        })
      );
      expect(test).toHaveBeenCalledTimes(1);
    });

    it('cancel leaves the device unbound and untrusted', async () => {
      const { oriaCoreRuntime, trustHostKey } = installProbe({
        ok: false,
        errorClass: 'host-key-unknown',
        message: 'unknown',
        hostKey,
      });
      render(card());
      await openSettings(false, false);
      fireEvent.click(await screen.findByRole('button', { name: 'Bind studio' }));
      await screen.findByText(fingerprint);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText(fingerprint)).toBeNull();
      expect(trustHostKey).not.toHaveBeenCalled();
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    });

    it('refuses a changed host key without offering to trust it', async () => {
      const { oriaCoreRuntime } = installProbe({
        ok: false,
        errorClass: 'host-key-changed',
        message: 'changed',
      });
      render(card());
      await openSettings(false, false);
      fireEvent.click(await screen.findByRole('button', { name: 'Bind studio' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(/differs from the recorded one/);
      expect(screen.queryByRole('button', { name: 'Trust this host' })).toBeNull();
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    });

    it.each([
      ['an auth failure', { ok: false, errorClass: 'auth-failed', message: 'x' }],
      ['a result without a host-key status', { ok: true }],
      ['an unknown error', { ok: false, errorClass: 'unknown', message: 'x' }],
    ])('does not block binding on %s', async (_label, result) => {
      const { oriaCoreRuntime } = installProbe(result);
      render(card());
      await openSettings(false, false);
      fireEvent.click(await screen.findByRole('button', { name: 'Bind studio' }));
      await waitFor(() => expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledOnce());
    });
  });

  it.each([
    ['en', 'Device settings', 'Current', 'Switch to STUDIO', 'Switch'],
    ['zh', '设备设置', '当前', '切换到 STUDIO', '切换'],
  ] as const)(
    'excludes the bound endpoint and offers switches to the other endpoints in %s',
    async (lang, settings, current, switchAlias, switchLabel) => {
      const { sandbox, oriaCoreRuntime } = installRuntime(backendState(), {
        sshHost: 'Studio',
        sshUser: 'artist',
        sshPort: 2022,
        remoteVncPort: 5901,
      });
      const studio = {
        alias: 'STUDIO',
        host: 'studio.example',
        user: 'artist',
        port: 2022,
        keyPath: '',
        reachable: 'online',
      } as const;
      sandbox.companionProbeHosts.mockResolvedValue([
        studio,
        { ...studio, remoteVncPort: 5900 },
        { ...studio, user: 'other' },
        { ...studio, port: 22 },
      ]);
      render(card('alpha', lang));
      fireEvent.click(await screen.findByRole('button', { name: settings }));
      expect(await within(dialog()).findAllByRole('button', { name: switchAlias })).toHaveLength(3);
      expect(within(dialog()).getAllByText(switchLabel)).toHaveLength(3);
      expect(within(dialog()).queryByText(current)).toBeNull();
      const known = dialog().querySelector('.bot-env-discovery') as HTMLElement;
      expect(within(known).getAllByText('STUDIO')).toHaveLength(3);
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    }
  );

  it('returns a manually configured device to Known devices after switching', async () => {
    installRuntime(backendState(), { sshHost: 'manual.example', deviceAlias: 'Manual desktop' });
    render(card());
    await openSettings(true, false);
    fireEvent.click(await screen.findByRole('button', { name: 'Switch to studio' }));
    expect(await screen.findByRole('heading', { name: 'studio' })).toBeTruthy();
    await waitFor(() =>
      expect(
        within(dialog()).getByRole('button', { name: 'Switch to Manual desktop' })
      ).toBeTruthy()
    );
    expect(within(dialog()).queryByRole('button', { name: 'Switch to studio' })).toBeNull();
    await waitFor(() => expect(button('Remove device').matches(':disabled')).toBe(false));
    fireEvent.click(button('Remove device'));
    const bind = await screen.findByRole('button', { name: 'Bind studio' });
    expect(bind.querySelector('.lucide-plus')).toBeTruthy();
    expect(within(dialog()).queryByRole('button', { name: 'Remove device' })).toBeNull();
  });

  it('excludes an active SSH alias when discovery reports the same device by IP', async () => {
    const { sandbox } = installRuntime(backendState(), {}, { sshHost: 'studio', sshPort: 2022 });
    const hosts = await sandbox.companionProbeHosts();
    sandbox.companionProbeHosts.mockResolvedValue(
      hosts
        .filter(({ alias }) => alias === 'studio')
        .map((host) => ({ ...host, host: '192.0.2.12' }))
    );
    render(card(null));
    await openSettings(true, false);
    expect(await within(dialog()).findByText('No other devices to switch to')).toBeTruthy();
    expect(within(dialog()).getByText('Shared default')).toBeTruthy();
    expect(within(dialog()).queryByText(/No devices found|Current/)).toBeNull();
    fireEvent.click(button('Remove device'));
    expect(await screen.findByRole('button', { name: 'Bind studio' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Rescan/ }));
    expect(await screen.findByRole('button', { name: 'Bind studio' })).toBeTruthy();
    expect(within(dialog()).getAllByRole('button', { name: 'Bind studio' })).toHaveLength(1);
  });

  it('detaches an inherited device locally and follows it again with one click', async () => {
    const { oriaCoreRuntime, sandbox } = installRuntime(
      backendState(),
      {},
      {
        sshHost: 'studio',
        sshUser: 'artist',
        sshPort: 2022,
        sshKey: '~/.ssh/studio',
      }
    );
    sandbox.companionScreenStatus.mockResolvedValue({
      ...running,
      host: 'studio',
      user: 'artist',
      port: 2022,
      keyPath: '~/.ssh/studio',
    });
    const view = render(card());
    await openSettings(true, false);
    expect(within(dialog()).getByText('Following default')).toBeTruthy();
    expect(within(dialog()).queryByRole('button', { name: 'Switch to studio' })).toBeNull();
    fireEvent.click(button('Remove device'));
    expect(await screen.findByRole('button', { name: 'Bind studio' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'No device' })).toBeTruthy();
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
    view.unmount();
    render(card());
    await openSettings(false, false);
    fireEvent.click(button('Follow default (studio)'));
    expect(await screen.findByText('Following default')).toBeTruthy();
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
  });

  it('creates and removes an override without moving the shared host back into the top slot', async () => {
    const { oriaCoreRuntime } = installRuntime(backendState(), {}, { sshHost: 'shared.example' });
    render(card('alpha', 'zh'));
    fireEvent.click(await screen.findByRole('button', { name: '设备设置' }));
    expect(within(dialog()).getByText('跟随默认')).toBeTruthy();
    fireEvent.click(await within(dialog()).findByRole('button', { name: '切换到 studio' }));
    expect(await screen.findByText('此 Bot 专属')).toBeTruthy();
    fireEvent.click(button('移除设备'));
    expect(await screen.findByRole('button', { name: '绑定 studio' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: '未绑定设备' })).toBeTruthy();
    expect(oriaCoreRuntime.saveWorkspaceConfig.mock.calls.map(([{ profile }]) => profile)).toEqual([
      'alpha',
      'alpha',
    ]);
  });

  it('clears an SSH-routed override before following the default', async () => {
    const { oriaCoreRuntime } = installRuntime(
      backendState('ssh'),
      { sshHost: 'override' },
      { sshHost: 'shared' }
    );
    render(card());
    await openSettings(true, false);
    expect(within(dialog()).getByText('Bot override')).toBeTruthy();
    fireEvent.click(button('Follow default'));
    expect(await screen.findByText('Following default')).toBeTruthy();
    expect(oriaCoreRuntime.selectTerminalBackend).toHaveBeenCalledExactlyOnceWith({
      profile: 'alpha',
      backend: 'local',
    });
    expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledExactlyOnceWith({
      profile: 'alpha',
      patch: expect.objectContaining({ sshHost: '' }),
    });
  });

  it('promotes an override to the shared default and refreshes other mounted Bots', async () => {
    const { oriaCoreRuntime } = installRuntime(
      backendState(),
      { sshHost: 'override' },
      { sshHost: 'shared' }
    );
    await oriaCoreRuntime.saveWorkspaceConfig({ profile: 'beta', patch: { sshHost: '' } });
    oriaCoreRuntime.saveWorkspaceConfig.mockClear();
    render(
      <>
        {card()}
        {card('beta')}
        {card(null)}
      </>
    );
    const override = await screen.findByRole('group', { name: 'override' });
    await waitFor(() => expect(screen.getAllByRole('group', { name: 'shared' })).toHaveLength(2));
    fireEvent.click(within(override).getByRole('button', { name: 'Device settings' }));
    fireEvent.click(button('Set as default for all Bots'));
    expect(await within(dialog()).findByText('Following default')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole('group', { name: 'override' })).toHaveLength(3));
    expect(oriaCoreRuntime.saveWorkspaceConfig.mock.calls).toEqual([
      [{ profile: null, patch: expect.objectContaining({ sshHost: 'override' }) }],
      [{ profile: 'alpha', patch: expect.objectContaining({ sshHost: '' }) }],
    ]);
  });

  it('updates inherited devices when the default profile saves and removes its companion', async () => {
    installRuntime();
    const { result } = renderHook(() => ({
      shared: useBotEnvironment('DEFAULT'),
      specialist: useBotEnvironment('alpha'),
    }));
    await waitFor(() => expect(result.current.specialist.configLoaded).toBe(true));
    const input = { sshHost: 'worker', sshUser: '', sshPort: 22, sshKey: '', remoteVncPort: 5900 };
    await act(async () => expect(await result.current.shared.save(input, null)).toBe(true));
    expect(result.current.shared.bindingMode).toBe('default');
    await waitFor(() => expect(result.current.specialist.bindingMode).toBe('inherited'));
    await act(async () => expect(await result.current.shared.remove()).toBe(true));
    await waitFor(() => expect(result.current.specialist.bindingMode).toBe('none'));
  });

  it('rebinds a matching default without writing an override and preserves explicit SSH routing', async () => {
    const { oriaCoreRuntime } = installRuntime(backendState(), {}, { sshHost: 'worker' });
    const { result } = renderHook(() => useBotEnvironment('alpha'));
    await waitFor(() => expect(result.current.bindingMode).toBe('inherited'));
    const input = { ...result.current.config, sshHost: 'WORKER' };
    await act(async () => expect(await result.current.remove()).toBe(true));
    await act(async () => expect(await result.current.save(input, null)).toBe(true));
    expect(result.current.bindingMode).toBe('inherited');
    expect(result.current.feedback).toBe('saved');
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    await act(async () => expect(await result.current.save(input, true)).toBe(true));
    expect(result.current.bindingMode).toBe('override');
    expect(oriaCoreRuntime.selectTerminalBackend).toHaveBeenCalledExactlyOnceWith({
      profile: 'alpha',
      backend: 'ssh',
    });
  });

  it('wakes the inherited host when the saved hostname differs only in case', async () => {
    const { oriaCoreRuntime, sandbox } = installRuntime(backendState(), {}, { sshHost: 'worker' });
    render(card());
    await openSettings(true);
    change('Host', 'WORKER');
    change(/VNC password/, 'temporary');
    fireEvent.click(button('Save'));
    await waitFor(() =>
      expect(sandbox.companionScreenConnect).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'worker', vncPassword: 'temporary' })
      )
    );
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
  });

  it.each(['missing', 'rejected', 'mismatched'])(
    'keeps the specialist config usable with a %s default response',
    async (failure) => {
      const { oriaCoreRuntime } = installRuntime(backendState(), { sshHost: 'own' });
      const ownRead = oriaCoreRuntime.getWorkspaceConfig.getMockImplementation()!;
      oriaCoreRuntime.getWorkspaceConfig.mockImplementation(async (input) => {
        if (input.profile !== null) return ownRead(input);
        if (failure === 'rejected') throw new Error('Unavailable');
        if (failure === 'mismatched')
          return { profile: 'other', values: { ...workspaceValues(), sshHost: 'unexpected' } };
        return undefined as unknown as WorkspaceConfig;
      });
      const { result } = renderHook(() => useBotEnvironment('alpha'));
      await waitFor(() => expect(result.current.configLoaded).toBe(true));
      expect(result.current.readError).toBeNull();
      expect(result.current.config.sshHost).toBe('own');
      expect(result.current.defaultConfig?.sshHost).toBe('');
    }
  );

  it('saves the WSL device port when binding a discovered SSH alias', async () => {
    const { sandbox, oriaCoreRuntime } = installRuntime();
    sandbox.companionProbeHosts.mockResolvedValue([
      {
        alias: 'lab-wsl',
        host: 'lab-host',
        user: 'me',
        port: 22,
        keyPath: '',
        wslDistro: 'Ubuntu-24.04',
        remoteVncPort: 5901,
        reachable: 'online',
      },
    ]);
    render(card());
    await openSettings();
    fireEvent.click(button('Bind lab-wsl'));
    await waitFor(() =>
      expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledWith({
        profile: 'alpha',
        patch: expect.objectContaining({ sshHost: 'lab-wsl', remoteVncPort: 5901 }),
      })
    );
  });

  it('persists an editable label independently from the SSH destination and falls back when cleared', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    const first = render(card());
    await openSettings(true);
    change('Device alias (optional)', 'Studio monitor');
    fireEvent.click(button('Save'));
    expect(await screen.findByRole('heading', { name: 'Studio monitor' })).toBeTruthy();
    first.unmount();
    render(card());
    expect(await screen.findByRole('heading', { name: 'Studio monitor' })).toBeTruthy();
    await openSettings(true);
    expect(field('Host').value).toBe('worker');
    change('Device alias (optional)', '');
    fireEvent.click(button('Save'));
    expect(await screen.findByRole('heading', { name: 'worker' })).toBeTruthy();
    expect(sandbox.companionScreenConnect).toHaveBeenCalled();
  });

  it('uses unprobed devices from older preloads with honest status and optional routing', async () => {
    const { oriaCoreRuntime, sandbox, ssh } = installRuntime();
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime,
      ssh,
      sandbox: { ...sandbox, companionProbeHosts: undefined },
    });
    render(card());
    await openSettings();
    expect(await screen.findByText('Saved · Reachability unknown')).toBeTruthy();
    expect(screen.queryByText('Online')).toBeNull();
    fireEvent.click(routeSwitch());
    fireEvent.click(button('Bind Build workstation'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(oriaCoreRuntime.selectTerminalBackend).toHaveBeenCalledWith({
      profile: 'alpha',
      backend: 'ssh',
    });
    expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledWith({
      profile: 'alpha',
      patch: {
        deviceAlias: workstation.name,
        sshHost: workstation.host,
        sshUser: workstation.username,
        sshPort: workstation.port,
        sshKey: workstation.keyPath,
        remoteVncPort: 5900,
      },
    });
    expect(sandbox.companionHosts).toHaveBeenCalledOnce();
  });

  it('omits a saved registry alias excluded by the desktop result and retains manual configuration', async () => {
    const { sandbox } = installRuntime();
    sandbox.companionProbeHosts.mockResolvedValue([]);
    render(card());
    await openSettings();
    expect(screen.queryByRole('button', { name: 'Bind Build workstation' })).toBeNull();
    expect(screen.getByText(/No devices found/)).toBeTruthy();
    expect(field('Host')).toBeTruthy();
  });

  it('falls back to the host list after a failed probe and keeps manual entry after both fail', async () => {
    const { sandbox } = installRuntime();
    sandbox.companionProbeHosts.mockRejectedValue(new Error());
    render(card());
    await openSettings();
    expect(button('Bind studio')).toBeTruthy();
    expect(screen.getByText('Saved · Reachability unknown')).toBeTruthy();
    close();
    sandbox.companionHosts.mockRejectedValue(new Error());
    await openSettings();
    expect(screen.getByText(/No devices found/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bind Build workstation' })).toBeNull();
    expect(field('Host').value).toBe('');
  });

  it('preserves saved connections on registry-only legacy clients', async () => {
    const { oriaCoreRuntime, ssh } = installRuntime();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime, ssh });
    render(card());
    await openSettings();
    expect(button('Bind Build workstation')).toBeTruthy();
    expect(screen.getByText('Saved · Reachability unknown')).toBeTruthy();
  });

  it.each(['docker', 'modal'])(
    'preserves the %s route when a host is saved until explicitly switched',
    async (active) => {
      const { oriaCoreRuntime } = installRuntime(backendState(active));
      render(card());
      await openSettings();
      change('Host', 'unsaved');
      close();
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
      await openSettings();
      change('Host', '  worker ');
      change(/SSH user/, ' bot ');
      change('SSH port', '2222');
      change(/key path/, '/keys/work');
      change('Remote VNC port', '5904');
      fireEvent.click(button('Save'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByText('bot@worker:2222')).toBeTruthy();
      expect(oriaCoreRuntime.selectTerminalBackend).not.toHaveBeenCalled();
      await openSettings(true);
      expect(routeSwitch().checked).toBe(false);
      fireEvent.click(routeSwitch());
      fireEvent.click(button('Save'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await openSettings(true);
      expect(routeSwitch().checked).toBe(true);
      fireEvent.click(routeSwitch());
      fireEvent.click(button('Save'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(oriaCoreRuntime.selectTerminalBackend.mock.calls.map(([x]) => x.backend)).toEqual([
        'ssh',
        'local',
      ]);
    }
  );

  it('retains the draft and original route on save failure and reports a saved host if routing subsequently fails', async () => {
    const { oriaCoreRuntime } = installRuntime();
    render(card());
    await openSettings();
    change('Host', 'worker');
    fireEvent.click(routeSwitch());
    oriaCoreRuntime.saveWorkspaceConfig.mockRejectedValueOnce(new Error());
    fireEvent.click(button('Save'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not save/i);
    expect(field('Host').value).toBe('worker');
    expect(oriaCoreRuntime.selectTerminalBackend).not.toHaveBeenCalled();
    await waitFor(() =>
      expect((button('Save') as HTMLButtonElement).matches(':disabled')).toBe(false)
    );
    oriaCoreRuntime.selectTerminalBackend.mockRejectedValueOnce(new Error());
    fireEvent.click(button('Save'));
    expect(await screen.findByText(/saved.*could not be switched/i)).toBeTruthy();
    // The saved host starts an independent connectivity check. Its result may
    // arrive after the route rejection, so observe the settled state.
    expect(await within(group()).findByText('Offline')).toBeTruthy();
    expect(oriaCoreRuntime.selectTerminalBackend).toHaveBeenCalledWith({
      profile: 'alpha',
      backend: 'ssh',
    });
  });

  it('validates the host, optional user, two ports and identity path before persisting', async () => {
    const { oriaCoreRuntime } = installRuntime();
    render(card());
    await openSettings();
    const invalid = async (message: RegExp) => {
      fireEvent.click(button('Save'));
      expect((await screen.findByRole('alert')).textContent).toMatch(message);
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    };
    await invalid(/enter an ssh host/i);
    change('Host', '-bad');
    await invalid(/hostname/i);
    change('Host', 'host');
    change(/SSH user/, '-bad');
    await invalid(/username/i);
    change(/SSH user/, '');
    change('SSH port', '65536');
    await invalid(/port/i);
    change('SSH port', '22');
    change('Remote VNC port', '3.5');
    await invalid(/port/i);
    change('Remote VNC port', '5900');
    change(/key path/, '-----BEGIN PRIVATE KEY-----');
    await invalid(/identity file/i);
  });

  it('rechecks runtime failures and allows independent config editing', async () => {
    const { oriaCoreRuntime } = installRuntime();
    oriaCoreRuntime.getTerminalBackends.mockRejectedValueOnce(new Error());
    render(card());
    expect((await screen.findByRole('alert')).textContent).toMatch(/unavailable/i);
    await openSettings();
    expect(routeSwitch().disabled).toBe(true);
    close();
    fireEvent.click(button('Recheck status'));
    expect(await screen.findByText('/work/alpha')).toBeTruthy();
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
  });

  it('keeps configuration disabled when the runtime is missing and never falls back to the legacy namespace', async () => {
    const { oriaCoreRuntime } = installRuntime();
    vi.stubGlobal('electronAPI', { oriaCore: oriaCoreRuntime });
    render(card());
    expect((await screen.findByRole('alert')).textContent).toMatch(/unavailable/i);
    expect((button('Add device') as HTMLButtonElement).disabled).toBe(true);
    expect(oriaCoreRuntime.getWorkspaceConfig).not.toHaveBeenCalled();
    expect(screen.queryByText('This Computer')).toBeNull();
  });

  it('keeps saved settings accessible when live-screen IPC is missing', async () => {
    const { oriaCoreRuntime } = installRuntime(backendState('docker'), { sshHost: 'worker' });
    vi.stubGlobal('electronAPI', { oriaCoreRuntime });
    render(card());
    fireEvent.click(await screen.findByRole('button', { name: 'Connect companion screen' }));
    expect((await screen.findByRole('dialog')).textContent).toMatch(/Open Oria Desktop/);
    expect(within(group()).getByText('Current terminal backend · Docker')).toBeTruthy();
    expect(group().querySelector('input, select')).toBeNull();
  });

  it('retains the SSH destination if switching back fails and retries partial removal safely', async () => {
    const { oriaCoreRuntime } = installRuntime(backendState('ssh'), {
      sshHost: 'worker',
      sshUser: 'bot',
      sshKey: '/keys/work',
    });
    render(card());
    await openSettings(true);
    oriaCoreRuntime.selectTerminalBackend.mockRejectedValueOnce(new Error());
    fireEvent.click(button('Remove device'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not switch/i);
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    expect(routeSwitch().checked).toBe(true);
    oriaCoreRuntime.saveWorkspaceConfig.mockRejectedValueOnce(new Error());
    await waitFor(() => expect(button('Remove device').matches(':disabled')).toBe(false));
    fireEvent.click(button('Remove device'));
    expect(await screen.findByText(/Terminal switched to local.*Could not remove/i)).toBeTruthy();
    expect(routeSwitch().checked).toBe(false);
    await waitFor(() => expect(button('Remove device').matches(':disabled')).toBe(false));
    fireEvent.click(button('Remove device'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove device' })).toBeNull());
    expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenLastCalledWith({
      profile: 'alpha',
      patch: {
        deviceAlias: '',
        sshHost: '',
        sshUser: '',
        sshPort: 22,
        sshKey: '',
        remoteVncPort: 5900,
      },
    });
    expect(screen.queryByText('Preview paused')).toBeNull();
    expect(oriaCoreRuntime.selectTerminalBackend).toHaveBeenCalledTimes(2);
  });

  it.each(['connected', 'connecting'] as const)(
    'releases only the bound %s screen before removing it, preserves configuration on failure',
    async (state) => {
      const { sandbox, oriaCoreRuntime } = installRuntime(backendState('ssh'), {
        sshHost: 'worker',
        sshUser: 'bot',
        remoteVncPort: 5901,
      });
      const options = {
        host: 'worker',
        user: 'bot',
        port: 22,
        keyPath: undefined,
        remoteVncPort: 5901,
      };
      sandbox.companionScreenStatus.mockResolvedValue(
        state === 'connected' ? { ...running, ...options } : { state: 'connecting', ...options }
      );
      render(card());
      await openSettings(true);
      sandbox.companionScreenDisconnect.mockRejectedValueOnce(new Error('Bridge busy'));
      fireEvent.click(button('Remove device'));
      expect((await screen.findByRole('alert')).textContent).toMatch(/could not disconnect/i);
      expect(oriaCoreRuntime.selectTerminalBackend).not.toHaveBeenCalled();
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
      const release = deferred<CompanionScreenStatus>();
      sandbox.companionScreenDisconnect.mockReturnValueOnce(release.promise);
      fireEvent.click(button('Remove device'));
      expect(sandbox.companionScreenDisconnect).toHaveBeenLastCalledWith(options);
      expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
      await act(async () => release.resolve({ state: 'disconnected' }));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Remove device' })).toBeNull()
      );
      expect(oriaCoreRuntime.selectTerminalBackend).toHaveBeenCalledWith({
        profile: 'alpha',
        backend: 'local',
      });
      expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledOnce();
    }
  );

  it('leaves an unrelated desktop alone and drops the transient password when a device is removed and re-added', async () => {
    const { sandbox } = installRuntime();
    sandbox.companionScreenStatus.mockResolvedValue({ ...running, user: 'someone-else' });
    render(card());
    await openSettings();
    change('Host', 'worker');
    change(/VNC password/, 'old-secret');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openSettings(true);
    fireEvent.click(button('Remove device'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove device' })).toBeNull());
    close();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
    await openSettings();
    change('Host', 'worker');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => {
      fireEvent.click(button('Connect companion screen'));
    });
    expect(sandbox.companionScreenConnect.mock.calls.at(-1)?.[0]).not.toHaveProperty('vncPassword');
  });

  it('connects from the bezel and surfaces the bilingual, copyable Linux setup guide; retry uses a transient password', async () => {
    const { sandbox, oriaCoreRuntime } = installRuntime(backendState(), { sshHost: 'worker' });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), { clipboard: { writeText } })
    );
    const pending = deferred<CompanionScreenStatus>();
    sandbox.companionScreenConnect.mockReturnValueOnce(pending.promise).mockResolvedValue(running);
    render(card('alpha', 'zh'));
    fireEvent.click(await screen.findByRole('button', { name: '连接副主机画面' }));
    expect(await screen.findByText('唤醒中…')).toBeTruthy();
    await act(async () =>
      pending.resolve({
        state: 'needs_vnc_setup',
        host: 'worker',
        remoteOs: 'linux',
        setupGuide: {
          instructions: ['Enable screen sharing.'],
          instructionsZh: ['打开系统屏幕共享。'],
          command: 'systemctl --user status',
        },
      })
    );
    expect(within(dialog()).getByText('开启屏幕共享 · Linux')).toBeTruthy();
    expect(within(dialog()).getByText('打开系统屏幕共享。')).toBeTruthy();
    fireEvent.click(button('复制命令'));
    expect(await screen.findByText('已复制')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('systemctl --user status');
    fireEvent.click(screen.getByText('高级设置'));
    change(/VNC 密码/, 'temporary');
    fireEvent.click(button('已开启，重新连接'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sandbox.companionScreenConnect.mock.calls[1][0]).toMatchObject({
      host: 'worker',
      vncPassword: 'temporary',
    });
    expect(oriaCoreRuntime.saveWorkspaceConfig).not.toHaveBeenCalled();
    await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(1));
    act(() => rfb.create.mock.calls[0][0].dispatchEvent(new Event('connect')));
    expect(screen.getByText('屏幕已连接 · 只读')).toBeTruthy();
    fireEvent.click(button('设备设置'));
    expect(within(dialog()).queryByRole('button', { name: '断开画面' })).toBeNull();
    close();
    fireEvent.click(button('暂停预览'));
    expect(screen.getByText('预览已暂停')).toBeTruthy();
    await waitFor(() => expect(rfb.disconnect).toHaveBeenCalledOnce());
  });

  it('labels an SSH-connected host separately and reconnects after one-click deployment', async () => {
    const { sandbox } = installRuntime(backendState(), {
      sshHost: 'studio',
      sshUser: 'artist',
      sshPort: 2022,
      sshKey: '~/.ssh/studio',
    });
    const endpoint = { host: 'studio', user: 'artist', port: 2022, keyPath: '~/.ssh/studio' };
    const hosts = await sandbox.companionProbeHosts();
    sandbox.companionProbeHosts.mockResolvedValue(
      hosts.map((host) =>
        host.alias === 'studio' ? { ...host, resolvedAddress: '192.0.2.12' } : host
      )
    );
    const needsSetup: CompanionScreenStatus = {
      ...endpoint,
      state: 'needs_vnc_setup',
      remoteOs: 'linux',
      setupGuide: { instructions: [], instructionsZh: [], command: '' },
    };
    sandbox.companionScreenConnect.mockResolvedValue(needsSetup);
    sandbox.bootstrapRemoteVnc
      .mockResolvedValueOnce({ ...needsSetup, bootstrapFailed: true, bootstrapFailure: 'timeout' })
      .mockResolvedValueOnce({ ...running, ...endpoint });
    render(card('alpha', 'zh'));
    fireEvent.click(await screen.findByRole('button', { name: '连接副主机画面' }));
    const activeHeader = (await screen.findByRole('dialog')).querySelector(
      '.bot-env-active-heading'
    )!;
    expect(
      await within(activeHeader as HTMLElement).findByText('artist@192.0.2.12:2022')
    ).toBeTruthy();
    expect(within(group()).getByText('离线')).toBeTruthy();
    expect(within(dialog()).getByText('SSH 已连通，端口 5900 未启动。')).toBeTruthy();

    fireEvent.click(button('一键通过 SSH 部署并唤醒'));
    expect(sandbox.bootstrapRemoteVnc).toHaveBeenLastCalledWith(expect.objectContaining(endpoint));
    expect((await within(dialog()).findByRole('alert')).textContent).toContain('部署超时');
    expect((button('已开启，重新连接') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button('一键通过 SSH 部署并唤醒'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
  });

  it('dismisses the device modal during deployment and cancels from a reopened modal', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    const needsSetup: CompanionScreenStatus = {
      state: 'needs_vnc_setup',
      host: 'worker',
      remoteOs: 'linux',
      setupGuide: { instructions: [], instructionsZh: [], command: '' },
    };
    sandbox.companionScreenConnect.mockResolvedValue(needsSetup);
    const pending = deferred<CompanionScreenStatus>();
    sandbox.bootstrapRemoteVnc.mockReturnValueOnce(pending.promise);
    render(card());
    fireEvent.click(await screen.findByRole('button', { name: 'Connect companion screen' }));
    await screen.findByRole('dialog');
    fireEvent.click(button('Deploy and wake via SSH'));
    expect(within(dialog()).getByText('Deploying the remote screen over SSH…')).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole('button', { name: /^(?:Close|关闭)$/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('Device settings'));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('Device settings'));
    fireEvent.click(dialog().parentElement!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
    fireEvent.click(button('Device settings'));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(sandbox.companionScreenDisconnect).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'worker' })
    );
    await act(async () => pending.resolve(needsSetup));
    expect(within(dialog()).queryByText('Deploying the remote screen over SSH…')).toBeNull();
    expect(within(dialog()).queryByRole('button', { name: 'Deploy and wake via SSH' })).toBeNull();
  });

  it('reopens a pending credentials prompt from the bezel, submits to the original RFB and retries even at the same URL', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenConnect.mockResolvedValue(running);
    render(card());
    fireEvent.click(await screen.findByRole('button', { name: 'Connect companion screen' }));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(1));
    const client = rfb.create.mock.calls[0][0];
    act(() =>
      client.dispatchEvent(
        new CustomEvent('credentialsrequired', { detail: { types: ['username', 'password'] } })
      )
    );
    expect(within(dialog()).getByText('Screen sharing sign-in')).toBeTruthy();
    expect(group().querySelector('input, select')).toBeNull();
    close();
    fireEvent.click(button('Connect companion screen'));
    change('Screen sharing username', 'test');
    change('Screen sharing password', 'secret');
    fireEvent.click(button('Sign in'));
    expect(rfb.sendCredentials).toHaveBeenCalledWith({ username: 'test', password: 'secret' });
    expect(rfb.create).toHaveBeenCalledTimes(1);
    act(() =>
      client.dispatchEvent(
        new CustomEvent('securityfailure', { detail: { reason: 'Too many password attempts' } })
      )
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      'VNC authentication failed. Too many password attempts'
    );
    close();
    fireEvent.click(button('Connect companion screen'));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(2));
    expect(rfb.create.mock.calls[1].slice(2)).toEqual([running.wsUrl, { credentials: {} }]);
    expect(sandbox.companionScreenConnect).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['en', 'Connect companion screen', 'Reconnect', 'Manage devices'],
    ['zh', '连接副主机画面', '重新自动连接', '管理设备'],
  ] as const)(
    'identifies the host and retries automatic credentials from the %s sign-in prompt',
    async (lang, connect, reconnect, manage) => {
      const endpoint = { host: '192.0.2.93', user: 'viewer', port: 22, remoteVncPort: 5900 };
      const { sandbox } = installRuntime(backendState(), {
        sshHost: endpoint.host,
        sshUser: endpoint.user,
        sshPort: endpoint.port,
        deviceAlias: 'Lab desktop',
      });
      sandbox.companionScreenConnect
        .mockResolvedValueOnce({ ...running, ...endpoint, vncPassword: null })
        .mockResolvedValueOnce({ ...running, ...endpoint });
      render(card('alpha', lang));
      fireEvent.click(await screen.findByRole('button', { name: connect }));
      await waitFor(() => expect(rfb.create).toHaveBeenCalledOnce());
      act(() =>
        rfb.create.mock.calls[0][0].dispatchEvent(
          new CustomEvent('credentialsrequired', { detail: { types: ['password'] } })
        )
      );
      expect(within(dialog()).getByText('Lab desktop · viewer@192.0.2.93:22')).toBeTruthy();
      expect(within(dialog()).getByRole('button', { name: manage })).toBeTruthy();
      const release = deferred<CompanionScreenStatus>();
      sandbox.companionScreenDisconnect.mockReturnValueOnce(release.promise);
      fireEvent.click(within(dialog()).getByRole('button', { name: reconnect }));
      expect(sandbox.companionScreenDisconnect).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(endpoint)
      );
      expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
      await act(async () => release.resolve({ state: 'disconnected' }));
      await waitFor(() => expect(rfb.create).toHaveBeenCalledTimes(2));
      expect(rfb.create.mock.calls[1][3]).toEqual({
        credentials: { password: running.vncPassword },
      });
      expect(sandbox.companionScreenConnect.mock.calls[1][0]).not.toHaveProperty('vncPassword');
    }
  );

  it('uses a saved optional password only for its endpoint and never persists it', async () => {
    const { sandbox, oriaCoreRuntime } = installRuntime();
    render(card());
    await openSettings();
    change('Host', 'worker');
    change(/VNC password/, 'ephemeral');
    fireEvent.click(button('Save'));
    const connect = await screen.findByRole('button', { name: 'Connect companion screen' });
    await act(async () => fireEvent.click(connect));
    expect(sandbox.companionScreenConnect.mock.calls[0][0]).toMatchObject({
      host: 'worker',
      vncPassword: 'ephemeral',
    });
    expect(JSON.stringify(oriaCoreRuntime.saveWorkspaceConfig.mock.calls)).not.toContain(
      'ephemeral'
    );
  });

  it('reports screen errors inside the modal and maintains a working local terminal', async () => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenConnect.mockResolvedValue({
      host: 'worker',
      state: 'error',
      message: 'SSH authentication failed.',
    });
    render(card());
    fireEvent.click(await screen.findByRole('button', { name: 'Connect companion screen' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/SSH authentication failed/);
    fireEvent.click(within(dialog()).getByText('Advanced settings'));
    expect(routeSwitch().checked).toBe(false);
    expect(group().querySelector('input, select')).toBeNull();
  });

  it.each([
    [
      'The SSH tunnel closed. Check the companion address and SSH connection.',
      'SSH 隧道已断开，请检查副主机地址、SSH 用户名/端口（可在下方「高级设置」中修改）或密钥认证。',
    ],
    [
      'Tailscale SSH requires a browser approval check. Switch the Tailscale ACL to accept, or connect via sshd on port 8022.',
      'Tailscale SSH 需要在浏览器中确认。请将 Tailscale 访问控制规则改为 accept，或通过 8022 端口连接 sshd。',
    ],
    [
      'SSH connection was refused. Check that sshd is running and the SSH port (22 or 8022) is correct.',
      'SSH 连接被拒绝。请确认 sshd 正在运行，并检查 SSH 端口（22 或 8022）是否正确。',
    ],
    [
      'Could not reach the companion host. Check network or Tailscale connectivity and host address.',
      '无法访问副主机。请检查网络或 Tailscale 连接是否正常，并确认主机地址。',
    ],
    [
      'SSH connection timed out. Check that the companion host is online and reachable.',
      'SSH 连接超时。请确认副主机已在线且网络可达。',
    ],
  ])('localizes the SSH tunnel error in the device modal: %s', async (message, localized) => {
    const { sandbox } = installRuntime(backendState(), { sshHost: 'worker' });
    sandbox.companionScreenConnect.mockResolvedValue({
      host: 'worker',
      state: 'error',
      message,
    });
    render(card('alpha', 'zh'));
    fireEvent.click(await screen.findByRole('button', { name: '连接副主机画面' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(`无法连接副主机画面。 ${localized}`);
    expect(within(dialog()).getByText('连接失败')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: '重试' })).toBeTruthy();
  });

  it('isolates profiles even when an explicit route finishes after the profile changes', async () => {
    const { oriaCoreRuntime } = installRuntime();
    const pending = deferred<Awaited<ReturnType<OriaCoreRuntime['saveWorkspaceConfig']>>>();
    oriaCoreRuntime.saveWorkspaceConfig.mockReturnValueOnce(pending.promise);
    const { rerender } = render(card());
    await openSettings();
    change('Host', 'alpha-host');
    fireEvent.click(routeSwitch());
    fireEvent.click(button('Save'));
    rerender(card('beta'));
    await screen.findByText('/work/alpha');
    await act(async () => pending.resolve({ ok: true, values: workspaceValues() }));
    expect(oriaCoreRuntime.selectTerminalBackend.mock.calls).toEqual([
      [{ profile: 'alpha', backend: 'ssh' }],
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue('alpha-host')).toBeNull();
  });

  it('waits for pending config writes when reopening the same profile and displays IPv6 addresses', async () => {
    const { oriaCoreRuntime } = installRuntime();
    const pending = deferred<Awaited<ReturnType<OriaCoreRuntime['saveWorkspaceConfig']>>>();
    oriaCoreRuntime.saveWorkspaceConfig.mockReturnValueOnce(pending.promise);
    const { unmount } = render(card());
    await openSettings();
    change('Host', '2001:db8::4');
    fireEvent.click(button('Save'));
    unmount();
    render(card());
    expect((button('Add device') as HTMLButtonElement).disabled).toBe(true);
    expect(
      oriaCoreRuntime.getWorkspaceConfig.mock.calls.filter(([input]) => input.profile === 'alpha')
    ).toHaveLength(1);
    const values = { ...workspaceValues(), sshHost: '2001:db8::4' };
    oriaCoreRuntime.getWorkspaceConfig.mockResolvedValueOnce({ profile: 'alpha', values });
    await act(async () => pending.resolve({ ok: true, values }));
    expect(await screen.findByText('[2001:db8::4]:22')).toBeTruthy();
    expect(
      oriaCoreRuntime.getWorkspaceConfig.mock.calls.filter(([input]) => input.profile === 'alpha')
    ).toHaveLength(2);
    expect(oriaCoreRuntime.saveWorkspaceConfig).toHaveBeenCalledOnce();
  });

  it('ignores stale reads and never starts a screen for an old profile', async () => {
    const { oriaCoreRuntime, sandbox } = installRuntime(backendState('docker'));
    const pending = deferred<WorkspaceConfig>();
    oriaCoreRuntime.getWorkspaceConfig.mockImplementation(async ({ profile }) => {
      if (profile === 'alpha') return pending.promise;
      return {
        profile,
        values: {
          ...workspaceValues(),
          ...(profile === 'beta' ? { sshHost: 'beta', remoteVncPort: 5991 } : {}),
        },
      };
    });
    const { rerender } = render(card('alpha'));
    rerender(card('beta'));
    await act(async () =>
      pending.resolve({ profile: 'alpha', values: { ...workspaceValues(), sshHost: 'alpha' } })
    );
    expect(await screen.findByText('beta:22')).toBeTruthy();
    expect(sandbox.companionScreenConnect).not.toHaveBeenCalled();
    await openSettings(true);
    expect(field('Host').value).toBe('beta');
    expect(field('Remote VNC port').value).toBe('5991');
  });
});
