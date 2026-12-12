import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElectronApi } from '../../electron/preload-api';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';
import { windowRegistryService } from '../../electron/modules/window-registry';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  service: {
    detect: vi.fn(),
    getRoutingPolicy: vi.fn(),
    saveRoutingPolicy: vi.fn(),
    testEngine: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  webContents: { fromId: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    },
  },
}));
vi.mock('../../electron/modules/cli-agent-bot/service', () => ({
  cliAgentBotService: harness.service,
}));

beforeEach(() => {
  vi.clearAllMocks();
  harness.handlers.clear();
  localStorage.clear();
  for (const entry of windowRegistryService.getAll()) {
    windowRegistryService.unregister(entry.id);
  }
});

describe('CLI agent bot preload API', () => {
  it('exposes detection, run outcomes, and cancellation through the registered channels', async () => {
    const statuses = [{ engine: 'codex-cli', available: true, path: '/bin/codex' }];
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(statuses)
      .mockResolvedValueOnce({ ok: true, runId: 'run-1' })
      .mockResolvedValueOnce({ ok: false, error: 'CLI unavailable' })
      .mockResolvedValueOnce({ ok: true });
    const api = createElectronApi({ invoke, on: vi.fn() } as never).cliAgentBot;
    expect(api).toBeDefined();
    const input = {
      engine: 'codex-cli' as const,
      prompt: 'Explain this project',
      sessionKey: 'session-1',
      cwd: '/workspace',
      permissionMode: 'read-only' as const,
    };

    await expect(api.detect()).resolves.toEqual(statuses);
    await expect(api.run(input)).resolves.toEqual({ ok: true, runId: 'run-1' });
    await expect(api.run({ ...input, engine: 'claude-code' })).resolves.toEqual({
      ok: false,
      error: 'CLI unavailable',
    });
    await expect(api.cancel('run-1')).resolves.toEqual({ ok: true });
    expect(invoke.mock.calls).toEqual([
      ['cli-agent-bot:detect'],
      ['cli-agent-bot:run', input],
      ['cli-agent-bot:run', { ...input, engine: 'claude-code' }],
      ['cli-agent-bot:cancel', 'run-1'],
    ]);
  });

  it('exposes the routing policy and bounded version probe channels', async () => {
    const invoke = vi.fn();
    const api = createElectronApi({ invoke, on: vi.fn() } as never).cliAgentBot;
    const policy = {} as Parameters<typeof api.saveRoutingPolicy>[0];
    const probe = { engine: 'claude-code', customBinaryPath: '/opt/engine' } as const;

    await api.getRoutingPolicy();
    await api.saveRoutingPolicy(policy);
    await api.testEngine(probe);

    expect(invoke.mock.calls).toEqual([
      ['cli-agent:get-routing-policy'],
      ['cli-agent:save-routing-policy', policy],
      ['cli-agent:test-engine', probe],
    ]);
  });

  it('hides the Electron event and unsubscribes only the exact subscribed listener', () => {
    const ipcRenderer = Object.assign(new EventEmitter(), { invoke: vi.fn() });
    const api = createElectronApi(ipcRenderer as never).cliAgentBot;
    expect(api).toBeDefined();
    const first = vi.fn();
    const second = vi.fn();
    const unrelated = vi.fn();
    ipcRenderer.on('cli-agent-bot:event', unrelated);
    const unsubscribeFirst = api.onEvent(first);
    const unsubscribeSecond = api.onEvent(second);
    const event = {
      runId: 'run-1',
      sessionKey: 'session-1',
      engine: 'codex-cli',
      type: 'delta',
      text: 'Hello',
    };
    const electronEvent = { sender: { privileged: true } };
    ipcRenderer.emit('cli-agent-bot:event', electronEvent, event);

    expect(first).toHaveBeenCalledExactlyOnceWith(event);
    expect(second).toHaveBeenCalledExactlyOnceWith(event);
    unsubscribeFirst();
    unsubscribeFirst();
    ipcRenderer.emit('cli-agent-bot:event', electronEvent, { ...event, type: 'done' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(unrelated).toHaveBeenCalledTimes(2);
    unsubscribeSecond();
    expect(ipcRenderer.listeners('cli-agent-bot:event')).toEqual([unrelated]);
  });
});

describe('CLI agent bot main IPC ownership boundary', () => {
  function mainSender(id: number) {
    windowRegistryService.register(`main-${id}`, id, 'main');
    return { id, isDestroyed: () => false, send: vi.fn() };
  }

  async function register() {
    const { registerCliAgentBotIpc } = await import('../../electron/modules/cli-agent-bot/ipc');
    registerCliAgentBotIpc();
  }

  it('returns binary detection from the main-process service', async () => {
    await register();
    const statuses = [{ engine: 'codex-cli', available: false }];
    harness.service.detect.mockResolvedValue(statuses);
    await expect(harness.handlers.get('cli-agent-bot:detect')!({})).resolves.toEqual(statuses);
    expect(harness.service.detect).toHaveBeenCalledWith();
  });

  it('restricts routing settings and custom executable probes to the main window', async () => {
    await register();
    const getRoutingPolicy = harness.handlers.get('cli-agent:get-routing-policy')!;
    const saveRoutingPolicy = harness.handlers.get('cli-agent:save-routing-policy')!;
    const testEngine = harness.handlers.get('cli-agent:test-engine')!;
    const policy = { routingEnabled: false };
    const probe = { engine: 'claude-code', customBinaryPath: '/tmp/engine' };
    await expect(getRoutingPolicy({})).rejects.toThrow('Main window access required.');
    await expect(saveRoutingPolicy({}, policy)).rejects.toThrow('Main window access required.');
    await expect(testEngine({}, probe)).resolves.toMatchObject({ ok: false });
    expect(harness.service.getRoutingPolicy).not.toHaveBeenCalled();
    expect(harness.service.saveRoutingPolicy).not.toHaveBeenCalled();
    expect(harness.service.testEngine).not.toHaveBeenCalled();

    const event = { sender: mainSender(41) };
    await getRoutingPolicy(event);
    await saveRoutingPolicy(event, policy);
    await testEngine(event, probe);
    expect(harness.service.getRoutingPolicy).toHaveBeenCalledWith();
    expect(harness.service.saveRoutingPolicy).toHaveBeenCalledWith(policy);
    expect(harness.service.testEngine).toHaveBeenCalledWith(probe);
  });

  it('takes run ownership from event.sender despite renderer supplied owner fields', async () => {
    await register();
    const sender = mainSender(17);
    const input = {
      engine: 'codex-cli',
      prompt: 'Hello',
      sessionKey: 's1',
      senderId: 999,
      ownerId: 999,
    };
    harness.service.run.mockResolvedValue({ ok: true, runId: 'run-1' });

    await expect(
      harness.handlers.get('cli-agent-bot:run')!({ sender }, input, 999)
    ).resolves.toEqual({ ok: true, runId: 'run-1' });
    expect(harness.service.run).toHaveBeenCalledExactlyOnceWith(input, sender);
  });

  it('takes cancellation ownership from event.sender.id', async () => {
    await register();
    const sender = mainSender(42);
    harness.service.cancel.mockReturnValue({ ok: true });

    await expect(
      harness.handlers.get('cli-agent-bot:cancel')!({ sender }, 'run-1', 999)
    ).resolves.toEqual({ ok: true });
    expect(harness.service.cancel).toHaveBeenCalledExactlyOnceWith('run-1', 42);
  });

  it('passes malformed run input to the service validation boundary unchanged', async () => {
    await register();
    const sender = mainSender(12);
    harness.service.run.mockResolvedValue({ ok: false, error: 'Invalid input' });

    await expect(harness.handlers.get('cli-agent-bot:run')!({ sender }, null)).resolves.toEqual({
      ok: false,
      error: 'Invalid input',
    });
    expect(harness.service.run).toHaveBeenCalledExactlyOnceWith(null, sender);
  });

  const unauthorizedSenders = [
    ['quick window', { sender: { id: 21, isDestroyed: () => false } }],
    ['thread window', { sender: { id: 22, isDestroyed: () => false } }],
    ['browser contents', { sender: { id: 23, isDestroyed: () => false } }],
    ['unregistered renderer', { sender: { id: 24, isDestroyed: () => false } }],
    ['destroyed main window', { sender: { id: 17, isDestroyed: () => true } }],
    ['missing sender', {}],
    ['missing sender id', { sender: { isDestroyed: () => false } }],
  ] as const;

  it.each(unauthorizedSenders)(
    'rejects execution from a %s before reaching the service',
    async (_, event) => {
      await register();
      mainSender(17);
      windowRegistryService.register('quick', 21, 'quick', 's1');
      windowRegistryService.register('thread', 22, 'thread', 's1');
      harness.service.run.mockResolvedValue({ ok: true, runId: 'unauthorized-run' });
      const input = {
        engine: 'codex-cli',
        prompt: 'Hello',
        sessionKey: 's1',
        senderId: 17,
        ownerId: 17,
      };

      await expect(harness.handlers.get('cli-agent-bot:run')!(event, input, 17)).resolves.toEqual({
        ok: false,
        error: 'Main window access required.',
      });
      expect(harness.service.run).not.toHaveBeenCalled();
    }
  );

  it.each(unauthorizedSenders)(
    'rejects cancellation from a %s before reaching the service',
    async (_, event) => {
      await register();
      mainSender(17);
      windowRegistryService.register('quick', 21, 'quick', 's1');
      windowRegistryService.register('thread', 22, 'thread', 's1');
      harness.service.cancel.mockReturnValue({ ok: true });

      await expect(
        harness.handlers.get('cli-agent-bot:cancel')!(event, 'run-1', 17)
      ).resolves.toEqual({ ok: false });
      expect(harness.service.cancel).not.toHaveBeenCalled();
    }
  );
});

describe('CLI agent bot browser mock', () => {
  it('reports both CLIs unavailable and rejects execution without emitting fake output', async () => {
    const api = createMockApi(readState()).cliAgentBot;
    expect(api).toBeDefined();
    const listener = vi.fn();
    const unsubscribe = api!.onEvent(listener);

    await expect(api!.detect()).resolves.toEqual([
      { engine: 'codex-cli', available: false },
      { engine: 'claude-code', available: false },
    ]);
    await expect(
      api!.run({ engine: 'codex-cli', prompt: 'Hello', sessionKey: 's1' })
    ).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/desktop|browser/i) });
    await expect(api!.cancel('unknown-run')).resolves.toEqual({ ok: false });
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });
});
