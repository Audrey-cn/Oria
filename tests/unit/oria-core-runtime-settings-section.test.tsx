import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useConfirmStore } from '../../src/shared/ui/GlobalConfirmDialog';
import { RuntimeSettingsSection } from '../../src/widgets/settings-shell/ui/RuntimeSettingsSection';

const terminalState = {
  profile: null,
  active: 'local',
  backends: [
    {
      name: 'local',
      label: 'Local shell',
      description: 'Run directly on this computer.',
      active: true,
      status: 'ready' as const,
      detail: '',
    },
    {
      name: 'docker',
      label: 'Docker',
      description: 'Run inside a container.',
      active: false,
      status: 'needs_setup' as const,
      detail: 'Install Docker first.',
    },
  ],
};

const advancedValues = {
  toolOutputMaxBytes: 50_000,
  toolOutputMaxLines: 2000,
  toolOutputMaxLineLength: 2000,
  agentMaxTurns: 500,
  agentApiMaxRetries: 3,
  delegationModel: '',
  delegationProvider: '',
  delegationMaxIterations: 50,
  delegationMaxConcurrentChildren: 3,
  delegationChildTimeoutSeconds: 0,
  delegationReasoningEffort: '',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

function buttonsByName(renderer: RenderedTree, name: string): HostNode[] {
  return renderer.root.findAllByType('button').filter((node) => renderedText(node) === name);
}

function buttonByName(renderer: RenderedTree, name: string): HostNode {
  const button = buttonsByName(renderer, name)[0];
  if (!button) throw new Error(`Missing button named ${name}`);
  return button;
}

function runtimeApi(overrides: Record<string, unknown> = {}) {
  return {
    getTerminalBackends: vi.fn(async () => terminalState),
    selectTerminalBackend: vi.fn(async () => ({ ok: true })),
    getAdvancedConfig: vi.fn(async () => ({ profile: null, values: advancedValues })),
    saveAdvancedConfig: vi.fn(async ({ patch }: { patch: Record<string, unknown> }) => ({
      profile: null,
      values: { ...advancedValues, ...patch },
    })),
    restartOriaCoreGateway: vi.fn(async () => ({ ok: true, name: 'gateway-restart', pid: 42 })),
    getHubActionStatus: vi.fn(async () => ({
      name: 'gateway-restart',
      running: false,
      exitCode: 0,
      pid: 42,
      lines: [],
    })),
    getStatus: vi.fn(async () => ({ state: 'ready', version: '0.20.0', commit: 'fixture' })),
    onStatus: vi.fn(() => () => undefined),
    ...overrides,
  };
}

async function renderRuntime(api = runtimeApi()): Promise<RenderedTree> {
  vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(<RuntimeSettingsSection language="en" />);
  });
  if (!renderer) throw new Error('renderer not created');
  return renderer;
}

describe('RuntimeSettingsSection', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    if (useConfirmStore.getState().state) useConfirmStore.getState().resolveConfirm(false);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders a fail-closed unavailable state without the Hermes bridge', () => {
    vi.stubGlobal('window', { electronAPI: undefined });

    const html = renderToStaticMarkup(<RuntimeSettingsSection language="en" />);

    expect(html).toContain('Oria Core runtime is unavailable.');
  });

  it('shows terminal environments and gateway actions without loading engine knobs', async () => {
    const api = runtimeApi();
    renderer = await renderRuntime(api);
    const more = renderer.root.findByProps({ 'data-more-terminal-environments': true });
    expect(more.props.open).toBeFalsy();
    expect(renderedText(more)).toContain('Install Docker first.');
    expect(more.findAllByType('button')).toHaveLength(0);
    expect(renderedText(renderer.root)).toContain('Terminal execution environment');
    expect(renderedText(renderer.root)).not.toContain('Run guardrails & concurrency');
    expect(renderer.root.findAllByProps({ 'data-advanced-runtime-parameters': true })).toHaveLength(
      0
    );
    expect(api.getAdvancedConfig).not.toHaveBeenCalled();
    const restart = renderer.root
      .findAllByProps({ 'data-settings-dangerous-action': 'restart-oria-core-gateway' })
      .find((node) => node.type === 'button')!;
    expect(restart.props.className).toContain('text-[color:var(--oria-red)]');
    expect(restart.props.className).toContain('bg-danger/10');
  });

  it('labels the agent SSH terminal separately from host management and sanitizes runtime descriptions', async () => {
    renderer = await renderRuntime(
      runtimeApi({
        getTerminalBackends: vi.fn(async () => ({
          ...terminalState,
          backends: [
            ...terminalState.backends,
            {
              ...terminalState.backends[1],
              name: 'ssh',
              label: 'SSH',
              description: 'Configured by Hermes Core',
            },
          ],
        })),
      })
    );
    const text = renderedText(renderer.root);
    expect(text).toContain('Agent remote terminal backend (SSH)');
    expect(text).toContain('Configured by Oria Core');
    expect(text).not.toContain('Hermes');
  });

  it('selects one terminal backend and reloads terminal state exactly once', async () => {
    const selectTerminalBackend = vi.fn(async () => ({ ok: true }));
    const getTerminalBackends = vi.fn(async () => terminalState);
    getTerminalBackends.mockResolvedValue({
      ...terminalState,
      backends: terminalState.backends.map((backend) => ({ ...backend, status: 'ready' as const })),
    });
    renderer = await renderRuntime(runtimeApi({ selectTerminalBackend, getTerminalBackends }));

    await act(async () => buttonByName(renderer!, 'Select').props.onClick());

    expect(selectTerminalBackend).toHaveBeenCalledTimes(1);
    expect(selectTerminalBackend).toHaveBeenCalledWith({ profile: null, backend: 'docker' });
    expect(getTerminalBackends).toHaveBeenCalledTimes(2);
    expect(buttonByName(renderer, 'Active').props.disabled).toBe(true);
  });

  it('keeps non-ready environments collapsed and gives setup guidance when none are ready', async () => {
    renderer = await renderRuntime(
      runtimeApi({
        getTerminalBackends: vi.fn(async () => ({
          ...terminalState,
          backends: terminalState.backends.map((backend) => ({
            ...backend,
            active: false,
            status: 'unavailable',
          })),
        })),
      })
    );
    expect(renderedText(renderer.root)).toContain('No environments are ready.');
    const disclosure = renderer.root.findByProps({ 'data-more-terminal-environments': true });
    expect(disclosure.props.open).toBeFalsy();
    expect(disclosure.findAllByType('button')).toHaveLength(0);
    expect(renderedText(disclosure)).toContain('Unavailable');
  });

  it('keeps ready terminal rows on refresh failure and recovers on retry', async () => {
    const getTerminalBackends = vi
      .fn()
      .mockResolvedValueOnce(terminalState)
      .mockRejectedValueOnce(new Error('terminal refresh failed'))
      .mockResolvedValueOnce(terminalState);
    renderer = await renderRuntime(runtimeApi({ getTerminalBackends }));

    await act(async () => buttonByName(renderer!, 'Refresh').props.onClick());
    expect(getTerminalBackends).toHaveBeenCalledTimes(2);
    expect(renderer.root.findAllByProps({ 'data-terminal-backend': 'local' })).toHaveLength(1);
    expect(renderer.root.findAll((node) => node.props.role === 'alert')).toHaveLength(1);

    await act(async () => buttonByName(renderer!, 'Refresh').props.onClick());
    expect(getTerminalBackends).toHaveBeenCalledTimes(3);
    expect(renderer.root.findAll((node) => node.props.role === 'alert')).toHaveLength(0);
  });

  it('shows an initial load error and switches to the empty state on retry', async () => {
    const getTerminalBackends = vi
      .fn()
      .mockRejectedValueOnce(new Error('initial terminal failure'))
      .mockResolvedValueOnce({ profile: null, active: null, backends: [] });
    renderer = await renderRuntime(runtimeApi({ getTerminalBackends }));

    expect(renderer.root.findAllByProps({ 'data-terminal-backend': 'local' })).toHaveLength(0);
    expect(renderer.root.findAll((node) => node.props.role === 'alert')).toHaveLength(1);
    expect(buttonsByName(renderer, 'Refresh')).toHaveLength(1);
    await act(async () => buttonByName(renderer!, 'Refresh').props.onClick());
    expect(getTerminalBackends).toHaveBeenCalledTimes(2);
    expect(renderedText(renderer.root)).toContain('No terminal environments are available.');
    expect(renderer.root.findAll((node) => node.props.role === 'alert')).toHaveLength(0);
  });

  it('cancels or confirms gateway restart through the shared destructive path and polls once per tick', async () => {
    vi.useFakeTimers();
    const restartOriaCoreGateway = vi.fn(async () => ({
      ok: true,
      name: 'gateway-restart',
      pid: 42,
    }));
    const getHubActionStatus = vi
      .fn()
      .mockResolvedValueOnce({
        name: 'gateway-restart',
        running: true,
        exitCode: null,
        pid: 42,
        lines: ['starting'],
      })
      .mockResolvedValueOnce({
        name: 'gateway-restart',
        running: false,
        exitCode: 0,
        pid: 42,
        lines: ['done'],
      });
    renderer = await renderRuntime(runtimeApi({ restartOriaCoreGateway, getHubActionStatus }));
    const restart = () =>
      renderer!.root
        .findAllByProps({ 'data-settings-dangerous-action': 'restart-oria-core-gateway' })
        .find((node) => node.type === 'button')!;

    act(() => restart().props.onClick());
    await act(async () => Promise.resolve());
    expect(useConfirmStore.getState().state).toMatchObject({ danger: true });
    expect(restartOriaCoreGateway).not.toHaveBeenCalled();
    await act(async () => useConfirmStore.getState().resolveConfirm(false));
    expect(restartOriaCoreGateway).not.toHaveBeenCalled();

    act(() => restart().props.onClick());
    await act(async () => Promise.resolve());
    await act(async () => useConfirmStore.getState().resolveConfirm(true));
    expect(restartOriaCoreGateway).toHaveBeenCalledTimes(1);
    expect(restart().props.disabled).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(getHubActionStatus).toHaveBeenCalledTimes(1);
    expect(getHubActionStatus).toHaveBeenLastCalledWith({
      profile: null,
      name: 'gateway-restart',
      lines: 20,
    });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(getHubActionStatus).toHaveBeenCalledTimes(2);
    expect(renderer.root.findByProps({ 'data-gateway-status': 'complete' })).toBeTruthy();
    expect(restart().props.disabled).toBe(false);
  });

  it('does not resume an in-flight gateway poll after unmount', async () => {
    vi.useFakeTimers();
    const pendingStatus = deferred<{
      name: string;
      running: boolean;
      exitCode: null;
      pid: number;
      lines: string[];
    }>();
    const getHubActionStatus = vi.fn(() => pendingStatus.promise);
    let runningReads = 0;
    renderer = await renderRuntime(runtimeApi({ getHubActionStatus }));

    const restart = renderer.root
      .findAllByProps({ 'data-settings-dangerous-action': 'restart-oria-core-gateway' })
      .find((node) => node.type === 'button')!;
    act(() => restart.props.onClick());
    await act(async () => Promise.resolve());
    await act(async () => useConfirmStore.getState().resolveConfirm(true));
    act(() => vi.advanceTimersByTime(500));
    expect(getHubActionStatus).toHaveBeenCalledTimes(1);
    act(() => renderer!.unmount());
    renderer = undefined;
    await act(async () => {
      pendingStatus.resolve({
        name: 'gateway-restart',
        get running() {
          runningReads += 1;
          return true;
        },
        exitCode: null,
        pid: 42,
        lines: ['still running'],
      });
      await Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(runningReads).toBe(0);
    expect(getHubActionStatus).toHaveBeenCalledTimes(1);
  });

  it('clears a pending gateway poll timer on unmount', async () => {
    vi.useFakeTimers();
    const getHubActionStatus = vi.fn();
    renderer = await renderRuntime(runtimeApi({ getHubActionStatus }));

    const restart = renderer.root
      .findAllByProps({ 'data-settings-dangerous-action': 'restart-oria-core-gateway' })
      .find((node) => node.type === 'button')!;
    act(() => restart.props.onClick());
    await act(async () => Promise.resolve());
    await act(async () => useConfirmStore.getState().resolveConfirm(true));
    act(() => renderer!.unmount());
    renderer = undefined;
    await vi.advanceTimersByTimeAsync(500);

    expect(getHubActionStatus).not.toHaveBeenCalled();
  });

  it('shows the stopped banner and starts the gateway through the initialization IPC', async () => {
    const startGateway = vi.fn(async () => ({ ok: true }));
    const initializationApi = {
      status: vi.fn(async () => ({
        initialized: true,
        busy: false,
        sourceAvailable: true,
        backups: [],
      })),
      initialize: vi.fn(),
      setBackupPinned: vi.fn(),
      startGateway,
    };
    const api = runtimeApi({
      getStatus: vi.fn(async () => ({
        state: 'stopped',
        version: '0.20.0',
        commit: 'fixture',
        stopReason: 'restore-failed',
      })),
    });
    vi.stubGlobal('window', {
      electronAPI: { oriaCore: api, oriaCoreInitialization: initializationApi },
    });
    await act(async () => {
      renderer = create(<RuntimeSettingsSection language="en" />);
    });

    const text = renderedText(renderer.root);
    expect(text).toContain('Oria Core gateway is stopped.');
    expect(text).toContain('Restore failed');
    expect(text).toContain('Start Oria Core');
    expect(text).toContain('Restore a different backup');
    expect(text).not.toMatch(/[぀-ヿ㐀-鿿]/);
    expect(
      renderer.root.findAllByProps({ 'data-oria-core-settings-stopped-banner': true })
    ).toHaveLength(1);

    // Start runs the gateway start IPC — never the REST sidecar restart.
    const start = renderer.root.findByProps({ 'data-oria-core-start-gateway': true });
    await act(async () => {
      await start.props.onClick();
    });
    expect(startGateway).toHaveBeenCalledOnce();
    expect(api.restartOriaCoreGateway).not.toHaveBeenCalled();
  });

  it('shows the stopped status without the restore-failed reason for a user stop', async () => {
    const api = runtimeApi({
      getStatus: vi.fn(async () => ({
        state: 'stopped',
        version: '0.20.0',
        commit: 'fixture',
        stopReason: 'user',
      })),
    });
    const initializationApi = {
      status: vi.fn(async () => ({ initialized: true, busy: false, backups: [] })),
      initialize: vi.fn(),
      setBackupPinned: vi.fn(),
      startGateway: vi.fn(async () => ({ ok: true })),
    };
    vi.stubGlobal('window', {
      electronAPI: { oriaCore: api, oriaCoreInitialization: initializationApi },
    });
    await act(async () => {
      renderer = create(<RuntimeSettingsSection language="en" />);
    });

    const text = renderedText(renderer.root);
    expect(text).toContain('Oria Core gateway is stopped.');
    expect(text).toContain('Start Oria Core');
    expect(text).not.toContain('Restore failed');
  });

  it('localizes terminal execution and gateway controls', async () => {
    const api = runtimeApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    await act(async () => {
      renderer = create(<RuntimeSettingsSection language="zh" />);
    });

    const text = renderedText(renderer.root);
    expect(text).toContain('终端执行环境');
    expect(text).not.toContain('工具结果限制');
    expect(text).not.toContain('运行保护与并发');
    expect(text).not.toContain('单次任务防死循环步数上限');
    expect(text).not.toContain('最多同时运行的子任务数');
    expect(text).not.toContain('高级运行参数');
    expect(text).toContain('网关');
    expect(text).not.toContain('运行与执行');
    expect(text).not.toContain('工具集');
  });
});
