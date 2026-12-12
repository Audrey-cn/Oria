import { BrowserWindow } from 'electron';
import { randomUUID } from 'crypto';
import * as chokidar from 'chokidar';
import { validateSafeCommand } from '../../shared/safe-command';
import { subscribeAgentRunEvents } from '../agent-bridge';
import { recordAutomationRunInboxItem, subscribeInboxStatusChange } from '../inbox/service';
import { automationsFiredBy, fileWatchPaths } from './automationTriggers';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';
import {
  findById,
  nowIso,
  readRegistry,
  sortByUpdate,
  upsertAutomationPayload,
  withRegistryMutation,
  writeRegistry,
} from './registry';
import {
  computeNextRun,
  defaultAutomationItem,
  nextCronRunAt,
  nextRunAt,
  normalizeIntervalMinutes,
} from './schedule';
import {
  runAgentPrompt,
  runShellCommand,
  type AutomationExecutionResult,
  type TrustedAutomationExecutionContext,
} from './execution';
import { createAutomationDaemonHandoff, type FindResidentAutomationDaemon } from './daemon-handoff';
import { canEnableDefinition, isNonManualDefinition } from './unattended-binding';
import {
  matchingAgentGrant,
  matchingShellGrant,
  migrateLegacyUnattendedGrants,
  resolveUnattendedExecutionContext,
  unattendedAuthorizationService,
} from './unattended-service';
import type {
  AddAutomationRequest,
  AutomationEvent,
  AutomationItem,
  AutomationRecoveryPolicy,
  AutomationRegistry,
  AutomationRunRecord,
  AutomationRunSource,
  CronInboxJob,
  ManualAutomationExecutionContext,
  UpdateAutomationRequest,
} from './types';

export { computeNextRun } from './schedule';

const CRON_INBOX_RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export function checkAutomationHealth(id: string): 'healthy' | 'stale' | 'dead' {
  const registry = readRegistry();
  const item = findById(registry, id);
  if (!item) return 'dead';
  if (!item.heartbeat || !item.lastHeartbeatAt) return 'healthy';
  const elapsed = Date.now() - new Date(item.lastHeartbeatAt).getTime();
  const thresholdMs = item.heartbeat * 1000;
  if (elapsed < thresholdMs * 2) return 'healthy';
  if (elapsed < thresholdMs * 4) return 'stale';
  return 'dead';
}

function appendRunHistory(
  current: AutomationItem,
  record: AutomationRunRecord
): AutomationRunRecord[] {
  return [
    record,
    ...(current.runHistory ?? []).filter((candidate) => candidate.id !== record.id),
  ].slice(0, 20);
}

function recoveryPolicyFor(item: AutomationItem): AutomationRecoveryPolicy {
  return item.recoveryPolicy === 'retry-safe' ? 'retry-safe' : 'needs-review';
}

function nextAttemptNumber(item: AutomationItem): number {
  return Math.max(0, ...(item.runHistory ?? []).map((record) => record.attempt || 0)) + 1;
}

function normalizeRunHistory(item: AutomationItem): AutomationRunRecord[] {
  let previousAttempt = 0;
  const chronological = [...(item.runHistory ?? [])].reverse().map((record) => {
    const attempt =
      Number.isInteger(record.attempt) && record.attempt > previousAttempt
        ? record.attempt
        : previousAttempt + 1;
    previousAttempt = attempt;
    return {
      ...record,
      attempt,
      source: record.source ?? 'schedule',
      recoveryPolicy: record.recoveryPolicy ?? recoveryPolicyFor(item),
    };
  });
  return chronological.reverse();
}

function pendingRecoveryAttempt(item: AutomationItem): AutomationRunRecord | undefined {
  return item.runHistory?.find(
    (record) => record.source === 'recovery' && record.status === 'pending'
  );
}

function cancelPendingRecovery(item: AutomationItem, cancelledAt: string): void {
  const pending = pendingRecoveryAttempt(item);
  if (!pending) return;
  completeDurableRun(item, pending.id, {
    finishedAt: cancelledAt,
    status: 'interrupted',
    output: pending.output,
    error: 'Queued recovery was superseded by an explicit manual run.',
  });
}

function beginDurableRun(
  item: AutomationItem,
  source: AutomationRunSource,
  startedAt: string
): AutomationRunRecord {
  const queuedRecovery = source === 'recovery' ? pendingRecoveryAttempt(item) : undefined;
  const record: AutomationRunRecord = queuedRecovery
    ? {
        ...queuedRecovery,
        startedAt,
        finishedAt: undefined,
        status: 'running',
        output: undefined,
        error: undefined,
      }
    : {
        id: randomUUID(),
        attempt: nextAttemptNumber(item),
        source,
        recoveryPolicy: recoveryPolicyFor(item),
        startedAt,
        status: 'running',
      };
  item.runHistory = appendRunHistory(item, record);
  return record;
}

function completeDurableRun(
  item: AutomationItem,
  runId: string,
  completion: Pick<
    AutomationRunRecord,
    'finishedAt' | 'status' | 'output' | 'error' | 'errorCode' | 'authorizationReason'
  >
): void {
  item.runHistory = (item.runHistory ?? []).map((record) =>
    record.id === runId ? { ...record, ...completion } : record
  );
}

export const automationService = {
  list: async (): Promise<AutomationRegistry> => {
    await migrateLegacyUnattendedGrants();
    return withRegistryMutation(() => sortByUpdate(readRegistry()));
  },

  listCronInbox: async (): Promise<CronInboxJob[]> =>
    withRegistryMutation(() => {
      const recentSince = Date.now() - CRON_INBOX_RECENT_MS;
      return readRegistry()
        .automations.filter(
          (job) => job.unreadRunCount > 0 || Date.parse(job.lastRunAt ?? '') >= recentSince
        )
        .sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''));
    }),

  markCronInboxRead: async (jobId: string): Promise<void> => {
    await withRegistryMutation(() => {
      const registry = readRegistry();
      const job = findById(registry, jobId);
      if (!job) throw new Error(`Automation ${jobId} not found.`);
      if (job.unreadRunCount === 0) return;
      job.unreadRunCount = 0;
      writeRegistry(registry);
    });
  },

  ...unattendedAuthorizationService,

  add: async (request: AddAutomationRequest): Promise<AutomationItem> => {
    if (!request.name.trim()) {
      throw new Error('Automation name is required. Please provide a valid automation name.');
    }
    if (!request.command.trim()) {
      throw new Error('Automation command is required. Please provide a command to execute.');
    }

    const validation = validateSafeCommand(request.command);
    if (!validation.valid) {
      throw new Error(`Automation command is not allowed: ${validation.reason}`);
    }

    const next = await withRegistryMutation(() => {
      const registry = readRegistry();
      const created = {
        ...defaultAutomationItem({
          name: request.name,
          description: request.description,
          command: request.command,
          agentPrompt: request.agentPrompt,
          modelProvider: request.modelProvider,
          modelName: request.modelName,
          modelIntelligence: request.modelIntelligence,
          modelSpeed: request.modelSpeed,
          modelThinkingMode: request.modelThinkingMode,
          enabled: request.enabled,
          schedule: request.schedule ?? 'manual',
          intervalMinutes: request.intervalMinutes,
          cronExpression: request.cronExpression,
          rrule: request.rrule,
          heartbeat: request.heartbeat,
          triggers: request.triggers,
          recoveryPolicy: request.recoveryPolicy,
        }),
        ...(request.threadMode ? { threadMode: request.threadMode } : {}),
        unreadRunCount: 0,
      };
      if (created.enabled && !canEnableDefinition(created, registry.unattendedGrants ?? [])) {
        created.enabled = false;
      }
      writeRegistry(sortByUpdate(upsertAutomationPayload(registry, created)));
      return created;
    });
    refreshFileWatchers();
    emitCapabilityStateInvalidation('automations');
    return next;
  },

  update: async (request: UpdateAutomationRequest): Promise<AutomationItem> => {
    const result = await withRegistryMutation(() => {
      const registry = readRegistry();
      const current = findById(registry, request.id);
      if (!current) {
        throw new Error(`Automation ${request.id} not found.`);
      }

      const nextSchedule = request.schedule ?? current.schedule;
      const nextCommand = request.command !== undefined ? request.command.trim() : current.command;
      const next: AutomationItem = {
        ...current,
        name: request.name?.trim() || current.name,
        description:
          request.description !== undefined ? request.description.trim() : current.description,
        command: nextCommand,
        agentPrompt:
          request.agentPrompt !== undefined
            ? request.agentPrompt?.trim() || undefined
            : current.agentPrompt,
        threadMode: request.threadMode ?? current.threadMode,
        modelProvider:
          request.modelProvider !== undefined
            ? request.modelProvider?.trim() || undefined
            : current.modelProvider,
        modelName:
          request.modelName !== undefined
            ? request.modelName?.trim() || undefined
            : current.modelName,
        modelIntelligence:
          request.modelIntelligence !== undefined
            ? request.modelIntelligence
            : current.modelIntelligence,
        modelSpeed: request.modelSpeed !== undefined ? request.modelSpeed : current.modelSpeed,
        modelThinkingMode:
          request.modelThinkingMode !== undefined
            ? request.modelThinkingMode
            : current.modelThinkingMode,
        enabled: request.enabled ?? current.enabled,
        schedule: nextSchedule,
        intervalMinutes:
          nextSchedule === 'interval'
            ? normalizeIntervalMinutes(request.intervalMinutes ?? current.intervalMinutes)
            : undefined,
        cronExpression:
          nextSchedule === 'cron'
            ? request.cronExpression?.trim() || current.cronExpression
            : undefined,
        rrule: nextSchedule === 'rrule' ? request.rrule?.trim() || current.rrule : undefined,
        heartbeat: request.heartbeat ?? current.heartbeat,
        triggers:
          request.triggers !== undefined
            ? request.triggers.length > 0
              ? request.triggers
              : undefined
            : current.triggers,
        recoveryPolicy:
          request.recoveryPolicy !== undefined
            ? request.recoveryPolicy === 'retry-safe'
              ? 'retry-safe'
              : 'needs-review'
            : recoveryPolicyFor(current),
        updatedAt: nowIso(),
        status: current.status ?? 'pending',
      };

      if (!next.name) {
        throw new Error('Automation name is required.');
      }
      if (!next.command) {
        throw new Error('Automation command is required.');
      }

      // Only validate command if it was actually changed
      if (request.command !== undefined) {
        const commandValidation = validateSafeCommand(next.command);
        if (!commandValidation.valid) {
          throw new Error(`Automation command is not allowed: ${commandValidation.reason}`);
        }
      }

      if (next.schedule === 'interval') {
        next.intervalMinutes = normalizeIntervalMinutes(next.intervalMinutes);
        if (!next.intervalMinutes) {
          throw new Error('Interval minutes is required when schedule mode is interval.');
        }
        next.nextRunAt = nextRunAt(next.intervalMinutes).toISOString();
      } else if (next.schedule === 'cron') {
        next.cronExpression = next.cronExpression?.trim();
        if (!next.cronExpression) {
          throw new Error('Cron expression is required when schedule mode is cron.');
        }
        next.nextRunAt = nextCronRunAt(next.cronExpression).toISOString();
      } else if (next.schedule === 'rrule') {
        next.rrule = next.rrule?.trim();
        if (!next.rrule) {
          throw new Error('RRULE is required when schedule mode is rrule.');
        }
        const computed = computeNextRun(next.rrule, new Date());
        next.nextRunAt = computed ? computed.toISOString() : undefined;
      } else {
        next.intervalMinutes = undefined;
        next.cronExpression = undefined;
        next.rrule = undefined;
        next.nextRunAt = undefined;
      }

      if (next.enabled && !canEnableDefinition(next, registry.unattendedGrants ?? [])) {
        next.enabled = false;
      }

      const withoutCurrent = registry.automations.filter((item) => item.id !== request.id);
      const updated = { ...registry, automations: [next, ...withoutCurrent] };
      writeRegistry(sortByUpdate(updated));
      queueMicrotask(refreshFileWatchers);
      return next;
    });
    emitCapabilityStateInvalidation('automations');
    return result;
  },

  remove: async (id: string): Promise<void> => {
    await withRegistryMutation(() => {
      const registry = readRegistry();
      const next = {
        ...registry,
        automations: registry.automations.filter((item) => item.id !== id),
      };
      writeRegistry(sortByUpdate(next));
      queueMicrotask(refreshFileWatchers);
    });
    emitCapabilityStateInvalidation('automations');
  },

  setEnabled: async (id: string, enabled: boolean): Promise<AutomationItem> => {
    const authorizationSnapshot = await withRegistryMutation(() => {
      const registry = readRegistry();
      const current = findById(registry, id);
      if (!current) throw new Error(`Automation ${id} not found.`);
      return { ...current };
    });
    const hasAuthorization =
      !enabled ||
      !isNonManualDefinition(authorizationSnapshot) ||
      Boolean(
        authorizationSnapshot.agentPrompt
          ? (await matchingAgentGrant(authorizationSnapshot)).grant
          : (await matchingShellGrant(authorizationSnapshot)).grant
      );
    const result = await withRegistryMutation(() => {
      const registry = readRegistry();
      const current = findById(registry, id);
      if (!current) {
        throw new Error(`Automation ${id} not found.`);
      }

      const next: AutomationItem = {
        ...current,
        enabled:
          enabled && current.updatedAt === authorizationSnapshot.updatedAt && hasAuthorization,
        updatedAt: nowIso(),
        status: current.status,
      };

      if (next.schedule === 'interval' && next.intervalMinutes && enabled && !next.nextRunAt) {
        next.nextRunAt = nextRunAt(next.intervalMinutes).toISOString();
      }
      if (next.schedule === 'cron' && next.cronExpression && enabled && !next.nextRunAt) {
        next.nextRunAt = nextCronRunAt(next.cronExpression).toISOString();
      }

      const withoutCurrent = registry.automations.filter((item) => item.id !== id);
      const updated = { ...registry, automations: [next, ...withoutCurrent] };
      writeRegistry(sortByUpdate(updated));
      queueMicrotask(refreshFileWatchers);
      return next;
    });
    emitCapabilityStateInvalidation('automations');
    return result;
  },

  run: async (
    id: string,
    source: AutomationRunSource = 'manual',
    manualContext?: ManualAutomationExecutionContext
  ): Promise<AutomationItem> => {
    await migrateLegacyUnattendedGrants();
    const execution = await withRegistryMutation(() => {
      const registry = readRegistry();
      const current = findById(registry, id);
      if (!current) {
        throw new Error(`Automation ${id} not found.`);
      }
      if (!current.enabled && source !== 'manual') {
        throw new Error('Please enable this automation first.');
      }
      if (
        current.status === 'running' ||
        current.runHistory?.some((run) => run.status === 'running')
      ) {
        throw new Error(`Automation ${id} is already running.`);
      }

      const startedAt = nowIso();
      const queuedRecovery = pendingRecoveryAttempt(current);
      if (queuedRecovery && source === 'manual') {
        cancelPendingRecovery(current, startedAt);
      } else if (queuedRecovery && source !== 'recovery') {
        throw new Error(`Automation ${id} already has a queued recovery attempt.`);
      } else if (!queuedRecovery && source === 'recovery') {
        throw new Error(`Automation ${id} has no queued recovery attempt.`);
      }

      const durableRun = beginDurableRun(current, source, startedAt);
      current.status = 'running';
      current.lastError = undefined;
      current.lastOutput = undefined;
      current.updatedAt = startedAt;
      writeRegistry(
        sortByUpdate({
          ...registry,
          automations: registry.automations.map((item) => (item.id === id ? current : item)),
        })
      );
      return {
        runId: durableRun.id,
        command: current.command,
        agentPrompt: current.agentPrompt,
        snapshot: { ...current },
      };
    });

    let result: AutomationExecutionResult | undefined;
    let executionContext: TrustedAutomationExecutionContext | undefined = manualContext;
    let executionCommand = execution.command;
    let releaseWorkspace: (() => void) | undefined;
    if (source !== 'manual') {
      const unattended = await resolveUnattendedExecutionContext(execution.snapshot);
      if (unattended.ok) {
        executionContext = unattended.context;
        executionCommand = unattended.command ?? execution.command;
        releaseWorkspace = unattended.release;
      } else {
        result = unattended.result;
      }
    } else if (!executionContext) {
      result = {
        status: 'error',
        output: '',
        error: 'Manual automation execution requires an authorized session workspace.',
        errorCode: 'automation_manual_context_required',
      };
    }
    if (!result && executionContext) {
      const trustedExecutionContext = { ...executionContext, runId: execution.runId };
      try {
        result = execution.agentPrompt
          ? await runAgentPrompt(
              execution.agentPrompt,
              trustedExecutionContext,
              source,
              execution.snapshot,
              (sessionId) =>
                withRegistryMutation(() => {
                  const registry = readRegistry();
                  const job = findById(registry, id);
                  if (
                    !job?.runHistory?.some(
                      (record) => record.id === execution.runId && record.status === 'running'
                    )
                  ) {
                    throw new Error('Automation run ended before its thread could be recorded.');
                  }
                  job.persistentThreadId = sessionId;
                  writeRegistry(registry);
                })
            )
          : await runShellCommand(executionCommand, trustedExecutionContext, source);
      } finally {
        try {
          releaseWorkspace?.();
        } catch (error) {
          result = {
            status: 'error',
            output: '',
            sessionId: result?.sessionId,
            error: `Automation execution cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
            errorCode: 'automation_execution_failed',
          };
        }
      }
    }
    if (!result) {
      result = {
        status: 'error',
        output: '',
        error: 'Automation execution context could not be resolved.',
        errorCode: 'automation_execution_failed',
      };
    }
    const finishedAt = nowIso();
    const summary = (result.error || result.output).trim().slice(0, 600) || null;
    const completed = await withRegistryMutation(() => {
      const registry = readRegistry();
      const current = findById(registry, id);
      if (!current || !current.runHistory?.some((record) => record.id === execution.runId)) {
        return {
          ...execution.snapshot,
          status: result.status,
          updatedAt: finishedAt,
          lastOutput: (result.output || '').slice(0, 6000),
          lastError: result.error?.slice(0, 3000),
        };
      }

      current.status = result.status;
      current.updatedAt = finishedAt;
      current.lastRunAt = finishedAt;
      current.lastRunSummary = summary;
      current.unreadRunCount = (current.unreadRunCount ?? 0) + 1;
      current.lastOutput = (result.output || '').slice(0, 6000);
      current.lastError = result.error?.slice(0, 3000);
      current.lastErrorCode = result.errorCode;
      current.lastAuthorizationReason = result.authorizationReason;
      completeDurableRun(current, execution.runId, {
        finishedAt,
        status: result.status,
        output: current.lastOutput,
        error: current.lastError,
        errorCode: current.lastErrorCode,
        authorizationReason: current.lastAuthorizationReason,
      });
      if (current.schedule === 'interval' && current.intervalMinutes) {
        current.nextRunAt = nextRunAt(current.intervalMinutes).toISOString();
      }
      if (current.schedule === 'cron' && current.cronExpression) {
        current.nextRunAt = nextCronRunAt(current.cronExpression).toISOString();
      }
      if (current.schedule === 'rrule' && current.rrule) {
        const computed = computeNextRun(current.rrule, new Date());
        current.nextRunAt = computed ? computed.toISOString() : undefined;
      }
      if (current.heartbeat) {
        current.lastHeartbeatAt = finishedAt;
      }
      writeRegistry(
        sortByUpdate({
          ...registry,
          automations: registry.automations.map((item) => (item.id === id ? current : item)),
        })
      );
      return current;
    });

    try {
      recordAutomationRunInboxItem({
        automationId: id,
        runId: execution.runId,
        name: completed.name,
        status: result.status,
        output: result.output,
        error: result.error,
        sessionId: result.sessionId ?? executionContext?.sessionId,
      });
    } catch {
      // The durable automation run remains authoritative if inbox delivery fails.
    }

    try {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('automation:completed', {
          id: id,
          name: completed.name,
          status: result.status,
        });
      }
    } catch {
      /* notification optional */
    }

    return completed;
  },

  tick(): Promise<void> {
    if (!daemonHandoff) return tickAutomations();
    return (daemonTick ??= tickAutomations(daemonHandoff).finally(() => {
      daemonTick = undefined;
    }));
  },
};

let daemonHandoff: ReturnType<typeof createAutomationDaemonHandoff> | undefined;
let daemonTick: Promise<void> | undefined;

/** Main-process integration point for a trusted resident scheduling client. */
export function configureAutomationDaemonHandoff(findDaemon: FindResidentAutomationDaemon): void {
  daemonHandoff = createAutomationDaemonHandoff(findDaemon, async (item) => {
    const match = item.agentPrompt
      ? await matchingAgentGrant(item)
      : await matchingShellGrant(item);
    return Boolean(match.grant);
  });
}

async function tickAutomations(handoff?: typeof daemonHandoff): Promise<void> {
  const owned = handoff ? await handoff.reconcile(readRegistry().automations) : undefined;
  const registry = readRegistry();
  const now = new Date();
  const due = registry.automations.filter((item) => {
    if (
      !item.enabled ||
      item.status === 'running' ||
      item.status === 'needs-review' ||
      owned?.has(item.id)
    )
      return false;
    if (pendingRecoveryAttempt(item)) return true;
    if (item.schedule !== 'interval' && item.schedule !== 'cron' && item.schedule !== 'rrule')
      return false;
    if (!item.nextRunAt) return false;
    return new Date(item.nextRunAt) <= now;
  });

  for (const item of due) {
    try {
      await automationService.run(item.id, pendingRecoveryAttempt(item) ? 'recovery' : 'schedule');
    } catch {
      // individual run failures are recorded in the item's runHistory
    }
  }

  if (due.length > 0) {
    const data = await automationService.list();
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('automations:updated', data);
    }
  }
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function startAutomationScheduler(intervalMs = 60_000): void {
  stopAutomationScheduler();
  recoverStaleAutomationRuns();
  void automationService.tick();
  schedulerTimer = setInterval(() => {
    void automationService.tick();
  }, intervalMs);
}

export function recoverStaleAutomationRuns(): void {
  const registry = readRegistry();
  let changed = false;
  for (const item of registry.automations) {
    const historyBeforeNormalization = JSON.stringify(item.runHistory ?? []);
    item.runHistory = normalizeRunHistory(item);
    if (JSON.stringify(item.runHistory) !== historyBeforeNormalization) changed = true;

    let interruptedRuns = item.runHistory.filter((record) => record.status === 'running');
    if (item.status === 'running' && interruptedRuns.length === 0) {
      const recoveredAt = nowIso();
      const missingRun: AutomationRunRecord = {
        id: randomUUID(),
        attempt: nextAttemptNumber(item),
        source: 'schedule',
        recoveryPolicy: recoveryPolicyFor(item),
        startedAt: item.lastRunAt ?? item.updatedAt ?? recoveredAt,
        status: 'running',
      };
      item.runHistory = appendRunHistory(item, missingRun);
      interruptedRuns = [missingRun];
    }

    if (interruptedRuns.length > 0) {
      const recoveredAt = nowIso();
      for (const interrupted of interruptedRuns) {
        completeDurableRun(item, interrupted.id, {
          finishedAt: recoveredAt,
          status: 'interrupted',
          output: interrupted.output,
          error: 'Process interrupted by application restart.',
        });
      }
      const interrupted = interruptedRuns[0];

      const retrySafe = recoveryPolicyFor(item) === 'retry-safe';
      const alreadyRetried = interrupted.source === 'recovery';
      const existingRetry = item.runHistory.some(
        (record) =>
          record.status === 'pending' &&
          record.source === 'recovery' &&
          interruptedRuns.some((stale) => record.retryOfRunId === stale.id)
      );
      if (retrySafe && !alreadyRetried && !existingRetry) {
        const retry: AutomationRunRecord = {
          id: randomUUID(),
          attempt: nextAttemptNumber(item),
          source: 'recovery',
          recoveryPolicy: 'retry-safe',
          retryOfRunId: interrupted.id,
          startedAt: recoveredAt,
          status: 'pending',
        };
        item.runHistory = appendRunHistory(item, retry);
        item.status = 'pending';
        item.nextRunAt = recoveredAt;
        item.lastError = 'Previous attempt was interrupted; one retry is queued.';
      } else {
        item.status = 'needs-review';
        item.lastError = alreadyRetried
          ? 'Recovery retry was interrupted; review is required before running again.'
          : 'Process was interrupted; review is required before running again.';
      }
      item.updatedAt = recoveredAt;
      changed = true;
    }
  }
  if (changed) {
    writeRegistry(sortByUpdate(registry));
    void automationService.list().then((data) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('automations:updated', data);
      }
    });
  }
}

export function stopAutomationScheduler(): void {
  if (schedulerTimer !== null) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

// ── Event triggers (C-3) ────────────────────────────────────────────

/**
 * Run every enabled, idle automation whose triggers match this event. Command
 * safety is still enforced by `run()` (validateSafeCommand), so event-fired
 * runs go through the same permission gate as scheduled/manual runs.
 */
export async function dispatchAutomationEvent(event: AutomationEvent): Promise<void> {
  const registry = readRegistry();
  const fired = automationsFiredBy(registry.automations, event);
  if (fired.length === 0) return;
  for (const item of fired) {
    try {
      await automationService.run(item.id, 'event');
    } catch {
      // Failures are captured in the item's runHistory by run().
    }
  }
  const data = await automationService.list();
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('automations:updated', data);
  }
}

let triggerUnsubscribers: Array<() => void> = [];
let fileWatcher: chokidar.FSWatcher | null = null;
let triggersActive = false;

/**
 * Rebuild the file watcher so it watches exactly the paths declared by enabled
 * file-change triggers. Called when triggers start and after any automation
 * mutation that can change the declared paths. No-op until triggers are active
 * (so unit tests / non-electron never spawn watchers).
 */
export function refreshFileWatchers(): void {
  if (!triggersActive) return;
  if (fileWatcher) {
    void fileWatcher.close();
    fileWatcher = null;
  }
  const paths = fileWatchPaths(readRegistry().automations);
  if (paths.length === 0) return;
  const watcher = chokidar.watch(paths, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 400 },
  });
  const handler = (event: 'add' | 'change' | 'unlink') => (path: string) => {
    void dispatchAutomationEvent({ kind: 'file-change', path, event });
  };
  watcher.on('add', handler('add'));
  watcher.on('change', handler('change'));
  watcher.on('unlink', handler('unlink'));
  fileWatcher = watcher;
}

/** Subscribe automation event triggers to their event sources. */
export function startAutomationTriggers(): void {
  stopAutomationTriggers();
  triggersActive = true;
  // Inbox workflow status changes (C-4 → C-3).
  triggerUnsubscribers.push(
    subscribeInboxStatusChange((change) => {
      void dispatchAutomationEvent({
        kind: 'inbox-status',
        status: change.item.status,
        itemType: change.item.type,
      });
    })
  );
  // Agent session-end (C-3).
  triggerUnsubscribers.push(
    subscribeAgentRunEvents((event) => {
      void dispatchAutomationEvent(event);
    })
  );
  // File-change watchers for declared paths.
  refreshFileWatchers();
}

export function stopAutomationTriggers(): void {
  triggersActive = false;
  for (const unsubscribe of triggerUnsubscribers) {
    try {
      unsubscribe();
    } catch {
      /* ignore */
    }
  }
  triggerUnsubscribers = [];
  if (fileWatcher) {
    void fileWatcher.close();
    fileWatcher = null;
  }
}
