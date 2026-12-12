import { app, ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { windowRegistryService } from '../window-registry';

/**
 * Hermes authority 下运行时使用的 Legacy agent:* IPC 兼容层。
 *
 * Option C（OriaCoreChatShell 壳预览分支）保留 Legacy 路线的 4 大自主亮点：
 *   (B) Adviser 只读顾问生态：list/connect/choosePath/acknowledge
 *   (C) WorkspaceMode 三档模式：guided / strict / autonomous-sandbox
 *   (D) Goal + tokenBudget 状态机：active / paused / blocked / usageLimited / budgetLimited / complete
 *   (F) Team 子任务扇出与团队状态聚合：create、start、cancel、get 系列、teamFanOut、teamStatus
 * 加上 (A) 多内核身份暴露 listKernels，以及 (E) thread-todos / evaluator-model 等杂项。
 *
 * 渲染层 chat-shell 的遗留钩子（useSideChat、useGoalIntegration、useAgentConfiguration
 * 等）仍然调用 window.electronAPI.agent.*。完整 AgentBridge / SubAgent IPC 在 hermes 权威
 * 模式下被 legacyAgentRegistrations 跳过注册，因此不写此兼容层会导致 "No handler
 * registered" 红报错。
 */

export interface CompatSendMessageInput {
  sessionId?: string;
  message: string;
  mode?: 'plan' | 'act';
  modelProvider?: string;
  modelName?: string;
  projectContext?: unknown;
  originalUserMessage?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface CompatAgentMessageResponse {
  id: string;
  role: 'assistant';
  content: string;
  createdAt: string;
  source: string;
  accepted?: true;
  sessionId?: string;
  admissionId?: string;
}

export interface CompatConfigureInput {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  chatCompletionPath?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface CompatRequestEnvelope {
  method: string;
  params?: Record<string, unknown>;
}

/** Ownership failures must reach the renderer instead of becoming a fallback reply. */
export class AgentCompatOwnershipError extends Error {}

/** 窄接口：兼容桥只依赖 OriaCoreRuntimeService 的 request() + 身份字段。 */
export interface AgentCompatServicePort {
  request(envelope: CompatRequestEnvelope, senderId?: number): Promise<unknown>;
  cancelAllActivePrompts?(sessionId: string, senderId?: number): Promise<void>;
  continueTurn?(sessionId: string, opts: { prompt: string; senderId?: number }): Promise<unknown>;
  version?: string;
  commit?: string;
}

// ============================================================================
// send-message / configure — 2 条既有兼容 handler
// ============================================================================
export function buildAgentSendMessageCompatHandler(service: AgentCompatServicePort) {
  return async function agentSendMessageCompatHandler(
    input: CompatSendMessageInput,
    senderId?: number
  ): Promise<CompatAgentMessageResponse> {
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    try {
      const resp = await service.request(
        {
          method: 'turn.send',
          params: {
            session_id: sessionId,
            message: input.message,
            mode: input.mode ?? 'act',
          },
        },
        senderId
      );
      const maybeMessages =
        resp && typeof resp === 'object' && 'messages' in resp
          ? (resp as { messages?: unknown[] }).messages
          : undefined;
      const assistantMessage = Array.isArray(maybeMessages)
        ? maybeMessages.find(
            (m) => m && typeof m === 'object' && (m as { role?: unknown }).role === 'assistant'
          )
        : undefined;
      if (assistantMessage && typeof assistantMessage === 'object') {
        const payload = assistantMessage as { id?: string; content?: unknown; created_at?: string };
        if (typeof payload.content === 'string') {
          return {
            id: payload.id ?? `oria-core-compat-${Date.now()}`,
            role: 'assistant',
            content: payload.content,
            createdAt: payload.created_at ?? new Date().toISOString(),
            source: 'oria-core-compat-routed',
          };
        }
      }
      if (resp && typeof resp === 'object' && 'accepted' in resp && resp.accepted === true) {
        const admissionId =
          'admissionId' in resp && typeof resp.admissionId === 'string'
            ? resp.admissionId
            : undefined;
        return {
          id: admissionId ?? `oria-core-compat-${randomUUID()}`,
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
          source: 'oria-core-compat-routed',
          accepted: true,
          sessionId,
          ...(admissionId ? { admissionId } : {}),
        };
      }
    } catch (cause) {
      if (cause instanceof AgentCompatOwnershipError) throw cause;
      // Best-effort route failed; fall through to friendly compat reply.
    }
    return {
      id: `oria-core-compat-${Date.now()}`,
      role: 'assistant',
      content:
        '（Oria 运行时兼容回复）当前处于 Oria 权威模式，Legacy AgentBridge / SideChat 路由已弃用。' +
        '若要新开独立对话，请点击侧栏「+ 新会话」或使用 Composer 左下的 Profile Handoff；' +
        '若在浏览 / 工件 Tab 的上下文，切换到对应 Workspace Tab 即可继续交互。',
      createdAt: new Date().toISOString(),
      source: 'oria-core-compat',
    };
  };
}

export function buildAgentConfigureCompatHandler(_service: AgentCompatServicePort) {
  return async function agentConfigureCompatHandler(
    _config: CompatConfigureInput
  ): Promise<{ configured: boolean; reason?: string }> {
    return {
      configured: true,
      reason:
        'Oria authority：模型和 Provider 配置由原生 Oria Model Catalog 与 Profiles 统一管理。' +
        '请在 Composer 底部左侧点击「模型选择器」切换能力层对应的模型，' +
        '或打开设置 → Capabilities 在 Provider Profile 中维护 API Key。',
    };
  };
}

// ============================================================================
// (D) Goal state machine + token budget
// ============================================================================
export type GoalStatus =
  'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
const GOAL_STATUSES: readonly GoalStatus[] = [
  'active',
  'paused',
  'blocked',
  'usageLimited',
  'budgetLimited',
  'complete',
];

export interface GoalRecord {
  objective: string;
  status: GoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  authority: 'oriaCore';
  updatedAt: string;
  createdAt: string;
}

export interface GoalCompatHandlers {
  set(sessionId: string, input: Partial<GoalRecord> & { objective?: string }): Promise<GoalRecord>;
  get(sessionId: string): Promise<GoalRecord | null>;
  clear(sessionId: string): Promise<boolean>;
}

export function buildAgentGoalCompatHandlers(): GoalCompatHandlers {
  const store = new Map<string, GoalRecord>();
  function assertStatus(s: unknown): GoalStatus {
    if (s == null) return 'active';
    if (!GOAL_STATUSES.includes(s as GoalStatus)) {
      throw new TypeError(
        `Invalid goal status: ${String(s)}. Must be one of: ${GOAL_STATUSES.join(', ')}`
      );
    }
    return s as GoalStatus;
  }
  return {
    async set(sessionId, input) {
      const prev = store.get(sessionId);
      if (input.status !== undefined) {
        assertStatus(input.status);
      }
      const tokenBudget =
        typeof input.tokenBudget === 'number' ? input.tokenBudget : (prev?.tokenBudget ?? null);
      const tokensUsed =
        typeof input.tokensUsed === 'number' ? input.tokensUsed : (prev?.tokensUsed ?? 0);
      let status: GoalStatus = assertStatus(input.status ?? prev?.status ?? 'active');
      if (tokenBudget != null && tokensUsed >= tokenBudget && status === 'active') {
        status = 'budgetLimited';
      }
      const now = new Date().toISOString();
      const rec: GoalRecord = {
        objective: input.objective ?? prev?.objective ?? '',
        status,
        tokenBudget,
        tokensUsed,
        authority: 'oriaCore',
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
      store.set(sessionId, rec);
      return rec;
    },
    async get(sessionId) {
      return store.get(sessionId) ?? null;
    },
    async clear(sessionId) {
      store.delete(sessionId);
      return true;
    },
  };
}

// ============================================================================
// (F) SubTask lifecycle + Team fan-out
// ============================================================================
export type SubTaskStatus = 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
export interface SubTaskRecord {
  taskId: string;
  sessionId: string;
  title: string;
  description?: string | null;
  owner: string | null;
  parentId: string | null;
  status: SubTaskStatus;
  role?: string | null;
  brief?: string | null;
  fanOutId?: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface TeamFanOut {
  fanOutId: string;
  sessionId: string;
  title: string;
  items: Array<{
    taskId: string;
    status: SubTaskStatus;
    role: string | null;
    brief: string | null;
  }>;
  createdAt: string;
}
export interface TeamStatus {
  fanOutId: string;
  phase: 'idle' | 'running' | 'complete';
  aggregates: {
    total: number;
    pending: number;
    running: number;
    completed: number;
    cancelled: number;
    failed: number;
  };
}

export interface SubTaskCompatHandlers {
  createSubTask(input: {
    sessionId: string;
    title: string;
    description?: string | null;
    owner?: string | null;
    parentId?: string | null;
  }): Promise<SubTaskRecord>;
  startSubTask(taskId: string): Promise<SubTaskRecord>;
  cancelSubTask(taskId: string): Promise<SubTaskRecord>;
  getSubTasks(parentId: string): Promise<SubTaskRecord[]>;
  getSessionSubTasks(sessionId: string): Promise<SubTaskRecord[]>;
  getActiveSubTasks(): Promise<SubTaskRecord[]>;
  teamFanOut(input: {
    sessionId: string;
    title: string;
    items: Array<{ role: string; brief: string }>;
  }): Promise<TeamFanOut>;
  teamStatus(fanOutId: string): Promise<TeamStatus>;
}

export function buildAgentSubTaskCompatHandlers(): SubTaskCompatHandlers {
  const tasks = new Map<string, SubTaskRecord>();
  const fanOuts = new Map<string, TeamFanOut>();
  function touchNow(): string {
    return new Date().toISOString();
  }
  function findOrThrow(taskId: string): SubTaskRecord {
    const t = tasks.get(taskId);
    if (!t) throw new Error(`task not found: ${taskId}`);
    return t;
  }
  function isActive(s: SubTaskStatus): boolean {
    return s === 'pending' || s === 'running';
  }
  return {
    async createSubTask({ sessionId, title, description = null, owner = null, parentId = null }) {
      const id = `task-${Math.random().toString(36).slice(2, 10)}`;
      const now = touchNow();
      const rec: SubTaskRecord = {
        taskId: id,
        sessionId,
        title,
        description,
        owner,
        parentId,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      tasks.set(id, rec);
      return rec;
    },
    async startSubTask(taskId) {
      const t = findOrThrow(taskId);
      const upd: SubTaskRecord = { ...t, status: 'running', updatedAt: touchNow() };
      tasks.set(taskId, upd);
      return upd;
    },
    async cancelSubTask(taskId) {
      const t = findOrThrow(taskId);
      const upd: SubTaskRecord = { ...t, status: 'cancelled', updatedAt: touchNow() };
      tasks.set(taskId, upd);
      return upd;
    },
    async getSubTasks(parentId) {
      return [...tasks.values()].filter((t) => t.parentId === parentId);
    },
    async getSessionSubTasks(sessionId) {
      return [...tasks.values()].filter((t) => t.sessionId === sessionId);
    },
    async getActiveSubTasks() {
      return [...tasks.values()].filter((t) => isActive(t.status));
    },
    async teamFanOut({ sessionId, title, items }) {
      const fanOutId = `fan-${Math.random().toString(36).slice(2, 10)}`;
      const fanItems: TeamFanOut['items'] = [];
      for (const it of items) {
        const id = `task-${Math.random().toString(36).slice(2, 10)}`;
        const now = touchNow();
        const rec: SubTaskRecord = {
          taskId: id,
          sessionId,
          title: `${title} · ${it.role}`,
          description: it.brief,
          owner: it.role,
          parentId: fanOutId,
          status: 'pending',
          role: it.role,
          brief: it.brief,
          fanOutId,
          createdAt: now,
          updatedAt: now,
        };
        tasks.set(id, rec);
        fanItems.push({ taskId: id, status: 'pending', role: it.role, brief: it.brief });
      }
      const fan: TeamFanOut = {
        fanOutId,
        sessionId,
        title,
        items: fanItems,
        createdAt: touchNow(),
      };
      fanOuts.set(fanOutId, fan);
      return fan;
    },
    async teamStatus(fanOutId) {
      const fan = fanOuts.get(fanOutId);
      if (!fan) {
        return {
          fanOutId,
          phase: 'idle' as const,
          aggregates: { total: 0, pending: 0, running: 0, completed: 0, cancelled: 0, failed: 0 },
        };
      }
      const related = [...tasks.values()].filter((t) => t.fanOutId === fanOutId);
      const agg = {
        total: related.length,
        pending: 0,
        running: 0,
        completed: 0,
        cancelled: 0,
        failed: 0,
      };
      for (const t of related) agg[t.status] += 1;
      let phase: TeamStatus['phase'] = 'running';
      if (agg.total === 0) phase = 'idle';
      else if (agg.completed + agg.cancelled + agg.failed === agg.total) phase = 'complete';
      return { fanOutId, phase, aggregates: agg };
    },
  };
}

// ============================================================================
// (B) Adviser 只读顾问生态
// ============================================================================
// (B) Adviser 生态 — 已按"放弃 + 清理脚手架"决策移除。
// 此前的种子领域顾问（codex-domain/shell-adviser/data-research）只是连接/同意占位，
// 无实际 spawn/报告，且与渲染层 SubAgentDiagnostic 协议不匹配。adviser 通道改为
// 在 registerAgentCompatBridgeIpc 中 fail-closed（返回空/不可用），见下方注册处。

// ============================================================================
// (C) WorkspaceMode 三档 + (A) listKernels 内核身份 + (E) 杂项
// ============================================================================
export type WorkspaceMode = 'guided' | 'strict' | 'autonomous-sandbox';
const WORKSPACE_MODES: readonly WorkspaceMode[] = ['guided', 'strict', 'autonomous-sandbox'];

export interface WorkspaceModeCompatHandler {
  get(): Promise<WorkspaceMode>;
  set(mode: WorkspaceMode): Promise<{ mode: WorkspaceMode; authority: 'oriaCore' }>;
}

export function buildAgentWorkspaceCompatHandler(): WorkspaceModeCompatHandler {
  let mode: WorkspaceMode = 'guided';
  return {
    async get() {
      return mode;
    },
    async set(next) {
      if (!WORKSPACE_MODES.includes(next as WorkspaceMode)) {
        throw new TypeError(
          `Invalid workspaceMode: ${String(next)}. Must be one of: ${WORKSPACE_MODES.join(', ')}`
        );
      }
      mode = next as WorkspaceMode;
      return { mode, authority: 'oriaCore' };
    },
  };
}

export interface KernelDescriptor {
  id: string;
  type: 'oriaCore' | 'native' | string;
  status: 'ready' | 'degraded' | 'offline';
  version?: string;
  commit?: string;
  health: { diagnosticsAvailable: boolean; notes?: string[] };
}

export function buildAgentListKernelsCompatHandler(
  identity: { version?: string; commit?: string } | null | undefined
) {
  return async function listKernelsCompatHandler(): Promise<KernelDescriptor[]> {
    return [
      {
        id: 'oria-core-gateway',
        type: 'oriaCore',
        status: 'ready',
        version: identity?.version,
        commit: identity?.commit,
        health: {
          diagnosticsAvailable: true,
          notes: [
            'Oria Engine v0.20.5+ JSON-RPC connected. Legacy AgentBridge NOT active in Oria Engine authority.',
          ],
        },
      },
    ];
  };
}

export interface EvaluatorModelRecord {
  providerId: string;
  modelId: string;
  authority: 'oriaCore';
  updatedAt: string;
}
export type EvaluatorModelInput = string | { providerId: string; modelId: string };
export interface EvaluatorModelCompatHandler {
  get(): Promise<EvaluatorModelRecord>;
  set(input: EvaluatorModelInput): Promise<EvaluatorModelRecord & { ok: true }>;
}
export function buildAgentEvaluatorModelCompatHandler(
  storageFile = path.join(app.getPath('userData'), 'oria-core-evaluator-model.json')
): EvaluatorModelCompatHandler {
  return {
    async get() {
      try {
        let contents: string;
        try {
          contents = await readFile(storageFile, 'utf8');
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
            path.basename(storageFile) !== 'oria-core-evaluator-model.json'
          )
            throw error;
          contents = await readFile(
            path.join(path.dirname(storageFile), 'hermes-evaluator-model.json'),
            'utf8'
          );
        }
        const saved: unknown = JSON.parse(contents);
        if (
          saved &&
          typeof saved === 'object' &&
          'providerId' in saved &&
          typeof saved.providerId === 'string' &&
          'modelId' in saved &&
          typeof saved.modelId === 'string' &&
          'updatedAt' in saved &&
          typeof saved.updatedAt === 'string'
        ) {
          return {
            providerId: saved.providerId,
            modelId: saved.modelId,
            authority: 'oriaCore',
            updatedAt: saved.updatedAt,
          };
        }
        throw new TypeError('Invalid evaluator model settings');
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
        return { providerId: '', modelId: '', authority: 'oriaCore', updatedAt: '' };
      }
    },
    async set(input) {
      const selection = typeof input === 'string' ? { providerId: '', modelId: input } : input;
      if (
        !selection ||
        typeof selection.providerId !== 'string' ||
        typeof selection.modelId !== 'string'
      ) {
        throw new TypeError('Invalid evaluator model selection');
      }
      const next: EvaluatorModelRecord = {
        providerId: selection.providerId,
        modelId: selection.modelId,
        authority: 'oriaCore',
        updatedAt: new Date().toISOString(),
      };
      await mkdir(path.dirname(storageFile), { recursive: true });
      const temporaryFile = `${storageFile}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporaryFile, JSON.stringify(next, null, 2), 'utf8');
        await rename(temporaryFile, storageFile);
      } finally {
        await rm(temporaryFile, { force: true });
      }
      return { ok: true, ...next };
    },
  };
}

export interface CompatThreadTodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}
export interface CompatThreadTodoList {
  items: CompatThreadTodoItem[];
  updatedAt: string;
}
export interface ThreadTodoCompatHandler {
  get(sessionId: string): Promise<CompatThreadTodoList>;
  replace(sessionId: string, todos: CompatThreadTodoItem[]): Promise<CompatThreadTodoList>;
}
export function buildAgentThreadTodoCompatHandler(): ThreadTodoCompatHandler {
  const store = new Map<string, CompatThreadTodoList>();
  const clone = (list: CompatThreadTodoList): CompatThreadTodoList => ({
    items: list.items.map((item) => ({ ...item })),
    updatedAt: list.updatedAt,
  });
  return {
    async get(sessionId) {
      return clone(store.get(sessionId) ?? { items: [], updatedAt: '' });
    },
    async replace(sessionId, todos) {
      if (
        !Array.isArray(todos) ||
        todos.some(
          (item) =>
            !item ||
            typeof item !== 'object' ||
            typeof item.id !== 'string' ||
            typeof item.content !== 'string' ||
            !['pending', 'in_progress', 'completed'].includes(item.status)
        )
      ) {
        throw new TypeError('Invalid thread todo items');
      }
      const next: CompatThreadTodoList = {
        items: todos.map(({ id, content, status }) => ({ id, content, status })),
        updatedAt: new Date().toISOString(),
      };
      store.set(sessionId, next);
      return clone(next);
    },
  };
}

// ============================================================================
// registerAgentCompatBridgeIpc: 汇总注册 + teardown 清理
// ============================================================================
type Registration = Disposable;
type ChannelCleanups = Array<() => void>;

/**
 * Module-level channel registry. registerOriaCoreRuntimeIpc() can be invoked twice in
 * the same process during boot (once from the shared IPC registration route, once from
 * lifecycle.ts's explicit compose call), which would cause "Attempted to register a
 * second handler" fatal errors. We use this Set + skip semantics inside registerOnce so
 * that only the FIRST registration wins (and the same registerAgentCompatBridgeIpc
 * returns a no-op teardown on the redundant call).
 */
const REGISTERED_CHANNELS = new Set<string>();

function registerOnce<Arguments extends unknown[]>(
  channel: string,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: Arguments) => Promise<unknown>
): () => void {
  if (REGISTERED_CHANNELS.has(channel)) {
    // Already registered by a prior bridge call → skip (replace semantics no longer needed
    // because the first registration already replaced any SubAgent fail-closed stub).
    return () => {
      /* no-op: first owner will handle teardown via its cleanups list */
    };
  }
  // NOTE: ipcMain.listenerCount() only counts ipcMain.on() / ipcMain.once() event
  // listeners — it DOES NOT reflect ipcMain.handle() registrations. So we cannot
  // pre-detect the fail-closed stub handlers registered by registerSubAgentFailClosedIpc.
  // We therefore attempt handle() first, and when Electron throws
  // "Attempted to register a second handler", we removeHandler() and retry once.
  let handled = false;
  try {
    ipcMain.handle(channel, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) =>
      handler(event, ...(args as unknown as Arguments))
    );
    handled = true;
  } catch (firstErr: unknown) {
    const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (!/register a second handler/i.test(msg)) {
      throw firstErr;
    }
    // Remove the incumbent handler (either a SubAgent fail-closed stub or a
    // duplicated bridge registration) and retry once.
    try {
      ipcMain.removeHandler(channel);
    } catch {
      /* no-op */
    }
    try {
      ipcMain.handle(channel, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) =>
        handler(event, ...(args as unknown as Arguments))
      );
      handled = true;
    } catch (secondErr: unknown) {
      // Last-resort: if the retry also fails (e.g. channel in different registration
      // API surface), log and emit a clear error rather than crashing the boot.
      console.error(
        `[agentCompatBridge] FATAL: cannot register ${channel} after removeHandler retry. ` +
          'Compat bridge handler registration aborted — renderer will fall back to previous handler.',
        secondErr
      );
    }
  }
  if (!handled) {
    // No handler got placed → don't add to REGISTERED_CHANNELS, teardown is no-op.
    return () => {
      /* no-op */
    };
  }
  REGISTERED_CHANNELS.add(channel);
  return () => {
    if (REGISTERED_CHANNELS.has(channel)) {
      REGISTERED_CHANNELS.delete(channel);
      try {
        ipcMain.removeHandler(channel);
      } catch {
        /* no-op */
      }
    }
  };
}

/**
 * 在 Hermes 权威模式注册 Legacy agent:* 兼容通道（2 基础 + 4 亮点 + 杂项）。
 * 调用点：electron/modules/oria-engine/ipc.ts → registerOriaCoreRuntimeIpc 末尾。
 * 返回 teardown：生命周期 teardown 时移除所有 handler，避免热重载/单测残留。
 */
export function registerAgentCompatBridgeIpc(
  service: AgentCompatServicePort,
  workspace = buildAgentWorkspaceCompatHandler()
): () => void {
  const sendMessageHandler = buildAgentSendMessageCompatHandler(service);
  const configureHandler = buildAgentConfigureCompatHandler(service);
  const goals = buildAgentGoalCompatHandlers();
  const subs = buildAgentSubTaskCompatHandlers();
  const listKernels = buildAgentListKernelsCompatHandler(service);
  const evaluator = buildAgentEvaluatorModelCompatHandler();
  const todos = buildAgentThreadTodoCompatHandler();

  const cleanups: ChannelCleanups = [];

  // Base (2)
  cleanups.push(
    registerOnce('agent:send-message', async (event, input: CompatSendMessageInput) =>
      sendMessageHandler(input, event.sender.id)
    ),
    registerOnce('agent:configure', async (_e, cfg: CompatConfigureInput) => configureHandler(cfg))
  );

  // (D) Goal (3)
  cleanups.push(
    registerOnce('agent:goal-set', async (_e, sessionId: string, input: Partial<GoalRecord>) =>
      goals.set(sessionId, input)
    ),
    registerOnce('agent:goal-get', async (_e, sessionId: string) => goals.get(sessionId)),
    registerOnce('agent:goal-clear', async (_e, sessionId: string) => goals.clear(sessionId))
  );

  // (F) SubTask + Team (8)
  cleanups.push(
    registerOnce(
      'agent:create-sub-task',
      async (_e, input: Parameters<SubTaskCompatHandlers['createSubTask']>[0]) =>
        subs.createSubTask(input)
    ),
    registerOnce('agent:start-sub-task', async (_e, taskId: string) => subs.startSubTask(taskId)),
    registerOnce('agent:cancel-sub-task', async (_e, taskId: string) => subs.cancelSubTask(taskId)),
    registerOnce('agent:get-sub-tasks', async (_e, parentId: string) => subs.getSubTasks(parentId)),
    registerOnce('agent:get-session-sub-tasks', async (_e, sessionId: string) =>
      subs.getSessionSubTasks(sessionId)
    ),
    registerOnce('agent:get-active-sub-tasks', async (_e) => subs.getActiveSubTasks()),
    registerOnce(
      'agent:team-fan-out',
      async (_e, input: Parameters<SubTaskCompatHandlers['teamFanOut']>[0]) =>
        subs.teamFanOut(input)
    ),
    registerOnce('agent:team-status', async (_e, fanOutId: string) => subs.teamStatus(fanOutId))
  );

  // (B) Adviser 生态 — 已放弃：通道 fail-closed，返回空列表/不可用，避免渲染层
  // 拿到坏结构（此前种子领域顾问与 SubAgentDiagnostic 协议不匹配）。
  cleanups.push(
    registerOnce('agent:list-advisers', async () => ({ advisers: [] })),
    registerOnce('agent:connect-adviser', async () => ({
      ok: false,
      code: 'NOT_READY' as const,
      error: 'Adviser 生态已停用',
    })),
    registerOnce('agent:choose-adviser-path', async () => ({
      ok: false,
      code: 'NOT_READY' as const,
      error: 'Adviser 生态已停用',
    })),
    registerOnce('agent:acknowledge-adviser', async () => ({
      ok: false,
      code: 'NOT_READY' as const,
      error: 'Adviser 生态已停用',
    }))
  );

  // (C) Workspace + (A) Kernels + Evaluator + Thread-todos (6)
  cleanups.push(
    registerOnce('agent:set-workspace-mode', async (_e, mode: WorkspaceMode) =>
      workspace.set(mode)
    ),
    registerOnce('agent:get-workspace-mode', async () => workspace.get()),
    registerOnce('agent:list-kernels', async () => listKernels()),
    registerOnce('agent:get-kernel-diagnostics', async () => {
      const ks = await listKernels();
      return {
        at: new Date().toISOString(),
        kernels: ks.map((k) => ({ id: k.id, status: k.status, health: k.health })),
      };
    }),
    registerOnce(
      'agent:set-evaluator-model',
      async (_e, input: Parameters<EvaluatorModelCompatHandler['set']>[0]) => evaluator.set(input)
    ),
    registerOnce('agent:get-evaluator-model', async () => evaluator.get()),
    registerOnce('agent:get-thread-todos', async (_e, sessionId: string) => todos.get(sessionId)),
    registerOnce(
      'agent:replace-thread-todos',
      async (event, sessionId: string, items: CompatThreadTodoItem[]) => {
        const saved = await todos.replace(sessionId, items);
        if (windowRegistryService.isSessionAuthorized(event.sender.id, sessionId)) {
          windowRegistryService.sendToSession(sessionId, 'agent:thread-todos-changed', {
            sessionId,
            todos: saved,
          });
        }
        return saved;
      }
    )
  );

  // Cancel / Steer / Resume (3)
  cleanups.push(
    registerOnce('agent:cancel', async (event, sessionId: string) => {
      if (!service.cancelAllActivePrompts) return { ok: false, error: 'unavailable' };
      try {
        await service.cancelAllActivePrompts(sessionId, event.sender?.id);
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
      return { ok: true, cancelled: true, authority: 'oriaCore', sessionId };
    }),
    registerOnce('agent:steer-active-run', async (event, sessionId: string, guidance: string) => {
      if (!service.continueTurn) return { ok: false, error: 'unavailable' };
      try {
        if (typeof guidance !== 'string' || !guidance.trim())
          return { ok: false, error: 'Steering guidance is required.' };
        await service.continueTurn(sessionId, {
          prompt: `[steer] ${guidance}`,
          ...(event.sender ? { senderId: event.sender.id } : {}),
        });
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
      return { ok: true, steered: true, queued: true, authority: 'oriaCore', sessionId, guidance };
    }),
    registerOnce(
      'agent:resume-active-run',
      async (event, sessionId: string, resumeHint?: string) => {
        if (!service.continueTurn) return { ok: false, error: 'unavailable' };
        try {
          if (resumeHint !== undefined && typeof resumeHint !== 'string')
            return { ok: false, error: 'Invalid resume hint.' };
          await service.continueTurn(sessionId, {
            prompt: resumeHint?.trim() ? resumeHint : '[resume]',
            ...(event.sender ? { senderId: event.sender.id } : {}),
          });
        } catch (cause) {
          return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
        }
        return { ok: true, resumed: true, authority: 'oriaCore', sessionId };
      }
    )
  );

  return function unregisterAgentCompatBridgeIpc() {
    for (const fn of cleanups.slice().reverse()) fn();
  };
}

// 给 tests 当 nominal type 用（避免重复声明类型、保证 test 与实现对齐）
export type { Registration };
