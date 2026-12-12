import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userData: '',
  workspaceRoot: '',
  executeApprovedCommand: vi.fn(),
  sendAgentMessage: vi.fn(),
  getModelSettings: vi.fn(),
  acquireStartupLease: vi.fn(),
  releaseLease: vi.fn(),
  permissionGrants: [] as Array<Record<string, unknown>>,
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/modules/command-executor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/modules/command-executor')>();
  return { ...actual, restrictedNodeStdinAvailable: () => true };
});

vi.mock('../../electron/shared/safe-command', () => ({
  validateSafeCommand: () => ({ valid: true }),
}));

vi.mock('../../electron/modules/automations/approved-execution', () => ({
  executeApprovedAutomationCommand: (...args: unknown[]) => mocks.executeApprovedCommand(...args),
}));

vi.mock('../../electron/modules/agent-bridge', () => ({
  agentBridgeService: {
    sendMessage: (...args: unknown[]) => mocks.sendAgentMessage(...args),
    sendAutomationMessage: (...args: unknown[]) => mocks.sendAgentMessage(...args),
  },
  subscribeAgentRunEvents: () => () => undefined,
}));

vi.mock('../../electron/modules/inbox/service', () => ({
  subscribeInboxStatusChange: () => () => undefined,
  recordAutomationRunInboxItem: vi.fn(),
}));

vi.mock('../../electron/modules/model-settings', () => ({
  modelSettingsService: { get: (...args: unknown[]) => mocks.getModelSettings(...args) },
}));

vi.mock('../../electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({
    acquireStartupLease: (...args: unknown[]) => mocks.acquireStartupLease(...args),
  }),
}));

vi.mock('../../electron/modules/tool-registry', () => ({
  toolRegistryService: {
    getRunMode: () => ({
      runMode: 'free',
      policyVersion: 'newcc-permission-v1',
      profile: {
        version: 'newcc-permission-v1',
        runMode: 'free',
        source: 'interactive',
        environment: 'local',
        allowRecoverableWithoutPrompt: true,
        requireApprovalForEffects: false,
        smartReviewEnabled: false,
        requireDurableGrantForUnattended: false,
      },
    }),
    createPermissionGrant: vi.fn(async (grant: Record<string, unknown>) => {
      mocks.permissionGrants.push(grant);
      return grant;
    }),
    listPermissionGrants: vi.fn(async () => [...mocks.permissionGrants]),
    revokePermissionGrant: vi.fn(async (id: string) => {
      const index = mocks.permissionGrants.findIndex((grant) => grant.id === id);
      if (index < 0) return null;
      const revoked = {
        ...mocks.permissionGrants[index],
        revokedAt:
          (mocks.permissionGrants[index]?.revokedAt as string | undefined) ??
          new Date().toISOString(),
      };
      mocks.permissionGrants[index] = revoked;
      return revoked;
    }),
    requestApprovalForExecution: vi.fn(async () => ({
      approved: true,
      reason: 'allowlist',
      outcome: 'allowed',
      authorizedExecution: {},
      authorizationClaims: {
        requestId: 'request-agent-launch',
        toolCallId: 'tool-agent-launch',
        runId: 'run-agent-launch',
        normalizedRuleKey: 'risk.effectful-action',
        policyFingerprint: 'policy',
        requestFingerprint: 'request',
      },
    })),
    consumeAuthorizedExecution: vi.fn(() => ({})),
    consumeVerifiedExecution: vi.fn(() => true),
  },
}));

vi.mock('chokidar', () => ({
  watch: () => ({ on: vi.fn(), close: vi.fn() }),
}));

import {
  automationService,
  recoverStaleAutomationRuns,
} from '../../electron/modules/automations/service';
import { subscribeAppProtocolInvalidations } from '../../electron/shared/app-protocol-signals';
import type {
  AutomationRegistry,
  AutomationUnattendedCapability,
} from '../../electron/modules/automations/types';

function readRegistry(): AutomationRegistry {
  return JSON.parse(
    readFileSync(join(mocks.userData, 'automations.json'), 'utf8')
  ) as AutomationRegistry;
}

async function addAutomation(agentPrompt?: string) {
  return automationService.add({
    name: 'Granted automation',
    command: writeGrantableEntry('granted.mjs'),
    agentPrompt,
    schedule: 'interval',
    intervalMinutes: 5,
  });
}

function writeGrantableEntry(name: string, source = "console.log('granted')\n"): string {
  const path = join(mocks.workspaceRoot, name);
  mkdirSync(mocks.workspaceRoot, { recursive: true });
  writeFileSync(path, source, 'utf8');
  return `node "${path}"`;
}

async function grant(
  automationId: string,
  capability: AutomationUnattendedCapability,
  overrides: Partial<{
    expiresAt: string;
  }> = {}
) {
  const expiresAt = overrides.expiresAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const preview = await automationService.previewUnattended({
    automationId,
    capability,
    sessionId: 'session-1',
    expiresAt,
  });
  return automationService.grantUnattended({ previewId: preview.previewId, expiresAt });
}

async function grantAndEnable(
  automationId: string,
  capability: AutomationUnattendedCapability,
  overrides: Parameters<typeof grant>[2] = {}
) {
  const created = await grant(automationId, capability, overrides);
  const enabled = await automationService.setEnabled(automationId, true);
  expect(enabled.enabled).toBe(true);
  return created;
}

describe('durable unattended automation grants', () => {
  beforeEach(() => {
    mocks.userData = mkdtempSync(join(tmpdir(), 'newcc-automation-grant-'));
    mocks.workspaceRoot = join(mocks.userData, 'workspace');
    mkdirSync(mocks.workspaceRoot, { recursive: true });
    vi.clearAllMocks();
    mocks.permissionGrants.length = 0;
    mocks.executeApprovedCommand.mockResolvedValue({
      stdout: 'granted output',
      stderr: '',
      exitCode: 0,
    });
    mocks.sendAgentMessage.mockResolvedValue({ content: 'configured model result' });
    mocks.getModelSettings.mockResolvedValue({
      modelProvider: 'openai',
      modelName: 'gpt-5.6',
      modelIntelligence: 'high',
      modelSpeed: 'fast',
      modelThinkingMode: 'on',
    });
    mocks.acquireStartupLease.mockImplementation(async (sessionId: string) => ({
      workspace: {
        sessionId,
        projectId: 'project-1',
        workspaceKind: 'project',
        workspaceRoot: mocks.workspaceRoot,
      },
      release: mocks.releaseLease,
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(mocks.userData, { recursive: true, force: true });
  });

  it('starts with no implicit grants and exposes explicit grant management', async () => {
    const registry = await automationService.list();

    expect(registry.unattendedGrants).toEqual([]);
    expect(automationService.grantUnattended).toBeTypeOf('function');
    expect(automationService.revokeUnattended).toBeTypeOf('function');
  });

  it('creates scheduled and event-triggered definitions disabled without a matching grant', async () => {
    const scheduledShell = await automationService.add({
      name: 'Scheduled shell',
      command: 'echo scheduled',
      schedule: 'interval',
      intervalMinutes: 5,
      enabled: true,
    });
    const scheduledAgent = await automationService.add({
      name: 'Scheduled agent',
      command: 'echo agent',
      agentPrompt: 'Inspect the project.',
      schedule: 'cron',
      cronExpression: '* * * * *',
      enabled: true,
    });
    const eventShell = await automationService.add({
      name: 'Event shell',
      command: 'echo event',
      schedule: 'manual',
      triggers: [{ kind: 'session-end' }],
      enabled: true,
    });

    expect(scheduledShell.enabled).toBe(false);
    expect(scheduledAgent.enabled).toBe(false);
    expect(eventShell.enabled).toBe(false);
  });

  it('keeps non-manual updates disabled until an exact effect grant is active', async () => {
    const automation = await automationService.add({
      name: 'Manual shell',
      command: writeGrantableEntry('update.mjs'),
      schedule: 'manual',
      enabled: true,
    });

    const scheduled = await automationService.update({
      id: automation.id,
      schedule: 'interval',
      intervalMinutes: 5,
      enabled: true,
    });
    expect(scheduled.enabled).toBe(false);

    await grant(automation.id, 'shell');
    expect((await automationService.list()).automations[0].enabled).toBe(false);
    expect((await automationService.setEnabled(automation.id, true)).enabled).toBe(true);

    const changedCapability = await automationService.update({
      id: automation.id,
      command: 'echo changed',
    });
    expect(changedCapability.enabled).toBe(false);
  });

  it('does not enable a non-manual definition before grant and does not auto-enable on grant', async () => {
    const automation = await addAutomation();

    expect(automation.enabled).toBe(false);
    expect((await automationService.setEnabled(automation.id, true)).enabled).toBe(false);

    await grant(automation.id, 'shell');
    expect((await automationService.list()).automations[0].enabled).toBe(false);
    expect((await automationService.setEnabled(automation.id, true)).enabled).toBe(true);
  });

  it('persists a project- and capability-scoped grant without renderer authority fields', async () => {
    const automation = await addAutomation();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const created = await grant(automation.id, 'shell', {
      expiresAt,
    });

    expect(created).toMatchObject({
      automationId: automation.id,
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
      capability: 'shell',
      expiresAt,
    });
    expect(created.revokedAt).toBeUndefined();
    expect(readRegistry().unattendedGrants).toEqual([]);
    expect(mocks.permissionGrants).toEqual([
      expect.objectContaining({ id: created.id, scope: 'unattended' }),
    ]);
  });

  it('requires expiry and rejects grants longer than 30 days', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T00:00:00.000Z'));
    const automation = await addAutomation();
    const base = {
      automationId: automation.id,
      capability: 'shell' as const,
      sessionId: 'session-1',
    };

    await expect(
      automationService.previewUnattended(
        base as Parameters<typeof automationService.previewUnattended>[0]
      )
    ).rejects.toThrow(/expiration is required/i);
    await expect(
      automationService.previewUnattended({
        ...base,
        expiresAt: '2026-09-02T00:00:00.000Z',
      })
    ).rejects.toThrow(/30 days/i);
  });

  it('executes scheduled shell only after revalidating its canonical project workspace', async () => {
    const automation = await addAutomation();
    await grantAndEnable(automation.id, 'shell');
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();

    const result = await automationService.run(automation.id, 'schedule');
    const durableRunId = result.runHistory?.[0]?.id;

    expect(result.status).toBe('success');
    expect(durableRunId).toBeTruthy();
    expect(mocks.acquireStartupLease).toHaveBeenCalledWith('session-1');
    expect(mocks.executeApprovedCommand).toHaveBeenCalledWith(
      'node --permission -',
      expect.objectContaining({
        sessionId: 'session-1',
        workspaceRoot: mocks.workspaceRoot,
        projectId: 'project-1',
        automationId: automation.id,
        runId: durableRunId,
        trustedCommandStdin: expect.any(Object),
      }),
      'schedule'
    );
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the persisted project no longer resolves to the granted workspace', async () => {
    const automation = await addAutomation();
    await grantAndEnable(automation.id, 'shell');
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();
    mocks.acquireStartupLease.mockResolvedValueOnce({
      workspace: {
        sessionId: 'session-1',
        projectId: 'project-1',
        workspaceKind: 'project',
        workspaceRoot: '/canonical/other',
      },
      release: mocks.releaseLease,
    });

    await automationService.run(automation.id, 'event');

    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      status: 'error',
      errorCode: 'automation_unattended_workspace_mismatch',
    });
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
  });

  it('revalidates and executes a granted recovery attempt', async () => {
    const automation = await automationService.add({
      name: 'Recoverable grant',
      command: writeGrantableEntry('recovery.mjs'),
      schedule: 'interval',
      intervalMinutes: 5,
      recoveryPolicy: 'retry-safe',
    });
    await grantAndEnable(automation.id, 'shell');
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();
    const registry = readRegistry();
    const item = registry.automations[0];
    item.status = 'running';
    item.runHistory = [
      {
        id: 'interrupted-run',
        attempt: 1,
        source: 'schedule',
        recoveryPolicy: 'retry-safe',
        startedAt: '2026-08-01T00:00:00.000Z',
        status: 'running',
      },
    ];
    writeFileSync(
      join(mocks.userData, 'automations.json'),
      JSON.stringify(registry, null, 2),
      'utf8'
    );

    recoverStaleAutomationRuns();
    await automationService.tick();
    const recoveryRunId = readRegistry().automations[0].runHistory?.[0]?.id;

    expect(recoveryRunId).toBeTruthy();
    expect(recoveryRunId).not.toBe('interrupted-run');
    expect(mocks.executeApprovedCommand).toHaveBeenCalledWith(
      'node --permission -',
      expect.objectContaining({
        sessionId: 'session-1',
        workspaceRoot: mocks.workspaceRoot,
        projectId: 'project-1',
        automationId: automation.id,
        runId: recoveryRunId,
        trustedCommandStdin: expect.any(Object),
      }),
      'recovery'
    );
    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      attempt: 2,
      source: 'recovery',
      status: 'success',
    });
  });

  it('does not execute an expired grant', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T00:00:00.000Z'));
    const automation = await addAutomation();
    await grantAndEnable(automation.id, 'shell', {
      expiresAt: '2026-08-02T00:01:00.000Z',
    });
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();
    vi.setSystemTime(new Date('2026-08-02T00:02:00.000Z'));

    await automationService.run(automation.id, 'schedule');

    expect(mocks.acquireStartupLease).not.toHaveBeenCalled();
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      status: 'error',
      errorCode: 'automation_needs_authorization',
    });
  });

  it('treats a legacy or tampered grant without expiry as inactive', async () => {
    const automation = await addAutomation();
    const registry = readRegistry();
    registry.unattendedGrants = [
      {
        id: 'legacy-indefinite',
        automationId: automation.id,
        sessionId: 'session-1',
        projectId: 'project-1',
        workspaceRoot: mocks.workspaceRoot,
        capability: 'shell',
        grantedAt: new Date().toISOString(),
      } as unknown as NonNullable<AutomationRegistry['unattendedGrants']>[number],
    ];
    registry.automations[0].enabled = true;
    writeFileSync(
      join(mocks.userData, 'automations.json'),
      JSON.stringify(registry, null, 2),
      'utf8'
    );

    await automationService.run(automation.id, 'schedule');

    expect(mocks.acquireStartupLease).not.toHaveBeenCalled();
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
  });

  it('revokes future unattended execution durably', async () => {
    const automation = await addAutomation();
    const created = await grantAndEnable(automation.id, 'shell');

    const revoked = await automationService.revokeUnattended(created.id, {
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
    });
    const audit = await automationService.listUnattendedGrants({
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
    });

    expect(revoked.revokedAt).toBeTruthy();
    expect(readRegistry().unattendedGrants).toEqual([]);
    expect(mocks.permissionGrants[0]?.revokedAt).toBe(revoked.revokedAt);
    expect(readRegistry().automations[0].enabled).toBe(false);
    expect(audit).toEqual([revoked]);
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
  });

  it('creates an exact Agent-prompt launch grant without granting shell effects', async () => {
    const automation = await addAutomation('Inspect the project.');
    const created = await grant(automation.id, 'agent-prompt');

    expect((await automationService.list()).automations[0].enabled).toBe(false);
    expect(created).toMatchObject({
      surfaces: ['subagent'],
      targetKeys: [
        'tool:automation_subagent_prompt',
        `resource:automation:${automation.id}`,
        expect.stringMatching(/^resource:agent-prompt:[a-f0-9]{64}$/),
      ],
    });
    expect(created.targetKeys).not.toContain('tool:run_commands');
    expect(mocks.executeApprovedCommand).not.toHaveBeenCalled();
    expect(mocks.sendAgentMessage).not.toHaveBeenCalled();
  });

  it('rejects cross-scope revocation and keeps same-scope revocation idempotent', async () => {
    const automation = await addAutomation();
    const created = await grant(automation.id, 'shell');

    await expect(
      automationService.revokeUnattended(created.id, {
        projectId: 'project-2',
        workspaceRoot: '/canonical/other',
      })
    ).rejects.toThrow(/does not belong/i);
    const first = await automationService.revokeUnattended(created.id, {
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
    });
    const second = await automationService.revokeUnattended(created.id, {
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
    });

    expect(second).toEqual(first);
  });

  it('launches the exact Agent prompt with a trusted automation owner', async () => {
    const automation = await addAutomation('Inspect the project.');
    await grantAndEnable(automation.id, 'agent-prompt');
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();

    const result = await automationService.run(automation.id, 'event');
    const durableRunId = result.runHistory?.[0]?.id;

    expect(mocks.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        message: 'Inspect the project.',
        modelProvider: 'openai',
        modelName: 'gpt-5.6',
      }),
      { projectId: 'project-1', automationId: automation.id, runId: durableRunId }
    );
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
  });

  it('releases the workspace lease and records a Tool Registry execution failure', async () => {
    const automation = await addAutomation();
    await grantAndEnable(automation.id, 'shell');
    mocks.acquireStartupLease.mockClear();
    mocks.releaseLease.mockClear();
    mocks.executeApprovedCommand.mockRejectedValueOnce(new Error('Tool Registry unavailable'));

    const result = await automationService.run(automation.id, 'schedule');

    expect(result).toMatchObject({
      status: 'error',
      lastError: 'Tool Registry unavailable',
      lastErrorCode: 'automation_execution_failed',
    });
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
  });

  it('invalidates capability state when a grant is created or revoked', async () => {
    const automation = await addAutomation();
    const invalidations: unknown[] = [];
    const unsubscribe = subscribeAppProtocolInvalidations((event) => invalidations.push(event));

    const created = await grant(automation.id, 'shell');
    await automationService.revokeUnattended(created.id, {
      projectId: 'project-1',
      workspaceRoot: mocks.workspaceRoot,
    });
    unsubscribe();

    expect(invalidations).toEqual([
      { kind: 'capability-state', source: 'automations' },
      { kind: 'capability-state', source: 'automations' },
    ]);
  });
});
