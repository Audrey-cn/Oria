import type {
  AgentKernelDiagnostics,
  AgentMessageRequest,
  AgentMessageResponse,
  AgentRunEventPayload,
  AgentActiveRunDiagnostics,
} from './types';
import {
  NativeKernelAdapter,
  buildWorkspaceContract,
  type AgentKernelAdapter,
  type AgentKernelDescriptor,
  type AgentWorkspaceMode,
} from './kernel';
import { readKernelSettings, writeKernelSettings } from './kernel/kernel-config-store';
import type { SubAgentTaskEvent } from './sub-agent/types';
import { emitAppProtocolInvalidation } from '../../shared/app-protocol-signals';
import { subagentPermissionBoundaryAuthority } from '../execution-policy/surface-adapters';

// ── Types passed in from the service ────────────────────────────────────────

/** Callback to send a run-event through the service's coalescer. */
type SendRunEventFn = (sessionId: string, event: AgentRunEventPayload) => void;
/** Callback to send an IPC payload to all renderer targets. */
type SendToRendererFn = (channel: string, payload: Record<string, unknown>) => void;
/** Callback to delegate sendMessage to the service's full pipeline. */
type SendMessageFn = (request: AgentMessageRequest) => Promise<AgentMessageResponse>;
type RecoverableRun = Pick<
  AgentActiveRunDiagnostics,
  'runId' | 'sessionId' | 'kernelId' | 'startedAt' | 'projectRoot' | 'lastMessage'
>;

export interface KernelManagerCallbacks {
  sendRunEvent: SendRunEventFn;
  sendToRenderer: SendToRendererFn;
  sendMessage: SendMessageFn;
}

export type SubscribeSubAgentEvents = (listener: (event: SubAgentTaskEvent) => void) => () => void;
type SubAgentCancellationOutcome = {
  ok: boolean;
  cancelled: boolean;
  pending: boolean;
  reason?: 'run-mismatch';
};

// ── Helpers ─────────────────────────────────────────────────────────────────

function normalizeWorkspaceMode(value: unknown): AgentWorkspaceMode {
  if (value === 'strict' || value === 'autonomous-sandbox' || value === 'guided') {
    return value;
  }
  return 'guided';
}

/** Build the public descriptor for a kernel adapter (capabilities + status). */
async function buildKernelDescriptor(
  adapter: AgentKernelAdapter,
  activeKernelId: string
): Promise<AgentKernelDescriptor> {
  return {
    id: adapter.id,
    displayName: adapter.displayName,
    description: adapter.description,
    connectionKind: adapter.connectionKind ?? 'sdk',
    status: adapter.getStatus ? await adapter.getStatus() : 'ready',
    active: adapter.id === activeKernelId,
    capabilities: await adapter.listCapabilities(),
  };
}

// ── KernelManager ───────────────────────────────────────────────────────────

export class KernelManager {
  private readonly callbacks: KernelManagerCallbacks;
  readonly nativeKernel: AgentKernelAdapter = new NativeKernelAdapter();
  private workspaceMode: AgentWorkspaceMode = 'guided';
  private activeWorkspaceContract = buildWorkspaceContract(process.cwd(), this.workspaceMode);
  private activeRun: AgentKernelDiagnostics['activeRun'];
  private recoverableRun: RecoverableRun | undefined;
  readonly subAgentRuns = new Map<
    string,
    {
      runId: string;
      kernelId: string;
      adapter: AgentKernelAdapter;
      phase: 'starting' | 'running';
      cancellation?: Promise<SubAgentCancellationOutcome>;
    }
  >();
  private readonly pendingSubAgentCancellations = new Set<string>();
  private readonly startingCancellationWaiters = new Map<
    string,
    (result: SubAgentCancellationOutcome) => void
  >();
  private readonly pendingSteers = new Map<string, string[]>();
  private readonly maxSteerFollowUps = 4;
  private unsubscribeCoordinatorEvents?: () => void;

  constructor(callbacks: KernelManagerCallbacks) {
    this.callbacks = callbacks;
    let settings: ReturnType<typeof readKernelSettings> = {};
    try {
      settings = readKernelSettings();
    } catch {
      // Invalid or unreadable persisted settings must not block application startup.
    }
    this.workspaceMode = normalizeWorkspaceMode(settings.workspaceMode);
    this.activeWorkspaceContract = buildWorkspaceContract(process.cwd(), this.workspaceMode);
    this.recoverableRun = settings.activeRun ?? settings.recoverableRun;
    if (settings.activeRun) {
      try {
        void this.persistKernelSettings();
      } catch {
        // Keep the in-memory recovery record and retry persistence on a later mutation.
      }
    }
  }

  // ── Kernel lookup ─────────────────────────────────────────────────────

  /** Resolve a kernel adapter by id (only the native kernel exists). */
  getKernelById(id: string): AgentKernelAdapter | undefined {
    return id === this.nativeKernel.id ? this.nativeKernel : undefined;
  }

  async listKernels(): Promise<{ activeKernelId: string; kernels: AgentKernelDescriptor[] }> {
    const activeKernelId = this.nativeKernel.id;
    return {
      activeKernelId,
      kernels: [await buildKernelDescriptor(this.nativeKernel, activeKernelId)],
    };
  }

  async getKernelDiagnostics(): Promise<AgentKernelDiagnostics> {
    const activeKernelId = this.nativeKernel.id;
    const descriptors = [await buildKernelDescriptor(this.nativeKernel, activeKernelId)];
    return {
      activeKernelId,
      activeKernel: descriptors.find((kernel) => kernel.id === activeKernelId),
      workspaceMode: this.workspaceMode,
      activeRun: this.activeRun,
      workspaceContract: this.activeWorkspaceContract,
    };
  }

  async setWorkspaceMode(mode: AgentWorkspaceMode): Promise<AgentKernelDiagnostics> {
    this.workspaceMode = normalizeWorkspaceMode(mode);
    this.activeWorkspaceContract = buildWorkspaceContract(process.cwd(), this.workspaceMode);
    await this.persistKernelSettings();
    return this.getKernelDiagnostics();
  }

  getWorkspaceMode(): AgentWorkspaceMode {
    return this.workspaceMode;
  }

  getActiveWorkspaceContract(): ReturnType<typeof buildWorkspaceContract> {
    return this.activeWorkspaceContract;
  }

  setActiveWorkspaceContract(contract: ReturnType<typeof buildWorkspaceContract>): void {
    this.activeWorkspaceContract = contract;
  }

  // ── Active-run state management ───────────────────────────────────────

  getActiveRun(): AgentKernelDiagnostics['activeRun'] {
    return this.activeRun;
  }

  setActiveRun(run: AgentActiveRunDiagnostics): void {
    if (this.activeRun && this.activeRun.runId !== run.runId) {
      throw new Error(
        `Another root task is already running in session ${this.activeRun.sessionId}.`
      );
    }
    const previousRun = this.activeRun;
    const previousRecoverableRun = this.recoverableRun;
    this.activeRun = run;
    this.recoverableRun = undefined;
    try {
      void this.persistKernelSettings();
    } catch (error) {
      this.activeRun = previousRun;
      this.recoverableRun = previousRecoverableRun;
      throw error;
    }
    subagentPermissionBoundaryAuthority.activateRoot(run.sessionId, run.runId);
  }

  clearActiveRun(expectedRunId?: string): boolean {
    if (!this.activeRun) return false;
    if (expectedRunId && this.activeRun.runId !== expectedRunId) return false;
    const sessionId = this.activeRun.sessionId;
    const runId = this.activeRun.runId;
    subagentPermissionBoundaryAuthority.revokeRoot(sessionId, runId);
    this.activeRun = undefined;
    void this.persistKernelSettings();
    emitAppProtocolInvalidation({ kind: 'thread-data', sessionId });
    return true;
  }

  // ── Sub-agent run tracking ────────────────────────────────────────────

  addToSubAgentRuns(
    sessionId: string,
    entry: { runId: string; kernelId: string; adapter: AgentKernelAdapter }
  ): boolean {
    if (this.pendingSubAgentCancellations.delete(sessionId)) return false;
    this.subAgentRuns.set(sessionId, { ...entry, phase: 'starting' });
    return true;
  }

  async markSubAgentRunStarted(sessionId: string): Promise<boolean> {
    const run = this.subAgentRuns.get(sessionId);
    if (!run) return false;
    if (this.pendingSubAgentCancellations.delete(sessionId)) {
      try {
        await run.adapter.cancel(run.runId);
        this.subAgentRuns.delete(sessionId);
        this.resolveStartingCancellation(sessionId, true);
        return false;
      } catch {
        run.phase = 'running';
        run.cancellation = undefined;
        this.resolveStartingCancellation(sessionId, false);
        return true;
      }
    }
    run.phase = 'running';
    return true;
  }

  removeFromSubAgentRuns(sessionId: string): void {
    this.subAgentRuns.delete(sessionId);
    this.pendingSubAgentCancellations.delete(sessionId);
    this.resolveStartingCancellation(sessionId, true);
  }

  clearPendingSubAgentCancellation(sessionId: string): void {
    this.pendingSubAgentCancellations.delete(sessionId);
  }

  // ── Steer replay API (used by service.ts sendMessage loop) ────────────

  drainPendingSteers(sessionId: string): string[] {
    const queue = this.pendingSteers.get(sessionId);
    if (!queue || queue.length === 0) return [];
    this.pendingSteers.delete(sessionId);
    return queue;
  }

  getMaxSteerFollowUps(): number {
    return this.maxSteerFollowUps;
  }

  emitSteerFollowUpNotice(sessionId: string, text: string): void {
    this.callbacks.sendRunEvent(sessionId, {
      eventType: 'run:step:update',
      runId: `steer-followup-${Date.now()}`,
      stepId: `steer-followup:${sessionId}`,
      order: Date.now(),
      kind: 'thinking',
      title: 'Applying queued steer',
      detail: text.slice(0, 240),
      status: 'running',
    });
  }

  // ── Run lifecycle ─────────────────────────────────────────────────────

  async cancelActiveRun(
    sessionId: string,
    expectedRunId?: string
  ): Promise<{
    ok: boolean;
    cancelled: boolean;
    runId?: string;
    kernelId?: string;
    reason?: string;
    error?: string;
  }> {
    const activeRun = this.activeRun;
    if (!activeRun) return { ok: true, cancelled: false, reason: 'no-active-run' };

    if (activeRun.sessionId !== sessionId) {
      return {
        ok: false,
        cancelled: false,
        runId: activeRun.runId,
        kernelId: activeRun.kernelId,
        reason: 'session-mismatch',
      };
    }

    if (expectedRunId && activeRun.runId !== expectedRunId) {
      return {
        ok: false,
        cancelled: false,
        runId: activeRun.runId,
        kernelId: activeRun.kernelId,
        reason: 'run-mismatch',
      };
    }

    if (!activeRun.cancelable) {
      return {
        ok: true,
        cancelled: false,
        runId: activeRun.runId,
        kernelId: activeRun.kernelId,
        reason: activeRun.recovered ? 'recovered-run-readonly' : 'not-cancelable',
      };
    }

    const adapter = this.getKernelById(activeRun.kernelId);
    if (!adapter) {
      return {
        ok: false,
        cancelled: false,
        runId: activeRun.runId,
        kernelId: activeRun.kernelId,
        reason: 'kernel-missing',
      };
    }

    try {
      await adapter.cancel(activeRun.runId);
      subagentPermissionBoundaryAuthority.revokeRoot(activeRun.sessionId, activeRun.runId);
      this.activeRun = {
        ...activeRun,
        status: 'cancelled',
        cancelable: false,
      };
      await this.persistKernelSettings();
      this.callbacks.sendRunEvent(sessionId, {
        eventType: 'run:cancelled',
        runId: activeRun.runId,
        stepId: `cancel:${activeRun.runId}`,
        order: Date.now(),
        kind: 'cancelled',
        title: 'Agent run cancelled',
        detail: 'Sent cancel request to the active kernel.',
        status: 'error',
        executionStatus: 'interrupted',
        outcomeStatus: 'partial',
        turnItem: {
          itemId: `cancel:${activeRun.runId}`,
          type: 'outcome',
          phase: 'error',
          status: 'error',
          title: 'Agent run cancelled',
        },
      });
      this.callbacks.sendToRenderer('agent:error', {
        sessionId,
        error: 'Agent run cancelled.',
      });
      return {
        ok: true,
        cancelled: true,
        runId: activeRun.runId,
        kernelId: activeRun.kernelId,
      };
    } catch (error: unknown) {
      return {
        ok: false,
        cancelled: false,
        runId: activeRun.runId,
        kernelId: activeRun.kernelId,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Resume an interrupted run by replaying its last message through the full
   * context pipeline. Delegates to the service's sendMessage for the replay.
   */
  async resumeActiveRun(
    sessionId: string,
    message?: string
  ): Promise<{ ok: boolean; resumed: boolean; runId?: string; reason?: string }> {
    const run = this.recoverableRun;
    if (!run || run.sessionId !== sessionId) {
      return { ok: true, resumed: false, reason: 'no-resumable-run' };
    }
    const replayMessage = (message ?? run.lastMessage ?? '').trim();
    if (!replayMessage) {
      return { ok: false, resumed: false, runId: run.runId, reason: 'no-saved-message' };
    }
    const projectRoot = run.projectRoot;
    const kernelId = run.kernelId;
    const response = await this.callbacks.sendMessage({
      sessionId,
      message: replayMessage,
      kernelId,
      ...(projectRoot ? { projectContext: { rootPath: projectRoot, name: '' } } : {}),
    });
    return { ok: true, resumed: true, runId: response.id };
  }

  async cancelSubAgentRun(
    sessionId: string,
    expectedRunId?: string
  ): Promise<SubAgentCancellationOutcome> {
    const run = this.subAgentRuns.get(sessionId);
    if (!run) {
      if (expectedRunId) {
        return { ok: false, cancelled: false, pending: false, reason: 'run-mismatch' };
      }
      this.pendingSteers.delete(sessionId);
      this.pendingSubAgentCancellations.add(sessionId);
      return { ok: true, cancelled: true, pending: true };
    }
    if (expectedRunId && run.runId !== expectedRunId) {
      return { ok: false, cancelled: false, pending: false, reason: 'run-mismatch' };
    }
    this.pendingSteers.delete(sessionId);
    if (run.cancellation) return run.cancellation;
    if (run.phase === 'starting') {
      this.pendingSubAgentCancellations.add(sessionId);
      run.cancellation = new Promise((resolve) => {
        this.startingCancellationWaiters.set(sessionId, resolve);
      });
      return run.cancellation;
    }
    run.cancellation = run.adapter
      .cancel(run.runId)
      .then(() => {
        this.subAgentRuns.delete(sessionId);
        this.pendingSubAgentCancellations.delete(sessionId);
        return { ok: true, cancelled: true, pending: false };
      })
      .catch(() => {
        run.cancellation = undefined;
        return { ok: false, cancelled: false, pending: false };
      });
    return run.cancellation;
  }

  private resolveStartingCancellation(sessionId: string, ok: boolean): void {
    const resolve = this.startingCancellationWaiters.get(sessionId);
    this.startingCancellationWaiters.delete(sessionId);
    resolve?.({ ok, cancelled: ok, pending: false });
  }

  async steerActiveRun(
    sessionId: string,
    message: string
  ): Promise<{
    ok: boolean;
    steered: boolean;
    queued?: boolean;
    runId?: string;
    kernelId?: string;
    reason?: string;
    error?: string;
  }> {
    const text = message.trim();
    const activeRun = this.activeRun;
    const childRun = this.subAgentRuns.get(sessionId);
    if (!text) {
      return { ok: true, steered: false, reason: 'empty-message' };
    }
    if (!activeRun && !childRun) {
      return { ok: true, steered: false, reason: 'no-active-run' };
    }
    if (!childRun && activeRun?.sessionId !== sessionId) {
      return {
        ok: false,
        steered: false,
        runId: activeRun?.runId,
        kernelId: activeRun?.kernelId,
        reason: 'session-mismatch',
      };
    }

    const run = childRun ?? activeRun;
    if (!run) {
      return { ok: true, steered: false, reason: 'no-active-run' };
    }
    const adapter = childRun?.adapter ?? this.getKernelById(run.kernelId);
    if (!adapter) {
      return {
        ok: false,
        steered: false,
        runId: run.runId,
        kernelId: run.kernelId,
        reason: 'kernel-missing',
      };
    }
    this.enqueueSteer(sessionId, text);
    this.callbacks.sendRunEvent(sessionId, {
      eventType: 'run:step:update',
      runId: run.runId,
      stepId: `steer:${run.runId}`,
      order: Date.now(),
      kind: 'thinking',
      title: 'Steer queued',
      detail: 'Will be applied when the current step finishes.',
      status: 'running',
    });
    return {
      ok: true,
      steered: true,
      queued: true,
      runId: run.runId,
      kernelId: run.kernelId,
    };
  }

  // ── Persistence ───────────────────────────────────────────────────────

  private persistKernelSettings(): Promise<void> {
    const existingSettings = readKernelSettings();
    writeKernelSettings({
      ...existingSettings,
      activeKernelId: this.nativeKernel.id,
      workspaceMode: this.workspaceMode,
      activeRun: this.activeRun
        ? {
            runId: this.activeRun.runId,
            sessionId: this.activeRun.sessionId,
            kernelId: this.activeRun.kernelId,
            startedAt: this.activeRun.startedAt,
            ...(this.activeRun.projectRoot ? { projectRoot: this.activeRun.projectRoot } : {}),
            ...(this.activeRun.lastMessage ? { lastMessage: this.activeRun.lastMessage } : {}),
          }
        : undefined,
      recoverableRun: this.recoverableRun
        ? {
            runId: this.recoverableRun.runId,
            sessionId: this.recoverableRun.sessionId,
            kernelId: this.recoverableRun.kernelId,
            startedAt: this.recoverableRun.startedAt,
            ...(this.recoverableRun.projectRoot
              ? { projectRoot: this.recoverableRun.projectRoot }
              : {}),
            ...(this.recoverableRun.lastMessage
              ? { lastMessage: this.recoverableRun.lastMessage }
              : {}),
          }
        : undefined,
    });
    return Promise.resolve();
  }

  // ── Private helpers ───────────────────────────────────────────────────

  /** Buffer a steer message to replay as the next turn (queued steering). */
  private enqueueSteer(sessionId: string, text: string): void {
    const queue = this.pendingSteers.get(sessionId) ?? [];
    queue.push(text);
    this.pendingSteers.set(sessionId, queue);
  }

  /** Subscribe to sub-agent coordinator events and bridge them as run events. */
  subscribeToCoordinatorEvents(subscribe: SubscribeSubAgentEvents): void {
    const listener = ({ type, task }: SubAgentTaskEvent) => {
      const parentId = task.parentSessionId;
      if (!parentId) return;
      const stepId = `subagent:${task.id}:${type}`;
      const kind =
        type === 'created' || type === 'started' ? 'tool' : type === 'complete' ? 'done' : 'error';
      const status =
        type === 'complete'
          ? 'complete'
          : type === 'error' || type === 'timeout' || type === 'cancelled'
            ? 'error'
            : 'running';
      this.callbacks.sendRunEvent(parentId, {
        eventType:
          status === 'running'
            ? 'run:step:update'
            : status === 'error'
              ? 'run:step:error'
              : 'run:step:complete',
        runId: `subagent-${task.id}`,
        stepId,
        order: Date.now(),
        kind,
        title: `Sub-agent: ${task.description}`,
        detail:
          type === 'complete'
            ? task.result?.slice(0, 200)
            : type === 'error' || type === 'timeout' || type === 'cancelled'
              ? task.error
              : undefined,
        status,
      });
    };

    try {
      const unsubscribe = subscribe(listener);
      this.unsubscribeCoordinatorEvents?.();
      this.unsubscribeCoordinatorEvents = unsubscribe;
    } catch {
      // Coordinator availability is best-effort and must not block agent startup.
    }
  }
}
