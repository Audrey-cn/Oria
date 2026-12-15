import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotTaskLedgerService,
  resolveBotExecutionTarget,
  type BotTaskRecord,
} from '../../electron/modules/bot-task-ledger';
import {
  BotTaskOutcomeBadges,
  botTaskExecutionTargetLabel,
} from '../../src/modules/bot-shell/components/BotTaskDeliveryCard';

describe('task execution target', () => {
  let rootDir: string;
  let n = 0;
  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'exec-target-'));
  });
  afterEach(async () => {
    cleanup();
    await rm(rootDir, { recursive: true, force: true });
  });
  const service = () =>
    new BotTaskLedgerService({ rootDir, createId: () => `task-${++n}`, random: () => 0.5 });

  it('captures the target when the task starts running, alias only', async () => {
    const ledger = service();
    const task = await ledger.createTask({ botId: 'bot:ops', backend: 'oriaCore', prompt: 'go' });
    expect(task.executionTarget).toBeUndefined();
    const running = await ledger.transitionTask(task.id, 'running', {
      executionTarget: { backend: 'ssh', hostAlias: 'SV-host' },
    });
    expect(running.executionTarget).toEqual({ backend: 'ssh', hostAlias: 'SV-host' });
  });

  it.each(['alice@10.0.0.5', '10.0.0.5', '/home/me/.ssh/id_ed25519', 'fe80::1', 'two words'])(
    'drops an unsafe host alias %s',
    async (hostAlias) => {
      const ledger = service();
      const task = await ledger.createTask({ botId: 'a', backend: 'oriaCore', prompt: 'go' });
      const running = await ledger.transitionTask(task.id, 'running', {
        executionTarget: { backend: 'ssh', hostAlias },
      });
      expect(running.executionTarget).toEqual({ backend: 'ssh' });
    }
  );

  it('loads tasks stored before the field existed', async () => {
    const first = service();
    const task = await first.createTask({ botId: 'a', backend: 'oriaCore', prompt: 'old' });
    const reopened = service();
    const loaded = await reopened.getTask(task.id);
    expect(loaded?.executionTarget).toBeUndefined();
    const running = await reopened.transitionTask(task.id, 'running');
    expect(running.executionTarget).toBeUndefined();
  });

  it('resolves local, ssh alias and falls back safely', async () => {
    const source = (active: string, values: Record<string, string>, fallback = {}) => ({
      getTerminalBackends: vi.fn(async () => ({ active })),
      getOriaCoreWorkspaceConfig: vi.fn(async (_o: number, input: { profile: string | null }) => ({
        values: input.profile === null ? { ...fallback } : values,
      })),
    });
    expect(
      await resolveBotExecutionTarget(source('local', {}), {
        botId: 'bot:ops',
        backend: 'oriaCore',
      })
    ).toEqual({ backend: 'local' });
    expect(
      await resolveBotExecutionTarget(undefined, { botId: 'x', backend: 'claude-code' })
    ).toEqual({ backend: 'local' });
    expect(
      await resolveBotExecutionTarget(source('ssh', { sshHost: 'sv1', deviceAlias: 'SV-host' }), {
        botId: 'bot:ops',
        backend: 'oriaCore',
      })
    ).toEqual({ backend: 'ssh', hostAlias: 'SV-host' });
    // An address with no alias never leaks.
    expect(
      await resolveBotExecutionTarget(source('ssh', { sshHost: '100.64.0.7' }), {
        botId: 'ops',
        backend: 'oriaCore',
      })
    ).toEqual({ backend: 'ssh' });
    // Inherits the default Bot's host alias when its own is empty.
    expect(
      await resolveBotExecutionTarget(source('ssh', {}, { deviceAlias: 'Default-Mac' }), {
        botId: 'ops',
        backend: 'oriaCore',
      })
    ).toEqual({ backend: 'ssh', hostAlias: 'Default-Mac' });
  });

  it('shows a chip for ssh tasks only', () => {
    expect(botTaskExecutionTargetLabel({}, 'zh')).toBeUndefined();
    expect(
      botTaskExecutionTargetLabel({ executionTarget: { backend: 'local' } }, 'en')
    ).toBeUndefined();
    expect(
      botTaskExecutionTargetLabel(
        { executionTarget: { backend: 'ssh', hostAlias: 'SV-host' } },
        'zh'
      )
    ).toBe('在 SV-host 上运行');
    expect(
      botTaskExecutionTargetLabel(
        { executionTarget: { backend: 'ssh', hostAlias: 'SV-host' } },
        'en'
      )
    ).toBe('Runs on SV-host');
    const task = {
      id: 't',
      status: 'running',
      tier: 'short',
      backend: 'oriaCore',
      executionTarget: { backend: 'ssh', hostAlias: 'SV-host' },
      approvals: [],
    } as unknown as BotTaskRecord;
    render(<BotTaskOutcomeBadges task={task} language="zh" hideVerification />);
    expect(screen.getByText('在 SV-host 上运行')).toBeTruthy();
  });
});
