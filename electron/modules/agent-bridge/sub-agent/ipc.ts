import { ipcMain } from 'electron';
import { z } from 'zod';
import { subAgentCoordinator } from './coordinator';
import type { SubAgentRole, TeamFanOutRequest } from './types';
import { wrapIpcHandler } from '../../../ipc/ipc-logger';
import { windowRegistryService } from '../../window-registry';

const CHANNEL_CREATE = 'agent:create-sub-task';
const CHANNEL_START = 'agent:start-sub-task';
const CHANNEL_CANCEL = 'agent:cancel-sub-task';
const CHANNEL_GET_TASKS = 'agent:get-sub-tasks';
const CHANNEL_GET_SESSION_TASKS = 'agent:get-session-sub-tasks';
const CHANNEL_GET_ACTIVE = 'agent:get-active-sub-tasks';
const CHANNEL_TEAM_FAN_OUT = 'agent:team-fan-out';
const CHANNEL_TEAM_STATUS = 'agent:team-status';

type SubAgentIpcEvent = {
  sender: { id: number; isDestroyed?: () => boolean };
};

const idSchema = z.string().trim().min(1).max(256);
const roleSchema = z.enum(['coordinator', 'worker', 'reviewer']);
const createSchema = z.tuple([
  roleSchema,
  z.string().trim().min(1).max(500),
  z.string().trim().min(1).max(100_000),
  idSchema.optional(),
  z.string().trim().min(1).max(4_096).optional(),
  idSchema.optional(),
]);

function isMainWindow(event: SubAgentIpcEvent): boolean {
  return (
    event.sender.isDestroyed?.() !== true &&
    windowRegistryService.getByWebContentsId(event.sender.id)?.type === 'main'
  );
}

function assertSessionAccess(event: SubAgentIpcEvent, sessionId?: string): void {
  if (isMainWindow(event)) return;
  if (
    !sessionId ||
    event.sender.isDestroyed?.() === true ||
    !windowRegistryService.isSessionAuthorized(event.sender.id, sessionId)
  ) {
    throw new Error('Unauthorized sub-agent session access.');
  }
}

function assertTaskAccess(event: SubAgentIpcEvent, taskId: string): void {
  const task = subAgentCoordinator.getTask(taskId);
  if (!task) throw new Error(`Sub-agent task "${taskId}" not found.`);
  assertSessionAccess(event, task.parentSessionId);
}

export function registerSubAgentIpc() {
  ipcMain.handle(
    CHANNEL_CREATE,
    async (
      event,
      role: SubAgentRole,
      description: string,
      prompt: string,
      parentTaskId?: string,
      projectContext?: string,
      parentSessionId?: string
    ) => {
      try {
        const parsed = createSchema.parse([
          role,
          description,
          prompt,
          parentTaskId,
          projectContext,
          parentSessionId,
        ]);
        assertSessionAccess(event, parsed[5] ?? subAgentCoordinator.getParentSessionId());
        if (parsed[3]) assertTaskAccess(event, parsed[3]);
        return await subAgentCoordinator.createTaskDurable(...parsed);
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Failed to create sub-task' };
      }
    }
  );

  ipcMain.handle(CHANNEL_START, async (event, taskId: string) => {
    try {
      const parsed = idSchema.parse(taskId);
      assertTaskAccess(event, parsed);
      await subAgentCoordinator.startTask(parsed);
      return subAgentCoordinator.getTask(parsed);
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to start sub-task' };
    }
  });

  ipcMain.handle(CHANNEL_CANCEL, async (event, taskId: string) => {
    try {
      const parsed = idSchema.parse(taskId);
      assertTaskAccess(event, parsed);
      const result = await subAgentCoordinator.cancelTask(parsed);
      return { cancelled: result.cancelledTasks > 0, ...result };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to cancel sub-task' };
    }
  });

  ipcMain.handle(CHANNEL_GET_TASKS, async (event, parentTaskId: string) => {
    try {
      const parsed = idSchema.parse(parentTaskId);
      assertTaskAccess(event, parsed);
      return subAgentCoordinator.getTasksByParent(parsed);
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to get sub-tasks' };
    }
  });

  ipcMain.handle(CHANNEL_GET_SESSION_TASKS, async (event, parentSessionId: string) => {
    try {
      const parsed = idSchema.parse(parentSessionId);
      assertSessionAccess(event, parsed);
      return await subAgentCoordinator.getTasksByParentSessionDurable(parsed);
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to get session sub-tasks' };
    }
  });

  ipcMain.handle(CHANNEL_GET_ACTIVE, async (event) => {
    try {
      if (!isMainWindow(event)) throw new Error('Main window access required.');
      return subAgentCoordinator.getActiveTasks();
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Failed to get active sub-tasks' };
    }
  });

  // ── Team coordination channels ─────────────────────────────────────────

  ipcMain.handle(
    CHANNEL_TEAM_FAN_OUT,
    wrapIpcHandler(CHANNEL_TEAM_FAN_OUT, async (event, request: TeamFanOutRequest) => {
      if (!request || typeof request !== 'object') {
        throw new Error('Invalid fan-out request.');
      }
      if (!Array.isArray(request.subtasks) || request.subtasks.length === 0) {
        throw new Error('fanOut requires at least one subtask.');
      }
      if (request.subtasks.length > 5) {
        throw new Error('fanOut supports at most 5 subtasks.');
      }
      assertSessionAccess(event, request.parentSessionId);
      for (const sub of request.subtasks) {
        if (!sub.label || !sub.prompt) {
          throw new Error('Each subtask must have a label and prompt.');
        }
      }
      return subAgentCoordinator.fanOut(request);
    })
  );

  ipcMain.handle(
    CHANNEL_TEAM_STATUS,
    wrapIpcHandler(CHANNEL_TEAM_STATUS, async (event, teamId?: string) => {
      if (!isMainWindow(event)) throw new Error('Main window access required.');
      if (teamId && typeof teamId === 'string') {
        return (
          subAgentCoordinator.getTeamStatus(teamId) ?? { error: `Team "${teamId}" not found.` }
        );
      }
      return subAgentCoordinator.getAllTeams();
    })
  );
}

/**
 * Hermes-authority mode does not run the legacy agent-bridge sub-agent stack,
 * but the renderer still polls the session-sub-task surface (and may cancel a
 * task). Register fail-closed handlers so those calls resolve to safe empty
 * values instead of surfacing "No handler registered" from Electron.
 */
export function registerSubAgentFailClosedIpc() {
  const unavailable = { error: 'Legacy sub-agent IPC is unavailable under Oria authority' };
  ipcMain.handle(CHANNEL_CREATE, async () => unavailable);
  ipcMain.handle(CHANNEL_START, async () => unavailable);
  ipcMain.handle(CHANNEL_CANCEL, async () => ({ cancelled: false }));
  ipcMain.handle(CHANNEL_GET_TASKS, async () => []);
  ipcMain.handle(CHANNEL_GET_SESSION_TASKS, async () => []);
  ipcMain.handle(CHANNEL_GET_ACTIVE, async () => []);
  ipcMain.handle(CHANNEL_TEAM_FAN_OUT, async () => unavailable);
  ipcMain.handle(CHANNEL_TEAM_STATUS, async () => unavailable);
}
