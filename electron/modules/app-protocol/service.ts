import { randomUUID } from 'node:crypto';
import { databaseService } from '../../services/database';
import type {
  ChatMessageDB,
  ChatSessionDB,
  RunEventDB,
  SubAgentTaskDB,
} from '../../services/database-types';
import { agentBridgeService, type AgentActiveRunDiagnostics } from '../agent-bridge';
import { automationService } from '../automations';
import { mcpHostService } from '../mcp';
import { modelSettingsService } from '../model-settings';
import { pluginRegistryService } from '../plugins';
import { toolRegistryService, type PendingToolCall } from '../tool-registry';
import { threadStateService, type DurableThreadState } from '../thread-state';
import {
  deriveCapabilitySnapshot,
  isAppServerCapabilityRunning,
  type CapabilityRuntimeState,
} from './capabilities';
import {
  deriveThreadSnapshot,
  type ApprovalCleanupAuditSink,
  type ApprovalCleanupPort,
} from './thread-snapshot';
import {
  APP_PROTOCOL_VERSION,
  type AppSnapshot,
  type CapabilitySnapshot,
  type ModelRuntimeProfile,
  type ThreadDetailSnapshot,
  type ThreadSnapshot,
} from './types';

export interface AppProtocolPorts {
  listSessions(): Promise<ChatSessionDB[]>;
  getSession(id: string): Promise<ChatSessionDB | undefined>;
  getMessages(id: string): Promise<ChatMessageDB[]>;
  getRuntimeEvents(id: string): Promise<RunEventDB[]>;
  getRunEvents(id: string): Promise<RunEventDB[]>;
  getSubagents(id: string): Promise<SubAgentTaskDB[]>;
  getActiveRun(): Promise<AgentActiveRunDiagnostics | undefined>;
  getPendingApprovals(): PendingToolCall[];
  getActiveModel(): Promise<{ providerId: string; modelId: string } | undefined>;
  getModelProfile(providerId: string, modelId: string): Promise<ModelRuntimeProfile>;
  getCapabilityRuntimeState(): Promise<CapabilityRuntimeState>;
  getThreadState?(id: string): Promise<DurableThreadState>;
  /**
   * Optional port that exposes session-scoped approval cleanup. When
   * supplied, the snapshot projection will clear stale pending approvals
   * whenever the latest persisted turn reaches a terminal state.
   */
  approvalCleanupPort?: ApprovalCleanupPort;
  /**
   * Optional best-effort sink for the `approval.cleanup` audit event.
   * Defaults to a no-op so existing callers remain unchanged.
   */
  approvalCleanupAuditSink?: ApprovalCleanupAuditSink;
  /**
   * Optional persistence hook used by the default approval cleanup audit
   * sink to record the `approval.cleanup` event into the run-event
   * journal. When omitted, the audit event is dropped silently.
   */
  appendRunEvents?(sessionId: string, events: readonly RunEventDB[]): Promise<void>;
}

function productionPorts(): AppProtocolPorts {
  const appendRunEventsFn = (sessionId: string, events: readonly RunEventDB[]) =>
    databaseService.appendRunEvents(sessionId, events);
  const defaultAuditSink: ApprovalCleanupAuditSink = (record) => {
    try {
      const now = new Date().toISOString();
      const event: RunEventDB = {
        id: `approval-cleanup:${randomUUID()}`,
        session_id: record.sessionId,
        event_json: JSON.stringify({
          type: 'approval.cleanup',
          sessionId: record.sessionId,
          turnId: record.turnId,
          turnStatus: record.turnStatus,
          reason: record.reason,
          clearedCount: record.clearedCount,
          clearedToolCallIds: record.clearedToolCallIds,
          at: now,
        }),
        timestamp: now,
        created_at: now,
      };
      void appendRunEventsFn(record.sessionId, [event]);
    } catch {
      // Audit sink failures must never break the snapshot projection.
    }
  };
  return {
    listSessions: () => databaseService.getAllSessions(),
    getSession: (id) => databaseService.getSessionById(id),
    getMessages: (id) => databaseService.getMessagesBySessionId(id),
    getRuntimeEvents: (id) => databaseService.getRuntimeEventsBySessionId(id),
    getRunEvents: (id) => databaseService.getRunEventsBySessionId(id),
    getSubagents: (id) => databaseService.getSubAgentTasksByParentSession(id),
    getThreadState: (id) => threadStateService.getThreadState(id),
    getActiveRun: async () => (await agentBridgeService.getKernelDiagnostics()).activeRun,
    getPendingApprovals: () => toolRegistryService.getPendingCalls(),
    getActiveModel: async () => {
      const settings = await modelSettingsService.get();
      return settings.modelProvider && settings.modelName
        ? { providerId: settings.modelProvider, modelId: settings.modelName }
        : undefined;
    },
    getModelProfile: (providerId, modelId) =>
      modelSettingsService.getModelContext(providerId, modelId),
    approvalCleanupPort: {
      clearAllForSession: (sessionId) =>
        toolRegistryService.clearAllPendingApprovalsForSession(sessionId),
    },
    approvalCleanupAuditSink: defaultAuditSink,
    getCapabilityRuntimeState: async () => {
      const [plugins, automations] = await Promise.allSettled([
        pluginRegistryService.list(),
        automationService.list(),
      ]);
      let mcpServerCount = 0;
      let mcpAvailable = true;
      try {
        mcpServerCount = mcpHostService.getConnections().length;
      } catch {
        mcpAvailable = false;
      }
      return {
        appServerRunning: isAppServerCapabilityRunning(),
        pluginRegistryAvailable: plugins.status === 'fulfilled',
        pluginCount: plugins.status === 'fulfilled' ? plugins.value.plugins.length : 0,
        mcpAvailable,
        mcpServerCount,
        automationAvailable: automations.status === 'fulfilled',
        automationCount:
          automations.status === 'fulfilled' ? automations.value.automations.length : 0,
        subagentAvailable: true,
        voiceInputSupported: process.platform === 'darwin' || process.platform === 'win32',
      };
    },
  };
}

export class AppProtocolService {
  constructor(private readonly ports: AppProtocolPorts = productionPorts()) {}

  async listThreadSnapshots(): Promise<ThreadSnapshot[]> {
    const [sessions, activeRun, activeModel] = await Promise.all([
      this.ports.listSessions(),
      this.ports.getActiveRun(),
      this.ports.getActiveModel(),
    ]);
    const pendingApprovals = this.ports
      .getPendingApprovals()
      .filter((call) => call.status === 'pending')
      .map((call) => ({ id: call.toolCallId, sessionId: call.sessionId }));
    const model =
      activeRun && activeModel
        ? await this.ports.getModelProfile(activeModel.providerId, activeModel.modelId)
        : undefined;

    return Promise.all(
      sessions.map(async (session) =>
        deriveThreadSnapshot({
          session,
          runtimeEvents: await this.ports.getRuntimeEvents(session.id),
          runEvents: await this.ports.getRunEvents(session.id),
          activeRun,
          pendingApprovals,
          subagents: await this.ports.getSubagents(session.id),
          threadState: await this.ports.getThreadState?.(session.id),
          model: activeRun?.sessionId === session.id ? model : undefined,
          ...(this.ports.approvalCleanupPort
            ? { approvalCleanupPort: this.ports.approvalCleanupPort }
            : {}),
          ...(this.ports.approvalCleanupAuditSink
            ? { approvalCleanupAuditSink: this.ports.approvalCleanupAuditSink }
            : {}),
        })
      )
    );
  }

  async getThreadSnapshot(id: string): Promise<ThreadDetailSnapshot | undefined> {
    const session = await this.ports.getSession(id);
    if (!session) return undefined;
    const [runtimeEvents, runEvents, subagents, activeRun, activeModel, messages, threadState] =
      await Promise.all([
        this.ports.getRuntimeEvents(id),
        this.ports.getRunEvents(id),
        this.ports.getSubagents(id),
        this.ports.getActiveRun(),
        this.ports.getActiveModel(),
        this.ports.getMessages(id),
        this.ports.getThreadState?.(id),
      ]);
    const pendingApprovals = this.ports
      .getPendingApprovals()
      .filter((call) => call.status === 'pending')
      .map((call) => ({ id: call.toolCallId, sessionId: call.sessionId }));
    const model =
      activeRun?.sessionId === id && activeModel
        ? await this.ports.getModelProfile(activeModel.providerId, activeModel.modelId)
        : undefined;
    return {
      ...deriveThreadSnapshot({
        session,
        runtimeEvents,
        runEvents,
        activeRun,
        pendingApprovals,
        subagents,
        model,
        threadState,
        ...(this.ports.approvalCleanupPort
          ? { approvalCleanupPort: this.ports.approvalCleanupPort }
          : {}),
        ...(this.ports.approvalCleanupAuditSink
          ? { approvalCleanupAuditSink: this.ports.approvalCleanupAuditSink }
          : {}),
      }),
      messages,
      composer: threadState?.composer ?? {
        threadId: id,
        draft: '',
        attachmentPaths: [],
        revision: 0,
        updatedAt: '',
      },
      queue: threadState?.queue ?? [],
    };
  }

  async getCapabilitySnapshot(): Promise<CapabilitySnapshot> {
    return deriveCapabilitySnapshot(await this.ports.getCapabilityRuntimeState());
  }

  async getAppSnapshot(): Promise<AppSnapshot> {
    const [threads, capabilities] = await Promise.all([
      this.listThreadSnapshots(),
      this.getCapabilitySnapshot(),
    ]);
    return {
      schemaVersion: APP_PROTOCOL_VERSION,
      generatedAt: new Date().toISOString(),
      threads,
      capabilities,
    };
  }
}

export const appProtocolService = new AppProtocolService();
