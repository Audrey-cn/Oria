import { BrowserWindow, ipcMain, webContents } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { ch } from '../../shared/ipc-channels';
import type { BotGoalsApi, GroupGoalRecord } from '../../shared/bot-goals';
import { recordRsiRoutineTaskSettlement } from '../rsi/routine-evolve';
import { windowRegistryService } from '../window-registry';
import { onBotClaimChanged } from '../rpe-workflow/bot-owner';
import type { AgentTaskProposal, AgentTaskProposalDecision } from '../../shared/bot-task-ledger';
import type { AgentTaskPort, AgentTaskProposalStore } from './agent-tasks';
import type { BotTaskLedgerService, ResolveApprovalOptions } from './service';
import type {
  BotTaskApprovalDecision,
  BotTaskLedgerChange,
  BotTaskListFilter,
  BotTaskRecord,
  CreateBotTaskInput,
} from './types';

export type BotTaskLedgerIpcService = Pick<
  BotTaskLedgerService,
  'getTask' | 'getOverview' | 'listTasks' | 'getTaskEvents' | 'acknowledgeDelivery' | 'subscribe'
>;

/** The execution controls must change both the ledger and the live executor. */
export interface BotTaskLedgerIpcRunner {
  submitAndRun(input: CreateBotTaskInput): Promise<BotTaskRecord>;
  cancelTask(taskId: string, reason?: string): Promise<BotTaskRecord>;
  pauseTask(taskId: string, reason?: string): Promise<BotTaskRecord>;
  resumeTask(taskId: string): Promise<BotTaskRecord>;
  steerTask?(
    taskId: string,
    text: string
  ): Promise<{ task: BotTaskRecord; deliveredLive: boolean }>;
  refreshClaimReceipt?(taskId: string): void;
  retryTask?(taskId: string): Promise<{ ok: true; task: BotTaskRecord }>;
  resolveApproval(
    taskId: string,
    approvalId: string,
    decision: BotTaskApprovalDecision,
    options?: ResolveApprovalOptions
  ): Promise<BotTaskRecord>;
}

/** Agent-requested starts and cancels, held until the user confirms them in the UI. */
export interface BotTaskAgentRequests {
  port: AgentTaskPort;
  proposals: AgentTaskProposalStore;
}

interface Dependencies {
  ledger: BotTaskLedgerIpcService;
  runner: BotTaskLedgerIpcRunner;
  goals?: BotGoalsApi;
  agentTasks?: BotTaskAgentRequests;
  dispose(): void;
}
let dependencies: Dependencies | undefined;
let disposeRegistration: (() => void) | undefined;

function requireMainWindow(event: Pick<IpcMainInvokeEvent, 'sender'>): void {
  const sender = event?.sender;
  if (
    !sender ||
    sender.isDestroyed() ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
  const window = BrowserWindow.fromWebContents(sender);
  if (!window || window.isDestroyed()) throw new Error('Main window access required.');
}

function requireDependencies(): Dependencies {
  if (!dependencies) throw new Error('Bot task ledger is not configured.');
  return dependencies;
}

export async function getBotTaskForReview(event: IpcMainInvokeEvent, taskId: string) {
  requireMainWindow(event);
  const current = requireDependencies();
  const task = await current.ledger.getTask(taskId);
  requireMainWindow(event);
  if (current !== dependencies || task?.id !== taskId) throw new Error('Bot task is unavailable.');
  return task;
}

export async function checkBotReceipt(event: IpcMainInvokeEvent, taskId: string) {
  const task = await getBotTaskForReview(event, taskId);
  const { runner } = requireDependencies();
  const session = task.delivery?.oracleCheck?.session;
  if (
    !runner.refreshClaimReceipt ||
    !session ||
    task.status !== 'completed' ||
    task.backend !== 'oriaCore' ||
    session.sessionId !== task.sessionId
  )
    throw new Error('A bound Bot task is required.');
  runner.refreshClaimReceipt(taskId);
}

function requireGoals(): BotGoalsApi {
  const goals = requireDependencies().goals;
  if (!goals) throw new Error('Bot goals store is not configured.');
  return goals;
}

function broadcastChange(change: BotTaskLedgerChange): void {
  for (const entry of windowRegistryService.getAll()) {
    if (entry.type !== 'main') continue;
    const sender = webContents.fromId(entry.webContentsId);
    if (!sender || sender.isDestroyed()) continue;
    const window = BrowserWindow.fromWebContents(sender);
    if (!window || window.isDestroyed()) continue;
    try {
      sender.send(ch('bot-task:changed'), change);
    } catch {
      // A window may close between the liveness check and delivery.
    }
  }
}

function broadcastProposals(pending: AgentTaskProposal[]): void {
  for (const entry of windowRegistryService.getAll()) {
    if (entry.type !== 'main') continue;
    const sender = webContents.fromId(entry.webContentsId);
    if (!sender || sender.isDestroyed()) continue;
    try {
      sender.send(ch('bot-task:agent-proposal'), pending);
    } catch {
      // A window may close between the liveness check and delivery.
    }
  }
}

/** Bind services after lifecycle composition; replacing a binding releases its listener. */
export function configureBotTaskLedgerIpc(
  ledger: BotTaskLedgerIpcService,
  runner: BotTaskLedgerIpcRunner,
  goals?: BotGoalsApi,
  agentTasks?: BotTaskAgentRequests
): () => void {
  dependencies?.dispose();
  const unsubscribe = ledger.subscribe(broadcastChange);
  const unsubscribeProposals = agentTasks?.proposals.subscribe(broadcastProposals);
  const unsubscribeClaims = onBotClaimChanged((id) => runner.refreshClaimReceipt?.(id));
  const retryTask = runner.retryTask?.bind(runner);
  if (retryTask) {
    ipcMain.handle(ch('bot-task-runner:retry-task'), async (event, taskId: string) => {
      requireMainWindow(event);
      return retryTask(taskId);
    });
  }
  const configured: Dependencies = {
    ledger,
    runner,
    goals,
    agentTasks,
    dispose() {
      if (dependencies !== configured) return;
      dependencies = undefined;
      unsubscribe();
      unsubscribeProposals?.();
      unsubscribeClaims();
      if (retryTask) ipcMain.removeHandler(ch('bot-task-runner:retry-task'));
    },
  };
  dependencies = configured;
  return configured.dispose;
}

/** Handlers can be registered before the ledger and runner have been constructed. */
export function registerBotTaskLedgerIpc(
  ledger?: BotTaskLedgerIpcService,
  runner?: BotTaskLedgerIpcRunner,
  goals?: BotGoalsApi
): () => void {
  if ((ledger === undefined) !== (runner === undefined)) {
    throw new Error('Bot task ledger and runner must be configured together.');
  }
  disposeRegistration?.();
  if (ledger && runner) configureBotTaskLedgerIpc(ledger, runner, goals);

  ipcMain.handle(ch('bot-goals:list'), async (event) => {
    requireMainWindow(event);
    return requireGoals().list();
  });
  ipcMain.handle(
    ch('bot-goals:save'),
    async (event, roomId: string, goal: GroupGoalRecord, expectedVersion?: number) => {
      requireMainWindow(event);
      return requireGoals().save(roomId, goal, expectedVersion);
    }
  );
  ipcMain.handle(ch('bot-goals:remove'), async (event, roomId: string) => {
    requireMainWindow(event);
    return requireGoals().remove(roomId);
  });

  ipcMain.handle(ch('bot-task:create'), async (event, input: CreateBotTaskInput) => {
    requireMainWindow(event);
    return requireDependencies().runner.submitAndRun(input);
  });
  ipcMain.handle(ch('bot-task:overview'), async (event) => {
    requireMainWindow(event);
    return requireDependencies().ledger.getOverview();
  });
  ipcMain.handle(ch('bot-task:list'), async (event, filter?: BotTaskListFilter) => {
    requireMainWindow(event);
    return requireDependencies().ledger.listTasks(filter);
  });
  ipcMain.handle(ch('bot-task:get'), async (event, taskId: string) => {
    requireMainWindow(event);
    return requireDependencies().ledger.getTask(taskId);
  });
  ipcMain.handle(ch('bot-task:events'), async (event, taskId: string) => {
    requireMainWindow(event);
    return requireDependencies().ledger.getTaskEvents(taskId);
  });
  ipcMain.handle(ch('bot-task:cancel'), async (event, taskId: string, reason?: string) => {
    requireMainWindow(event);
    return requireDependencies().runner.cancelTask(taskId, reason);
  });
  ipcMain.handle(ch('bot-task:pause'), async (event, taskId: string, reason?: string) => {
    requireMainWindow(event);
    return requireDependencies().runner.pauseTask(taskId, reason);
  });
  ipcMain.handle(ch('bot-task:resume'), async (event, taskId: string) => {
    requireMainWindow(event);
    return requireDependencies().runner.resumeTask(taskId);
  });
  ipcMain.handle(ch('bot-task:steer'), async (event, taskId: string, text: string) => {
    requireMainWindow(event);
    const runner = requireDependencies().runner;
    if (!runner.steerTask) throw new Error('Bot task steering is unavailable.');
    return runner.steerTask(taskId, text);
  });
  ipcMain.handle(
    ch('bot-task:resolve-approval'),
    async (
      event,
      taskId: string,
      approvalId: string,
      decision: BotTaskApprovalDecision,
      noteOrOptions?: string | ResolveApprovalOptions
    ) => {
      requireMainWindow(event);
      const options = typeof noteOrOptions === 'string' ? { note: noteOrOptions } : noteOrOptions;
      return requireDependencies().runner.resolveApproval(taskId, approvalId, decision, options);
    }
  );
  ipcMain.handle(ch('bot-task:agent-proposals'), async (event) => {
    requireMainWindow(event);
    return requireDependencies().agentTasks?.proposals.pending() ?? [];
  });
  ipcMain.handle(
    ch('bot-task:agent-proposal-resolve'),
    async (event, id: string, decision: AgentTaskProposalDecision) => {
      requireMainWindow(event);
      if (typeof id !== 'string' || (decision !== 'confirmed' && decision !== 'dismissed'))
        throw new Error('Invalid proposal decision.');
      const agentTasks = requireDependencies().agentTasks;
      if (!agentTasks) return { ok: false, status: 'unknown' as const };
      return agentTasks.port.resolve(id, decision);
    }
  );
  ipcMain.handle(ch('bot-task:acknowledge'), async (event, taskId: string) => {
    requireMainWindow(event);
    const task = await requireDependencies().ledger.acknowledgeDelivery(taskId);
    void recordRsiRoutineTaskSettlement(task);
    return task;
  });

  const dispose = () => {
    if (disposeRegistration !== dispose) return;
    disposeRegistration = undefined;
    dependencies?.dispose();
    for (const channel of [
      'bot-goals:list',
      'bot-goals:save',
      'bot-goals:remove',
      'bot-task:create',
      'bot-task:list',
      'bot-task:overview',
      'bot-task:get',
      'bot-task:events',
      'bot-task:cancel',
      'bot-task:pause',
      'bot-task:resume',
      'bot-task:steer',
      'bot-task:resolve-approval',
      'bot-task:acknowledge',
      'bot-task:agent-proposals',
      'bot-task:agent-proposal-resolve',
    ])
      ipcMain.removeHandler(channel);
  };
  disposeRegistration = dispose;
  return dispose;
}
