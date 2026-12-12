import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userData: '',
  runSafeCommand: vi.fn(),
  sendAgentMessage: vi.fn(),
  recordAutomationRunInboxItem: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/shared/safe-command', () => ({
  validateSafeCommand: () => ({ valid: true }),
  runSafeCommand: (...args: unknown[]) => mocks.runSafeCommand(...args),
}));

vi.mock('../../electron/modules/automations/approved-execution', () => ({
  executeApprovedAutomationCommand: (...args: unknown[]) => mocks.runSafeCommand(...args),
}));

vi.mock('../../electron/modules/agent-bridge', () => ({
  agentBridgeService: {
    sendMessage: (...args: unknown[]) => mocks.sendAgentMessage(...args),
    sendAutomationMessage: (...args: unknown[]) => mocks.sendAgentMessage(...args),
  },
  subscribeAgentRunEvents: () => () => undefined,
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
    listPermissionGrants: vi.fn(async () => []),
    createPermissionGrant: vi.fn(),
    revokePermissionGrant: vi.fn(),
    requestApprovalForExecution: vi.fn(),
    consumeAuthorizedExecution: vi.fn(),
    consumeVerifiedExecution: vi.fn(),
  },
}));

vi.mock('../../electron/modules/inbox/service', () => ({
  subscribeInboxStatusChange: () => () => undefined,
  recordAutomationRunInboxItem: (...args: unknown[]) => mocks.recordAutomationRunInboxItem(...args),
}));

vi.mock('chokidar', () => ({
  watch: () => ({ on: vi.fn(), close: vi.fn() }),
}));

import {
  automationService,
  dispatchAutomationEvent,
  recoverStaleAutomationRuns,
} from '../../electron/modules/automations/service';
import type { AutomationItem, AutomationRegistry } from '../../electron/modules/automations/types';

function registryFile(): string {
  return join(mocks.userData, 'automations.json');
}

function readRegistry(): AutomationRegistry {
  return JSON.parse(readFileSync(registryFile(), 'utf8')) as AutomationRegistry;
}

function writeRegistry(registry: AutomationRegistry): void {
  writeFileSync(registryFile(), JSON.stringify(registry, null, 2), 'utf8');
}

async function addAutomation(
  overrides: Partial<
    Pick<
      AutomationItem,
      | 'agentPrompt'
      | 'recoveryPolicy'
      | 'schedule'
      | 'intervalMinutes'
      | 'modelProvider'
      | 'modelName'
      | 'modelIntelligence'
      | 'modelSpeed'
      | 'modelThinkingMode'
    >
  > = {}
): Promise<AutomationItem> {
  return automationService.add({
    name: 'Durable automation',
    command: 'echo ok',
    agentPrompt: overrides.agentPrompt,
    schedule: overrides.schedule ?? 'manual',
    intervalMinutes: overrides.intervalMinutes,
    recoveryPolicy: overrides.recoveryPolicy,
    modelProvider: overrides.modelProvider,
    modelName: overrides.modelName,
    modelIntelligence: overrides.modelIntelligence,
    modelSpeed: overrides.modelSpeed,
    modelThinkingMode: overrides.modelThinkingMode,
  });
}

function seedStaleRun(item: AutomationItem): string {
  const runId = 'stable-run-1';
  item.status = 'running';
  item.runHistory = [
    {
      id: runId,
      attempt: 1,
      source: 'schedule',
      recoveryPolicy: item.recoveryPolicy ?? 'needs-review',
      startedAt: '2026-07-28T00:00:00.000Z',
      status: 'running',
    },
  ];
  writeRegistry({ automations: [item] });
  return runId;
}

function deferredCommandResult() {
  let resolve!: (value: { stdout: string; stderr: string; exitCode: number }) => void;
  const promise = new Promise<{ stdout: string; stderr: string; exitCode: number }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const manualContext = {
  sessionId: 'session-1',
  workspaceRoot: '/workspace',
};

describe('durable automation recovery', () => {
  beforeEach(() => {
    mocks.userData = mkdtempSync(join(tmpdir(), 'newcc-automation-recovery-'));
    mocks.runSafeCommand.mockReset();
    mocks.sendAgentMessage.mockReset();
    mocks.recordAutomationRunInboxItem.mockReset();
  });

  afterEach(() => {
    rmSync(mocks.userData, { recursive: true, force: true });
  });

  it('fails closed before unattended shell side effects', async () => {
    const item = await addAutomation();

    await automationService.run(item.id, 'schedule');

    const recovered = readRegistry().automations[0];
    expect(recovered.runHistory?.[0]).toMatchObject({
      attempt: 1,
      source: 'schedule',
      status: 'error',
      errorCode: 'automation_needs_authorization',
    });
    expect(mocks.runSafeCommand).not.toHaveBeenCalled();
  });

  it('moves default non-idempotent work to needs-review without a second execution', async () => {
    const item = await addAutomation();
    seedStaleRun(item);

    recoverStaleAutomationRuns();
    await automationService.tick();

    const recovered = readRegistry().automations[0];
    expect(recovered.status).toBe('needs-review');
    expect(recovered.runHistory).toHaveLength(1);
    expect(mocks.runSafeCommand).not.toHaveBeenCalled();
  });

  it('schedules exactly one attempt 2 for explicitly retry-safe work', async () => {
    const item = await addAutomation({ recoveryPolicy: 'retry-safe' });
    const interruptedId = seedStaleRun(item);

    recoverStaleAutomationRuns();

    const recovered = readRegistry().automations[0];
    expect(recovered.runHistory).toHaveLength(2);
    expect(recovered.runHistory?.[0]).toMatchObject({
      attempt: 2,
      source: 'recovery',
      recoveryPolicy: 'retry-safe',
      status: 'pending',
    });
    expect(recovered.runHistory?.[1]).toMatchObject({
      id: interruptedId,
      attempt: 1,
      status: 'interrupted',
    });
  });

  it('does not duplicate a retry attempt when the same registry is recovered twice', async () => {
    const item = await addAutomation({ recoveryPolicy: 'retry-safe' });
    seedStaleRun(item);

    recoverStaleAutomationRuns();
    recoverStaleAutomationRuns();

    const history = readRegistry().automations[0].runHistory ?? [];
    expect(history.filter((run) => run.attempt === 2)).toHaveLength(1);
  });

  it('fails a queued retry attempt closed without treating retry-safe as consent', async () => {
    const item = await addAutomation({ recoveryPolicy: 'retry-safe' });
    seedStaleRun(item);
    recoverStaleAutomationRuns();
    const retryId = readRegistry().automations[0].runHistory?.[0].id;
    await automationService.tick();
    await automationService.tick();

    expect(mocks.runSafeCommand).not.toHaveBeenCalled();
    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      id: retryId,
      attempt: 2,
      source: 'recovery',
      status: 'error',
      errorCode: 'automation_needs_authorization',
    });
  });

  it('records event-triggered shell runs as denied without executing them', async () => {
    const item = await addAutomation();
    item.triggers = [{ kind: 'session-end' }];
    writeRegistry({ automations: [item] });
    await dispatchAutomationEvent({ kind: 'session-end', sessionId: 'session-1' });

    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      attempt: 1,
      source: 'event',
      status: 'error',
      errorCode: 'automation_needs_authorization',
    });
    expect(mocks.runSafeCommand).not.toHaveBeenCalled();
  });

  it('fails closed and durably records unattended Agent automation attempts', async () => {
    const item = await addAutomation({ agentPrompt: 'Inspect the workspace.' });

    await automationService.run(item.id, 'schedule');

    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      attempt: 1,
      source: 'schedule',
      status: 'error',
      errorCode: 'automation_needs_authorization',
    });
    expect(mocks.sendAgentMessage).not.toHaveBeenCalled();
  });

  it('still sends manual Agent automation prompts to the Agent bridge', async () => {
    const item = await addAutomation({
      agentPrompt: 'Inspect the workspace.',
      modelProvider: 'openai',
      modelName: 'gpt-5.6',
      modelIntelligence: 'high',
      modelSpeed: 'fast',
      modelThinkingMode: 'on',
    });
    mocks.sendAgentMessage.mockResolvedValue({ content: 'Manual agent result' });

    await automationService.run(item.id, 'manual', manualContext);

    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      source: 'manual',
      status: 'success',
      output: 'Manual agent result',
    });
    expect(mocks.sendAgentMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        message: 'Inspect the workspace.',
        modelProvider: 'openai',
        modelName: 'gpt-5.6',
        modelPreferences: { intelligence: 'high', speed: 'fast', thinking: 'on' },
        modelSelectionSource: 'request',
      })
    );
  });

  it('normalizes legacy running history before applying retry-safe recovery', async () => {
    const item = await addAutomation({ recoveryPolicy: 'retry-safe' });
    item.status = 'running';
    item.runHistory = [
      {
        id: 'legacy-run',
        startedAt: '2026-07-28T00:00:00.000Z',
        finishedAt: '',
        status: 'running',
      } as unknown as NonNullable<AutomationItem['runHistory']>[number],
    ];
    writeRegistry({ automations: [item] });

    recoverStaleAutomationRuns();

    const history = readRegistry().automations[0].runHistory ?? [];
    expect(history[0]).toMatchObject({ attempt: 2, source: 'recovery', status: 'pending' });
    expect(history[1]).toMatchObject({
      id: 'legacy-run',
      attempt: 1,
      source: 'schedule',
      recoveryPolicy: 'retry-safe',
      status: 'interrupted',
    });
  });

  it('updates the original durable record for successful and failed completion', async () => {
    const item = await addAutomation();
    let finishFirst!: (value: { stdout: string; stderr: string; exitCode: number }) => void;
    mocks.runSafeCommand.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      })
    );

    const firstRun = automationService.run(item.id, 'manual', manualContext);
    await vi.waitFor(() => {
      expect(readRegistry().automations[0].runHistory?.[0].status).toBe('running');
    });
    const firstId = readRegistry().automations[0].runHistory?.[0].id;
    finishFirst({ stdout: 'ok', stderr: '', exitCode: 0 });
    await firstRun;

    expect(readRegistry().automations[0].runHistory).toHaveLength(1);
    expect(readRegistry().automations[0].runHistory?.[0]).toMatchObject({
      id: firstId,
      status: 'success',
      output: 'ok',
    });

    mocks.runSafeCommand.mockResolvedValueOnce({
      stdout: '',
      stderr: '',
      exitCode: 1,
      error: 'boom',
    });
    await automationService.run(item.id, 'manual', manualContext);

    const history = readRegistry().automations[0].runHistory ?? [];
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ status: 'error', error: 'boom' });
    expect(history[0].id).not.toBe(firstId);
    expect(history[1]).toMatchObject({ id: firstId, status: 'success' });
    expect(mocks.recordAutomationRunInboxItem).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        automationId: item.id,
        runId: firstId,
        status: 'success',
        sessionId: 'session-1',
      })
    );
    expect(mocks.recordAutomationRunInboxItem).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        automationId: item.id,
        runId: history[0].id,
        status: 'error',
        error: 'boom',
        sessionId: 'session-1',
      })
    );
  });

  it('merges concurrent completions without losing updates, additions, or removals', async () => {
    const first = await addAutomation();
    const second = await automationService.add({ name: 'Second', command: 'echo second' });
    const removable = await automationService.add({ name: 'Remove me', command: 'echo remove' });
    const firstResult = deferredCommandResult();
    const secondResult = deferredCommandResult();
    mocks.runSafeCommand
      .mockReturnValueOnce(firstResult.promise)
      .mockReturnValueOnce(secondResult.promise);

    const firstRun = automationService.run(first.id, 'manual', manualContext);
    const secondRun = automationService.run(second.id, 'manual', manualContext);
    await vi.waitFor(() => {
      expect(
        readRegistry().automations.filter((automation) => automation.status === 'running')
      ).toHaveLength(2);
    });

    await automationService.update({ id: first.id, name: 'Updated while running' });
    const added = await automationService.add({ name: 'Added while running', command: 'echo add' });
    await automationService.remove(removable.id);

    secondResult.resolve({ stdout: 'second done', stderr: '', exitCode: 0 });
    await secondRun;
    firstResult.resolve({ stdout: 'first done', stderr: '', exitCode: 0 });
    await firstRun;

    const finalRegistry = readRegistry();
    expect(finalRegistry.automations.find((item) => item.id === first.id)).toMatchObject({
      name: 'Updated while running',
      status: 'success',
      lastOutput: 'first done',
    });
    expect(finalRegistry.automations.find((item) => item.id === second.id)).toMatchObject({
      status: 'success',
      lastOutput: 'second done',
    });
    expect(finalRegistry.automations.some((item) => item.id === added.id)).toBe(true);
    expect(finalRegistry.automations.some((item) => item.id === removable.id)).toBe(false);
  });

  it('rejects re-entry while the same automation already has a running attempt', async () => {
    const item = await addAutomation();
    const firstResult = deferredCommandResult();
    mocks.runSafeCommand
      .mockReturnValueOnce(firstResult.promise)
      .mockResolvedValueOnce({ stdout: 'duplicate', stderr: '', exitCode: 0 });

    const firstRun = automationService.run(item.id, 'manual', manualContext);
    await vi.waitFor(() => {
      expect(readRegistry().automations[0].status).toBe('running');
    });

    await expect(automationService.run(item.id, 'event')).rejects.toThrow(/already running/i);
    expect(mocks.runSafeCommand).toHaveBeenCalledTimes(1);

    firstResult.resolve({ stdout: 'done', stderr: '', exitCode: 0 });
    await firstRun;
    expect(readRegistry().automations[0].runHistory).toHaveLength(1);
  });

  it('cancels a queued recovery when the user explicitly runs the automation', async () => {
    const item = await addAutomation({ recoveryPolicy: 'retry-safe' });
    seedStaleRun(item);
    recoverStaleAutomationRuns();
    mocks.runSafeCommand.mockResolvedValue({ stdout: 'manual', stderr: '', exitCode: 0 });

    await automationService.run(item.id, 'manual', manualContext);
    await automationService.tick();

    const history = readRegistry().automations[0].runHistory ?? [];
    expect(mocks.runSafeCommand).toHaveBeenCalledTimes(1);
    expect(history[0]).toMatchObject({ attempt: 3, source: 'manual', status: 'success' });
    expect(history[1]).toMatchObject({ attempt: 2, source: 'recovery', status: 'interrupted' });
    expect(history.some((record) => record.status === 'pending')).toBe(false);
  });

  it('normalizes all legacy history and interrupts stale records despite top-level drift', async () => {
    const item = await addAutomation({ recoveryPolicy: 'retry-safe' });
    item.status = 'success';
    item.runHistory = [
      {
        id: 'latest-running',
        startedAt: '2026-07-28T02:00:00.000Z',
        status: 'running',
      },
      {
        id: 'older-running',
        attempt: 7,
        startedAt: '2026-07-28T01:00:00.000Z',
        status: 'running',
      },
      {
        id: 'old-success',
        startedAt: '2026-07-28T00:00:00.000Z',
        finishedAt: '2026-07-28T00:01:00.000Z',
        status: 'success',
      },
    ] as NonNullable<AutomationItem['runHistory']>;
    writeRegistry({ automations: [item] });

    recoverStaleAutomationRuns();

    const recovered = readRegistry().automations[0];
    const history = recovered.runHistory ?? [];
    expect(history.filter((record) => record.status === 'running')).toEqual([]);
    expect(history.filter((record) => record.status === 'interrupted')).toHaveLength(2);
    expect([...history].reverse().map((record) => record.attempt)).toEqual([1, 7, 8, 9]);
    expect(history.every((record) => record.source && record.recoveryPolicy)).toBe(true);
    expect(history[0]).toMatchObject({ attempt: 9, source: 'recovery', status: 'pending' });
  });
});
