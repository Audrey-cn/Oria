import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotProfileSettingsPanel } from '../../src/modules/bot-shell/components/BotProfileSettingsPanel';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import {
  completeBotTaskLeaseIfActive,
  formatRemainingLease,
  getBotPermissionPolicy,
  grantBotFullAccessLease,
  revokeBotFullAccessLease,
  setBotBasePermissionPosture,
} from '../../src/modules/bot-shell/model/botPermissionPolicy';
import { writeBotBackendConfig } from '../../src/shared/lib/botBackendStorage';

import {
  bindBotPermissionSession,
  completeBotPermissionSession,
  forgetBotPermissionSession,
} from '../../src/modules/bot-shell/model/botPermissionRuntime';
import { cliBotRuntime, resetCliBotRuntime } from '../../src/modules/bot-shell/model/cliBotRuntime';
import type { CliAgentBotApi, CliAgentEvent } from '../../src/types/electron-api-features';

const botKey = 'profile:alpha';
const storageKey = 'oria:bot-permission-policy:v1';

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  revokeBotFullAccessLease(botKey);
  localStorage.clear();
  vi.useRealTimers();
});

describe('Bot permission policy', () => {
  it('defaults to autonomous and persists supervised independently for each Bot', () => {
    expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'autonomous', lease: null });
    setBotBasePermissionPosture(botKey, 'supervised');
    expect(getBotPermissionPolicy(botKey).posture).toBe('supervised');
    expect(getBotPermissionPolicy('profile:beta').posture).toBe('autonomous');
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey]).toEqual({
      posture: 'supervised',
      lease: null,
    });
  });

  it.each([
    ['15m', 900_000],
    ['1h', 3_600_000],
    ['4h', 14_400_000],
  ] as const)(
    'prunes a %s lease at its deadline and retains the latest base posture',
    (preset, ms) => {
      const start = Date.now();
      grantBotFullAccessLease(botKey, preset);
      setBotBasePermissionPosture(botKey, 'supervised');
      expect(getBotPermissionPolicy(botKey).lease).toEqual({ mode: 'ttl', expiresAt: start + ms });
      completeBotTaskLeaseIfActive(botKey);
      expect(getBotPermissionPolicy(botKey).lease).not.toBeNull();
      vi.setSystemTime(start + ms - 1);
      expect(getBotPermissionPolicy(botKey).lease).not.toBeNull();
      vi.setSystemTime(start + ms);
      expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'supervised', lease: null });
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey].lease).toBeNull();
    }
  );

  it('clears a task lease when its Bot completes a turn', () => {
    const now = Date.now();
    grantBotFullAccessLease(botKey, 'until-task-end');
    completeBotTaskLeaseIfActive('profile:beta');
    const { lease } = getBotPermissionPolicy(botKey);
    expect(lease).toEqual({ mode: 'until-task-end', grantedAt: now });
    expect(formatRemainingLease(lease!, now, 'en')).toBe('Full · this task');
    completeBotTaskLeaseIfActive(botKey);
    expect(getBotPermissionPolicy(botKey).lease).toBeNull();
  });

  it('revokes a TTL lease immediately', () => {
    grantBotFullAccessLease(botKey, '4h');
    revokeBotFullAccessLease(botKey);
    expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'autonomous', lease: null });
  });
});

function controller() {
  return {
    selectedBot: {
      id: botKey,
      kind: 'direct',
      displayName: 'Alpha',
      profile: 'alpha',
      subtitle: '',
      updatedAt: null,
      running: false,
      linkedSessionCount: 0,
      linkedRoutineCount: 0,
    },
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
    updateBotAppearance: vi.fn(),
    setBotModel: vi.fn(),
  } as unknown as BotShellController;
}

it.each(['oriaCore', 'codex-cli', 'claude-code'] as const)(
  'offers only two permission levels for %s and clears legacy leases on either change',
  (engine) => {
    writeBotBackendConfig('alpha', { engine, cwd: '/work/alpha' });
    const activeSessionId = engine === 'oriaCore' ? 'alpha-session' : 'cli-bot:profile:alpha';
    grantBotFullAccessLease(botKey, '1h');
    render(
      <BotProfileSettingsPanel language="en" controller={{ ...controller(), activeSessionId }} />
    );
    const selector = screen.getByRole('button', { name: 'Permissions' });
    expect(selector).toHaveTextContent('Autonomous (Default)');
    fireEvent.click(selector);
    const section = within(screen.getByRole('dialog', { name: 'Permissions' }));
    expect(section.getAllByRole('radio')).toHaveLength(2);
    expect(section.getAllByRole('button')).toEqual([
      section.getByRole('button', { name: 'Close' }),
    ]);
    expect(getBotPermissionPolicy(botKey).lease?.mode).toBe('ttl');

    fireEvent.click(section.getByRole('radio', { name: 'Supervised' }));
    expect(selector).toHaveTextContent('Supervised');
    expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'supervised', lease: null });

    act(() => grantBotFullAccessLease(botKey, 'until-task-end'));
    expect(getBotPermissionPolicy(botKey).lease?.mode).toBe('until-task-end');
    fireEvent.click(section.getByRole('radio', { name: 'Autonomous (Default)' }));
    expect(selector).toHaveTextContent('Autonomous (Default)');
    expect(getBotPermissionPolicy(botKey)).toEqual({ posture: 'autonomous', lease: null });
  }
);

it('expires a legacy lease without a user action and retains the selected permission level', () => {
  setBotBasePermissionPosture(botKey, 'supervised');
  grantBotFullAccessLease(botKey, '15m');
  render(<BotProfileSettingsPanel language="zh" controller={controller()} />);
  const selector = screen.getByRole('button', { name: '权限级别' });
  expect(selector).toHaveTextContent('逐步审批');
  expect(screen.queryByRole('button', { name: '立即收回' })).toBeNull();
  act(() => vi.advanceTimersByTime(899_999));
  expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey].lease.mode).toBe('ttl');
  act(() => vi.advanceTimersByTime(1));
  // Read storage directly so a policy getter cannot prune an expired lease on our behalf.
  expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')[botKey]).toEqual({
    posture: 'supervised',
    lease: null,
  });
  expect(selector).toHaveTextContent('逐步审批');
});

describe('Oria Core session permissions', () => {
  afterEach(() => forgetBotPermissionSession());

  it('sends lease changes to the bound session and restores its supervised policy at turn end', async () => {
    const bridge = {
      setPermissionMode: vi
        .fn<ElectronAPI['oriaCoreRuntime']['setPermissionMode']>()
        .mockResolvedValue({ currentModeId: 'default', availableModes: [] }),
    };
    setBotBasePermissionPosture(botKey, 'supervised');
    await bindBotPermissionSession(botKey, 'alpha-session', bridge, 'alpha-submission');
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.setPermissionMode).toHaveBeenLastCalledWith({
      sessionId: 'alpha-session',
      modeId: 'default',
      executionPolicy: 'strict',
    });
    grantBotFullAccessLease(botKey, 'until-task-end');
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.setPermissionMode).toHaveBeenLastCalledWith({
      sessionId: 'alpha-session',
      modeId: 'default',
      executionPolicy: 'strict',
      botLease: { mode: 'until-task-end', grantedAt: Date.now() },
      botSubmissionId: 'alpha-submission',
    });
    completeBotPermissionSession('unrelated-session');
    completeBotPermissionSession('alpha-session', 'stale-submission');
    expect(getBotPermissionPolicy(botKey).lease).not.toBeNull();
    completeBotPermissionSession('alpha-session');
    await vi.advanceTimersByTimeAsync(0);
    expect(getBotPermissionPolicy(botKey).lease).toBeNull();
    expect(bridge.setPermissionMode).toHaveBeenLastCalledWith({
      sessionId: 'alpha-session',
      modeId: 'default',
      executionPolicy: 'strict',
    });
  });

  it('serializes a revoke behind an in-flight grant and applies the newer base posture', async () => {
    let finishGrant!: () => void;
    const bridge = {
      setPermissionMode: vi
        .fn<ElectronAPI['oriaCoreRuntime']['setPermissionMode']>()
        .mockImplementation(async ({ botLease, modeId }) => {
          if (botLease)
            await new Promise<void>((resolve) => {
              finishGrant = resolve;
            });
          return { currentModeId: modeId, availableModes: [] };
        }),
    };
    grantBotFullAccessLease(botKey, '15m');
    const binding = bindBotPermissionSession(botKey, 'alpha-session', bridge, 'alpha-submission');
    await vi.advanceTimersByTimeAsync(0);
    setBotBasePermissionPosture(botKey, 'supervised');
    revokeBotFullAccessLease(botKey);
    expect(bridge.setPermissionMode).toHaveBeenCalledTimes(1);
    finishGrant();
    await binding;
    expect(bridge.setPermissionMode).toHaveBeenCalledTimes(2);
    expect(bridge.setPermissionMode).toHaveBeenLastCalledWith({
      sessionId: 'alpha-session',
      modeId: 'default',
      executionPolicy: 'strict',
    });
  });
});

describe('CLI Bot conversation permissions', () => {
  const sessionKey = 'cli-bot:profile:alpha';
  const backend = {
    engine: 'codex-cli',
    cwd: '/work/alpha',
    permissionMode: 'workspace-write',
    permissionPosture: 'autonomous',
  } as const;
  let receive: (event: CliAgentEvent) => void;
  const run = vi.fn<CliAgentBotApi['run']>();
  const cancel = vi.fn<CliAgentBotApi['cancel']>();
  const send = () =>
    cliBotRuntime.send(sessionKey, { profile: 'alpha', text: 'Check', backend, botKey });

  beforeEach(() => {
    run.mockResolvedValue({ ok: true, runId: 'cli-run' });
    cancel.mockResolvedValue({ ok: true });
    vi.stubGlobal('electronAPI', {
      cliAgentBot: {
        run,
        cancel,
        onEvent: (listener: typeof receive) => {
          receive = listener;
          return () => {};
        },
      },
    });
  });
  afterEach(() => {
    resetCliBotRuntime();
    run.mockReset();
    cancel.mockReset();
    vi.unstubAllGlobals();
  });

  it('cancels a leased process on revoke and starts the next run with the base scope', async () => {
    setBotBasePermissionPosture(botKey, 'supervised');
    grantBotFullAccessLease(botKey, '15m');
    expect(await send()).toBe(true);
    expect(run.mock.lastCall?.[0]).toMatchObject({
      permissionLease: { mode: 'ttl', expiresAt: Date.now() + 900_000 },
    });
    revokeBotFullAccessLease(botKey);
    expect(cancel).toHaveBeenCalledWith('cli-run');
    receive({ sessionKey, engine: backend.engine, runId: 'cli-run', type: 'done' });
    expect(await send()).toBe(true);
    expect(run.mock.lastCall?.[0]).toMatchObject({ permissionMode: 'read-only' });
    expect(run.mock.lastCall?.[0]).not.toHaveProperty('permissionLease');
    expect(run.mock.lastCall?.[0]).not.toHaveProperty('permissionPosture');
  });

  it('keeps an unused task lease when an earlier CLI process completes', async () => {
    expect(await send()).toBe(true);
    grantBotFullAccessLease(botKey, 'until-task-end');
    receive({ sessionKey, engine: backend.engine, runId: 'cli-run', type: 'done' });
    expect(getBotPermissionPolicy(botKey).lease?.mode).toBe('until-task-end');
    expect(await send()).toBe(true);
    expect(run.mock.lastCall?.[0].permissionLease?.mode).toBe('until-task-end');
  });

  it('restores workspace scope after the leased turn finishes without cancelling a completed run', async () => {
    grantBotFullAccessLease(botKey, 'until-task-end');
    expect(await send()).toBe(true);
    receive({ sessionKey, engine: backend.engine, runId: 'cli-run', type: 'done' });
    expect(getBotPermissionPolicy(botKey).lease).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
    expect(await send()).toBe(true);
    expect(run.mock.lastCall?.[0]).toMatchObject({ permissionMode: 'workspace-write' });
    expect(run.mock.lastCall?.[0]).not.toHaveProperty('permissionLease');
  });
});
