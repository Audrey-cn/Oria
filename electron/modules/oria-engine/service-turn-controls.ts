import { isScopedRpeTurn } from '../../shared/rpe-natural-intent';
import { type OriaCoreRpcMethod } from './protocol';
import { OriaCoreJsonRpcError } from './json-rpc-client';
import { OriaCoreTurnQueueConflictError } from './service-types';
import type { OriaCoreRuntimeService, OriaCoreSupervisorPort } from './service-types';
import {
  object,
  runtimeProfile,
  turnQueueSnapshot,
  goalCommandReceipt,
  goalSetReceipt,
  permissionModeState,
} from './service-parsers';
import { assertOriaCoreTurnQueueOwner as assertTurnQueueOwner } from './service-session-targets';
import type { OriaCoreDurableSessionTarget } from './service-session-targets';
type OriaCoreTurnControlService = Pick<
  OriaCoreRuntimeService,
  | 'getGoalStatus'
  | 'setGoal'
  | 'draftGoal'
  | 'pauseGoal'
  | 'resumeGoal'
  | 'clearGoal'
  | 'getPermissionMode'
  | 'setPermissionMode'
  | 'listTurnQueue'
  | 'enqueueTurn'
  | 'editQueuedTurn'
  | 'moveQueuedTurn'
  | 'removeQueuedTurn'
  | 'sendQueuedTurnNow'
  | 'pauseTurnQueue'
  | 'resumeTurnQueue'
>;

export function createOriaCoreTurnControlService({
  supervisor,
  desktopQueueContext,
  queueWindowId,
  ownedDurableSessionTarget,
  hasOwner,
  liveSessionId,
  requireOwner,
  liveSessionProfileParams,
}: {
  supervisor: OriaCoreSupervisorPort;
  desktopQueueContext: boolean;
  queueWindowId: (ownerId: number) => string;
  ownedDurableSessionTarget: (ownerId: number, sessionId: string) => OriaCoreDurableSessionTarget;
  hasOwner: (sessionId: string, ownerId: number) => boolean;
  liveSessionId: (sessionId: string) => string;
  requireOwner: (ownerId: number, sessionId: string) => void;
  liveSessionProfileParams: (sessionId: string) => { profile?: string };
}): OriaCoreTurnControlService {
  const requestTurnQueue = async (
    ownerId: number,
    sessionId: string,
    method: OriaCoreRpcMethod,
    params: Record<string, unknown> = {}
  ) => {
    const target = ownedDurableSessionTarget(ownerId, sessionId);
    const queueOwnerParams =
      method === 'session.queue.list' && !hasOwner(target.ownershipSessionId, ownerId)
        ? { stored_session_id: target.storedSessionId }
        : { session_id: liveSessionId(target.ownershipSessionId) };
    const bindWindow =
      (desktopQueueContext || params.oria_queue_context !== undefined) &&
      ['session.queue.enqueue', 'session.queue.resume', 'session.queue.send_now'].includes(method);
    if (bindWindow) requireOwner(ownerId, target.ownershipSessionId);
    let response: Record<string, unknown>;
    try {
      response = object(
        await supervisor.request(method, {
          ...queueOwnerParams,
          profile: runtimeProfile(target.profile),
          ...(bindWindow ? { oria_queue_window: queueWindowId(ownerId) } : {}),
          ...params,
        })
      );
    } catch (error) {
      const data = error instanceof OriaCoreJsonRpcError ? object(error.data) : {};
      if (
        error instanceof OriaCoreJsonRpcError &&
        error.code === 4409 &&
        data.kind === 'turn_queue_revision_conflict'
      ) {
        const queue = assertTurnQueueOwner(turnQueueSnapshot(data.queue), target);
        throw new OriaCoreTurnQueueConflictError(error.message, queue);
      }
      throw error;
    }
    return assertTurnQueueOwner(turnQueueSnapshot(response.queue), target);
  };

  const requestGoalCommand = async <T>(
    ownerId: number,
    sessionId: string,
    arg: string,
    parse: (
      value: unknown,
      expectedLiveSessionId: string,
      publicSessionId: string,
      sessionAliases: readonly string[]
    ) => T
  ) => {
    requireOwner(ownerId, sessionId);
    const target = ownedDurableSessionTarget(ownerId, sessionId);
    const liveId = liveSessionId(sessionId);
    const sessionParams = { session_id: liveId, ...liveSessionProfileParams(sessionId) };
    let response = object(
      await supervisor.request('command.dispatch', { ...sessionParams, name: 'goal', arg })
    );
    if (
      !('goal' in response) &&
      ((response.type === 'exec' && typeof response.output === 'string') ||
        (response.type === 'send' && typeof response.message === 'string'))
    ) {
      // Canonical command receipts omit goal state even when a goal is active.
      // Read the authoritative snapshot rather than inferring absence from text.
      const control = object(
        object(await supervisor.request('session.control.read', sessionParams)).control
      );
      if (!('goal' in control)) throw new Error('Oria returned a malformed goal snapshot');
      const goal = object(control.goal);
      response = {
        ...response,
        goal: control.goal === null ? null : { ...goal, session_id: liveId, objective: goal.title },
      };
    }
    return parse(response, liveId, sessionId, [target.storedSessionId, liveSessionId(sessionId)]);
  };

  return {
    async getGoalStatus(ownerId, input) {
      return requestGoalCommand(ownerId, input.sessionId, '', goalCommandReceipt);
    },
    async setGoal(ownerId, input) {
      const objective = input.objective.trim();
      if (!objective) throw new Error('Oria goal objective is required');
      return requestGoalCommand(ownerId, input.sessionId, objective, goalSetReceipt);
    },
    async draftGoal(ownerId, input) {
      const objective = input.objective.trim();
      if (!objective) throw new Error('Oria goal objective is required');
      return requestGoalCommand(ownerId, input.sessionId, `draft ${objective}`, goalSetReceipt);
    },
    async pauseGoal(ownerId, input) {
      return requestGoalCommand(ownerId, input.sessionId, 'pause', goalCommandReceipt);
    },
    async resumeGoal(ownerId, input) {
      return requestGoalCommand(ownerId, input.sessionId, 'resume', goalCommandReceipt);
    },
    async clearGoal(ownerId, input) {
      return requestGoalCommand(ownerId, input.sessionId, 'clear', goalCommandReceipt);
    },
    async getPermissionMode(ownerId, input) {
      requireOwner(ownerId, input.sessionId);
      return permissionModeState(
        await supervisor.request('session.mode.get', {
          session_id: liveSessionId(input.sessionId),
          ...liveSessionProfileParams(input.sessionId),
        })
      );
    },
    async setPermissionMode(ownerId, input) {
      requireOwner(ownerId, input.sessionId);
      return permissionModeState(
        await supervisor.request('session.mode.set', {
          session_id: liveSessionId(input.sessionId),
          mode_id: input.modeId,
          ...(input.executionPolicy ? { execution_policy: input.executionPolicy } : {}),
          ...(input.botLease && {
            bot_submission_id: input.botSubmissionId,
            bot_permission_lease:
              input.botLease.mode === 'ttl'
                ? { mode: 'ttl', expires_at: input.botLease.expiresAt }
                : { mode: 'until-task-end' },
          }),
          ...liveSessionProfileParams(input.sessionId),
        })
      );
    },
    async listTurnQueue(ownerId, sessionId) {
      return requestTurnQueue(ownerId, sessionId, 'session.queue.list');
    },
    async enqueueTurn(ownerId, input) {
      if (ownerId > 0 && isScopedRpeTurn(input.text))
        throw new Error('Send a scoped JSON request as a separate turn.');
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.enqueue', {
        text: input.text,
        idempotency_key: input.idempotencyKey,
        // The canonical desktop queue is the Workbench composer. Carry only intent,
        // never a mutable launch spec, workspace or memory snapshot.
        ...(input.engineeringStrictMode
          ? { oria_queue_context: 'engineering' }
          : desktopQueueContext
            ? { oria_queue_context: 'workbench' }
            : {}),
        ...(input.dispatchWhenIdle ? { dispatch_when_idle: true } : {}),
        expected_revision: input.expectedRevision,
      });
    },
    async editQueuedTurn(ownerId, input) {
      if (ownerId > 0 && isScopedRpeTurn(input.text))
        throw new Error('Send a scoped JSON request as a separate turn.');
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.edit', {
        queue_item_id: input.queueItemId,
        text: input.text,
        expected_revision: input.expectedRevision,
      });
    },
    async moveQueuedTurn(ownerId, input) {
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.move', {
        queue_item_id: input.queueItemId,
        direction: input.direction,
        expected_revision: input.expectedRevision,
      });
    },
    async removeQueuedTurn(ownerId, input) {
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.remove', {
        queue_item_id: input.queueItemId,
        expected_revision: input.expectedRevision,
      });
    },
    async sendQueuedTurnNow(ownerId, input) {
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.send_now', {
        queue_item_id: input.queueItemId,
        expected_revision: input.expectedRevision,
      });
    },
    async pauseTurnQueue(ownerId, input) {
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.pause', {
        expected_revision: input.expectedRevision,
      });
    },
    async resumeTurnQueue(ownerId, input) {
      return requestTurnQueue(ownerId, input.sessionId, 'session.queue.resume', {
        expected_revision: input.expectedRevision,
      });
    },
  };
}
