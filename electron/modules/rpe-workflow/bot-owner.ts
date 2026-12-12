import { createHash } from 'node:crypto';
import type { BotTaskRpeSession } from '../bot-task-ledger/types';

let nextId = -2_000_000;
interface Registration {
  identity: string;
  profile: string;
  /** Only the user's task may express workflow intent. Recovery context is for execution. */
  readonly prompt: string;
  sessionId: string;
  workspace: string | null;
  bindWorkspace(workspace: string): void;
}
const registrations = new Map<number, Registration>();

/** The ledger mints the task id. The runtime supplies the actual profile and session. */
export function botRpeIdentity(
  taskId: string,
  session: Pick<BotTaskRpeSession, 'profile' | 'sessionId'>
): string {
  const key = JSON.stringify([taskId, session.profile, session.sessionId]);
  return 'bot-task:' + createHash('sha256').update(key).digest('hex');
}

export function allocateBotOwnerId(): number {
  return nextId--;
}

export function registerBotRpeOwner(
  ownerId: number,
  taskId: string,
  session: Pick<BotTaskRpeSession, 'profile' | 'sessionId'> & { cwd: string | null },
  onBound: (session: BotTaskRpeSession) => void,
  prompt?: string
) {
  if (!Number.isSafeInteger(ownerId) || ownerId >= 0 || registrations.has(ownerId))
    throw new Error('Invalid or duplicate background RPE owner.');
  const registration: Registration = {
    identity: botRpeIdentity(taskId, session),
    profile: session.profile ?? 'default',
    prompt: typeof prompt === 'string' ? prompt : '',
    sessionId: session.sessionId,
    workspace: session.cwd,
    bindWorkspace(workspace) {
      if (registration.workspace !== null && registration.workspace !== workspace)
        throw new Error('Background RPE workspace changed.');
      // Projectless sessions disclose the effective cwd only to the main runtime.
      registration.workspace = workspace;
      onBound({
        sessionId: session.sessionId,
        profile: session.profile,
        workspace,
        operationHints: [],
      });
    },
  };
  registrations.set(ownerId, registration);
  return () => {
    if (registrations.get(ownerId) === registration) registrations.delete(ownerId);
  };
}

export function botRpeOwner(ownerId: number) {
  return registrations.get(ownerId);
}

// Refresh the Bot receipt after a foreground decision, even after the executor closed.
const claimListeners = new Set<(taskId: string) => void>();
export function onBotClaimChanged(listener: (taskId: string) => void) {
  claimListeners.add(listener);
  return () => claimListeners.delete(listener);
}
export function notifyBotClaimChanged(taskId: string) {
  for (const listener of claimListeners) listener(taskId);
}
