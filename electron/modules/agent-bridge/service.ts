import type { BrowserWindow } from 'electron';
import type {
  AgentKernelDiagnostics,
  AgentMessageRequest,
  AgentMessageResponse,
  AgentRunEventPayload,
} from './types';
import type { AgentBridgeConfig, AutomationPermissionOwner } from './types-internal';
import type { ChangeSnapshot } from '../change-tracker';
import { changeTrackerService } from '../change-tracker';
import { contextEngineService } from '../context-engine';
import { windowRegistryService } from '../window-registry';
import { changeSummaryToRunDiffSummary } from './mappers';
import { StreamUpdateCoalescer } from './stream-coalescer';
import { persistRunEventBeforeBroadcast } from './run-event-persistence';
import { registerProviderFromConfig } from './provider-registration';
import { emitAgentAutomationSignal } from './runEventSignals';
import type { AgentWorkspaceMode } from './kernel';
import type { GoalService } from './goal-service';
import { RunOrchestrator, type RunOrchestratorPorts } from './run-orchestrator';
import { databaseService } from '../../services/database';
import type { RunEventDB } from '../../services/database-types';
import {
  applyAuthoritativeWorkspaceToAgentRequest,
  applyResolvedWorkspaceToAgentRequest,
  authoritySessionIdForAgentRequest,
  type AgentWorkspaceAuthority,
} from '../workspace-authority/agent-request';
import { getDefaultSessionWorkspaceAuthority } from '../workspace-authority/default';

// Re-export advisory helpers for backward compatibility (tests, consumers).
export { runExplicitAdvisory, renderAdvisoryEvidenceEnvelope } from './advisory-router';

export interface AgentBridgeServiceOptions {
  advisoryService?: import('./advisory/service').AdvisoryService;
  runPorts?: RunOrchestratorPorts;
  workspaceAuthority?: AgentWorkspaceAuthority;
}

export class AgentBridgeService {
  private config: AgentBridgeConfig | null = null;
  private streamingWindows: Set<BrowserWindow> = new Set();

  // Run orchestrator (owns kernel manager + advisory router + goal service)
  private readonly orchestrator: RunOrchestrator;
  private readonly runEventCoalescer: StreamUpdateCoalescer;
  private readonly workspaceAuthority?: AgentWorkspaceAuthority;
  private readonly runEventPersistenceQueues = new Map<string, Promise<void>>();

  constructor(options: AgentBridgeServiceOptions = {}) {
    this.workspaceAuthority = options.workspaceAuthority;
    this.runEventCoalescer = new StreamUpdateCoalescer({
      emit: (sessionId, event) => this.doSendRunEvent(sessionId, event),
    });
    this.orchestrator = new RunOrchestrator(
      {
        getConfig: () => this.config,
        sendToRenderer: (channel, payload) => this.sendToRenderer(channel, payload),
        sendRunEvent: (sessionId, event) => this.sendRunEvent(sessionId, event),
        flushRunEventCoalescer: () => this.runEventCoalescer.flush(),
        emitPatchUpdate: (sessionId, snapshot, ctx) =>
          this.emitPatchUpdate(sessionId, snapshot, ctx),
        sendChangeSummary: (sessionId, snapshot, ctx) =>
          this.sendChangeSummary(sessionId, snapshot, ctx),
      },
      {
        ...(options.advisoryService ? { advisoryService: options.advisoryService } : {}),
        ...(options.runPorts ? { ports: options.runPorts } : {}),
      }
    );
  }

  // ── Configuration ────────────────────────────────────────────────────

  async configure(config: AgentBridgeConfig): Promise<void> {
    this.config = config;
    await registerProviderFromConfig(config);
  }

  setRunOrchestratorPorts(ports: RunOrchestratorPorts): void {
    this.orchestrator.setPorts(ports);
  }

  // ── Kernel delegation ────────────────────────────────────────────────

  async listKernels() {
    return this.orchestrator.kernelManager.listKernels();
  }

  async getKernelDiagnostics(): Promise<AgentKernelDiagnostics> {
    return this.orchestrator.kernelManager.getKernelDiagnostics();
  }

  async setWorkspaceMode(mode: AgentWorkspaceMode): Promise<AgentKernelDiagnostics> {
    return this.orchestrator.kernelManager.setWorkspaceMode(mode);
  }

  async cancelActiveRun(sessionId: string, expectedRunId?: string) {
    return this.orchestrator.cancelActiveRun(sessionId, expectedRunId);
  }

  async resumeActiveRun(sessionId: string, message?: string) {
    return this.orchestrator.kernelManager.resumeActiveRun(sessionId, message);
  }

  async cancelSubAgentRun(sessionId: string, expectedRunId?: string) {
    return expectedRunId
      ? this.orchestrator.cancelSubAgentRun(sessionId, expectedRunId)
      : this.orchestrator.cancelSubAgentRun(sessionId);
  }

  clearPendingSubAgentCancellation(sessionId: string): void {
    this.orchestrator.kernelManager.clearPendingSubAgentCancellation(sessionId);
  }

  async steerActiveRun(sessionId: string, message: string) {
    return this.orchestrator.kernelManager.steerActiveRun(sessionId, message);
  }

  // ── Streaming windows ────────────────────────────────────────────────

  addStreamingWindow(win: BrowserWindow): void {
    this.streamingWindows.add(win);
  }

  removeStreamingWindow(win: BrowserWindow): void {
    this.streamingWindows.delete(win);
  }

  setStreamingWindow(win: BrowserWindow | null): void {
    this.streamingWindows.clear();
    if (win) this.streamingWindows.add(win);
  }

  // ── Goal delegation ──────────────────────────────────────────────────

  async getGoal(sessionId: string) {
    return this.orchestrator.goalService.getGoal(sessionId);
  }

  async setGoal(sessionId: string, patch: Parameters<GoalService['setGoal']>[1]) {
    return this.orchestrator.goalService.setGoal(sessionId, patch);
  }

  async clearGoal(sessionId: string) {
    return this.orchestrator.goalService.clearGoal(sessionId);
  }

  hasActiveRunForAnySession(sessionIds: readonly string[]): boolean {
    const ids = new Set(sessionIds);
    const activeRoot = this.orchestrator.kernelManager.getActiveRun();
    if (activeRoot && ids.has(activeRoot.sessionId)) return true;
    return [...this.orchestrator.kernelManager.subAgentRuns.keys()].some((sessionId) =>
      ids.has(sessionId)
    );
  }

  // ── Advisory management delegation ───────────────────────────────────

  listAdvisers(options?: { refresh?: boolean }) {
    return this.orchestrator.advisoryRouter.listAdvisers(options);
  }

  connectAdviser(agentId: unknown) {
    return this.orchestrator.advisoryRouter.connectAdviser(agentId);
  }

  acknowledgeAdviser(agentId: unknown) {
    return this.orchestrator.advisoryRouter.acknowledgeAdviser(agentId);
  }

  chooseAdviserPath(agentId: unknown, executablePath: unknown) {
    return this.orchestrator.advisoryRouter.chooseAdviserPath(agentId, executablePath);
  }

  getAdviserDogfoodSummary() {
    return this.orchestrator.advisoryRouter.getDogfoodSummary();
  }

  recordAdviserDogfoodEligibleTurn() {
    return this.orchestrator.advisoryRouter.recordDogfoodEligibleTurn();
  }

  recordAdviserDogfoodAnswerImpact() {
    return this.orchestrator.advisoryRouter.recordDogfoodAnswerImpact();
  }

  // ── Core message pipeline (delegated) ────────────────────────────────

  async sendMessage(request: AgentMessageRequest): Promise<AgentMessageResponse> {
    return this.sendMessageWithOwner(request);
  }

  /** Internal scheduled-entry point; renderer IPC never accepts this owner context. */
  async sendAutomationMessage(
    request: AgentMessageRequest,
    owner: AutomationPermissionOwner
  ): Promise<AgentMessageResponse> {
    return this.sendMessageWithOwner(request, owner);
  }

  private async sendMessageWithOwner(
    request: AgentMessageRequest,
    owner?: AutomationPermissionOwner
  ): Promise<AgentMessageResponse> {
    const authority = this.workspaceAuthority ?? getDefaultSessionWorkspaceAuthority();
    if (!authority.acquireStartupLease) {
      const authoritativeRequest = await applyAuthoritativeWorkspaceToAgentRequest(
        request,
        authority
      );
      return owner
        ? this.orchestrator.sendMessage(authoritativeRequest, owner)
        : this.orchestrator.sendMessage(authoritativeRequest);
    }

    const lease = await authority.acquireStartupLease(authoritySessionIdForAgentRequest(request));
    try {
      const authoritativeRequest = applyResolvedWorkspaceToAgentRequest(request, lease.workspace);
      return await (owner
        ? this.orchestrator.sendMessage(authoritativeRequest, owner)
        : this.orchestrator.sendMessage(authoritativeRequest));
    } finally {
      lease.release();
    }
  }

  // ── Renderer event routing ───────────────────────────────────────────

  private sendToRenderer(channel: string, payload: Record<string, unknown>): void {
    const sessionId = payload.sessionId as string | undefined;
    if (
      channel === 'agent:run-event' &&
      (payload.eventType === 'run:complete' || payload.eventType === 'run:cancelled')
    ) {
      emitAgentAutomationSignal({ kind: 'session-end', sessionId });
    }
    let useStreamingFallback = !sessionId;
    if (sessionId) {
      try {
        useStreamingFallback =
          windowRegistryService.sendToSession(sessionId, channel, payload).delivered === 0;
      } catch {
        useStreamingFallback = true;
      }
    }
    if (useStreamingFallback) {
      for (const win of this.streamingWindows) {
        if (win.isDestroyed() || win.webContents.isDestroyed()) {
          this.streamingWindows.delete(win);
          continue;
        }
        try {
          win.webContents.send(channel, payload);
        } catch {
          // One closing or misbehaving window must not block another fallback.
          this.streamingWindows.delete(win);
        }
      }
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { broadcastSseEvent } = require('../../services/dev-agent-server');
      broadcastSseEvent(channel, payload);
    } catch {
      /* dev-agent-server not loaded, skip SSE broadcast */
    }
  }

  private sendRunEvent(sessionId: string, event: AgentRunEventPayload): void {
    this.runEventCoalescer.push(sessionId, event);
  }

  private doSendRunEvent(sessionId: string, event: AgentRunEventPayload): void {
    const {
      runtimeEventMeta: _runtimeEventMeta,
      id: eventId,
      timestamp: eventTimestamp,
      ...displayEvent
    } = event;
    const timestamp = eventTimestamp ?? new Date().toISOString();
    const id = eventId ?? `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const rendererEvent = {
      schemaVersion: 1 as const,
      sessionId,
      id,
      timestamp,
      ...displayEvent,
    };
    const previous = this.runEventPersistenceQueues.get(sessionId) ?? Promise.resolve();
    const queued = previous
      .catch(() => undefined)
      .then(() =>
        persistRunEventBeforeBroadcast({
          sessionId,
          event: rendererEvent,
          record: toRunEventRecord(sessionId, rendererEvent),
          appendRunEvents: (targetSessionId, records) =>
            databaseService.appendRunEvents(targetSessionId, records),
          broadcast: (persistedEvent) => {
            this.sendToRenderer(
              'agent:run-event',
              persistedEvent as unknown as Record<string, unknown>
            );
          },
        })
      );
    this.runEventPersistenceQueues.set(sessionId, queued);
    void queued
      .finally(() => {
        if (this.runEventPersistenceQueues.get(sessionId) === queued) {
          this.runEventPersistenceQueues.delete(sessionId);
        }
      })
      .catch(() => {
        // Broadcasting task status must not interrupt an active agent run.
      });
  }

  private async drainRunEventPersistence(sessionId: string): Promise<void> {
    while (true) {
      const queued = this.runEventPersistenceQueues.get(sessionId);
      if (!queued) return;
      await queued.catch(() => undefined);
      if (this.runEventPersistenceQueues.get(sessionId) === queued) return;
    }
  }

  // ── Change tracking helpers (used by orchestrator via callbacks) ──────

  private async emitPatchUpdate(
    sessionId: string,
    snapshot: ChangeSnapshot | undefined,
    runContext: { runId: string; stepId: string; order: number }
  ): Promise<void> {
    if (!snapshot) return;
    try {
      const summary = await changeTrackerService.diff(snapshot);
      if (!summary || summary.changedFiles.length === 0) return;
      const reviewStatuses = await changeTrackerService.getReviewStatuses(summary.rootPath);
      const diffSummary = changeSummaryToRunDiffSummary(summary, reviewStatuses);
      this.sendRunEvent(sessionId, {
        eventType: 'run:diff',
        runId: runContext.runId,
        stepId: runContext.stepId,
        order: runContext.order,
        kind: 'diff',
        title: 'File changes',
        detail: summary.summaryText,
        summary: `${summary.changedFiles.length} changed file(s)`,
        diffSummary,
        turnItem: {
          itemId: 'patch:workspace',
          type: 'patch',
          phase: 'update',
          status: 'running',
          title: 'File changes',
          summary: summary.summaryText,
          diffSummary,
          targets: diffSummary.files.slice(0, 6).map((file) => ({
            type: 'file',
            value: file.path,
            title: file.path,
          })),
        },
        status: 'running',
      });
    } catch {
      /* non-blocking */
    }
  }

  private async sendChangeSummary(
    sessionId: string,
    snapshot: ChangeSnapshot | undefined,
    runContext?: { runId: string; stepId: string; order: number }
  ): Promise<void> {
    try {
      if (!snapshot) return;
      const summary = await changeTrackerService.diff(snapshot);
      if (!summary) return;
      const reviewStatuses = await changeTrackerService.getReviewStatuses(summary.rootPath);
      const diffSummary = changeSummaryToRunDiffSummary(summary, reviewStatuses);

      void contextEngineService.recordToolDigest({
        sessionId,
        runId: runContext?.runId,
        stepId: runContext?.stepId,
        toolName: 'workspace.diff',
        status: 'complete',
        input: {
          rootPath: summary.rootPath,
          backend: summary.backend,
          changedFileCount: summary.changedFiles.length,
        },
        rawResult: summary.summaryText,
      });

      this.sendRunEvent(sessionId, {
        eventType: 'run:diff',
        runId: runContext?.runId ?? `run-${Date.now()}`,
        stepId: runContext?.stepId ?? `diff-${Date.now()}`,
        order: runContext?.order ?? 0,
        kind: 'diff',
        title: summary.changedFiles.length > 0 ? 'File changes' : 'No file changes',
        detail: summary.summaryText,
        summary:
          summary.changedFiles.length > 0
            ? `${summary.changedFiles.length} changed file(s)`
            : 'No file changes detected',
        diffSummary,
        turnItem: {
          itemId: 'patch:workspace',
          type: 'patch',
          phase: 'complete',
          status: 'complete',
          title: summary.changedFiles.length > 0 ? 'File changes' : 'No file changes',
          summary: summary.summaryText,
          diffSummary,
          targets: diffSummary.files.slice(0, 6).map((file) => ({
            type: 'file',
            value: file.path,
            title: file.path,
          })),
        },
        status: 'complete',
      });
    } finally {
      await this.drainRunEventPersistence(sessionId);
    }
  }
}

function toRunEventRecord(
  sessionId: string,
  event: AgentRunEventPayload & { id: string; sessionId: string; timestamp: string }
): RunEventDB {
  const isStreamingTextEvent =
    event.eventType === 'run:step:update' &&
    (event.turnItem?.type === 'assistant-message' || event.turnItem?.type === 'reasoning');
  const id =
    isStreamingTextEvent && event.turnItem?.itemId
      ? `stream:${event.runId}:${event.turnItem.itemId}`
      : `event:${event.id}`;
  return {
    id,
    session_id: sessionId,
    event_json: JSON.stringify(event),
    timestamp: event.timestamp,
    created_at: event.timestamp,
  };
}

export const agentBridgeService = new AgentBridgeService();
