import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/command-executor/service', () => ({
  commandExecutorService: {
    executeCommand: vi.fn(),
    cancelCommand: vi.fn(),
    getCommandStatus: vi.fn(),
    listActiveCommands: vi.fn(() => []),
    updateConfig: vi.fn(),
    getConfig: vi.fn(() => ({})),
  },
}));

describe('command executor IPC boundary', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
  });

  it('rejects renderer command execution without calling the command service', async () => {
    const { registerCommandExecutorIpc } = await import('@electron/modules/command-executor/ipc');
    const { commandExecutorService } = await import('@electron/modules/command-executor/service');

    registerCommandExecutorIpc();
    const execute = handlers.get('command-executor:execute');

    expect(execute).toBeDefined();
    const result = await execute?.({}, 'echo should-not-run', process.cwd(), {});

    expect(commandExecutorService.executeCommand).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: 'failed',
      exitCode: null,
      stderr: expect.stringContaining('not available from the renderer'),
    });
  });

  it('rejects renderer command executor config changes', async () => {
    const { registerCommandExecutorIpc } = await import('@electron/modules/command-executor/ipc');
    const { commandExecutorService } = await import('@electron/modules/command-executor/service');

    registerCommandExecutorIpc();
    const updateConfig = handlers.get('command-executor:update-config');

    expect(updateConfig).toBeDefined();
    const result = await updateConfig?.({}, { allowedCommands: [] });

    expect(commandExecutorService.updateConfig).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      error: 'Command executor configuration is not available from the renderer.',
    });
  });
});
