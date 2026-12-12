import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readBotBackendConfig,
  writeBotBackendConfig,
  removeBotBackendProfile,
} from '../../src/modules/bot-shell/model/botBackendConfig';
import { cliBotRuntime, resetCliBotRuntime } from '../../src/modules/bot-shell/model/cliBotRuntime';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  resetCliBotRuntime();
  vi.restoreAllMocks();
});

describe('per-Bot CLI permission posture', () => {
  it('persists explicit full autonomy independently for each Bot and can return to standard', () => {
    expect(
      writeBotBackendConfig('alpha', {
        engine: 'codex-cli',
        cwd: '/home/tester/project',
        permissionMode: 'workspace-write',
        permissionPosture: 'autonomous',
      })
    ).toBe(true);
    expect(readBotBackendConfig('alpha').permissionPosture).toBe('autonomous');
    expect(readBotBackendConfig('beta')).toEqual({ engine: 'oriaCore' });
    expect(
      writeBotBackendConfig('alpha', {
        engine: 'codex-cli',
        cwd: '/home/tester/project',
        permissionMode: 'workspace-write',
      })
    ).toBe(true);
    expect(readBotBackendConfig('alpha').permissionPosture).toBeUndefined();
    writeBotBackendConfig('alpha', { engine: 'claude-code', permissionPosture: 'autonomous' });
    removeBotBackendProfile('alpha');
    expect(readBotBackendConfig('alpha')).toEqual({ engine: 'oriaCore' });
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    expect(readBotBackendConfig('alpha').permissionPosture).toBeUndefined();
  });

  it.each(['codex-cli', 'claude-code'] as const)(
    'forwards the selected %s posture through the CLI bridge',
    async (engine) => {
      const run = vi.fn(async () => ({ ok: true as const, runId: 'run' }));
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        value: { cliAgentBot: { run, cancel: vi.fn(), onEvent: vi.fn(() => vi.fn()) } },
      });
      const backend = {
        engine,
        cwd: '/home/tester/project',
        permissionMode: 'workspace-write' as const,
        permissionPosture: 'autonomous' as const,
      };
      expect(
        await cliBotRuntime.send('cli-bot:alpha', {
          profile: 'alpha',
          text: 'Run this unattended',
          backend,
        })
      ).toBe(true);
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({
          engine,
          permissionPosture: 'autonomous',
          permissionMode: 'workspace-write',
          cwd: backend.cwd,
        })
      );
    }
  );
});
