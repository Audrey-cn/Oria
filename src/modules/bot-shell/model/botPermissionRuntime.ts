import {
  completeBotTaskLeaseIfActive,
  getBotPermissionPolicy,
  markBotTaskLeaseInUse,
  subscribeBotPermissionPolicies,
} from './botPermissionPolicy';

type PermissionBridge = Pick<ElectronAPI['oriaCoreRuntime'], 'setPermissionMode'>;

type LeaseTarget = { engine: 'core' | 'cli'; botKey: string; id: string };
const LEASE_TARGETS_KEY = 'oria:bot-lease-targets:v1';

function readLeaseTargets(): LeaseTarget[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(LEASE_TARGETS_KEY) ?? '[]');
    return Array.isArray(stored)
      ? stored.filter(
          (entry) =>
            (entry?.engine === 'core' || entry?.engine === 'cli') &&
            typeof entry.botKey === 'string' &&
            typeof entry.id === 'string'
        )
      : [];
  } catch {
    return [];
  }
}

function writeLeaseTargets(targets: LeaseTarget[]) {
  try {
    if (targets.length) sessionStorage.setItem(LEASE_TARGETS_KEY, JSON.stringify(targets));
    else sessionStorage.removeItem(LEASE_TARGETS_KEY);
  } catch {
    // A closed renderer still has the authority-side deadline and turn fence.
  }
}

export function trackBotLeaseTarget(target: LeaseTarget) {
  const targets = readLeaseTargets();
  if (!targets.some(({ engine, id }) => engine === target.engine && id === target.id))
    writeLeaseTargets([...targets, target]);
}

export function forgetBotLeaseTarget(engine: LeaseTarget['engine'], id: string) {
  writeLeaseTargets(
    readLeaseTargets().filter((target) => target.engine !== engine || target.id !== id)
  );
}

function baseMode(posture: ReturnType<typeof getBotPermissionPolicy>['posture']) {
  return posture === 'supervised'
    ? ({ modeId: 'default', executionPolicy: 'strict' } as const)
    : ({ modeId: 'dont_ask', executionPolicy: 'trusted' } as const);
}

async function recoverInterruptedLeaseTargets() {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI;
  const runtime = api?.oriaCoreRuntime ?? api?.oriaCore;
  for (const target of readLeaseTargets()) {
    try {
      if (target.engine === 'cli') {
        if (!api?.cliAgentBot) continue;
        await api.cliAgentBot.cancel(target.id);
      } else {
        if (!runtime?.setPermissionMode) continue;
        const input = {
          sessionId: target.id,
          ...baseMode(getBotPermissionPolicy(target.botKey).posture),
        };
        try {
          await runtime.setPermissionMode(input);
        } catch (cause) {
          if (
            !runtime.activateSession ||
            !/permission_denied|not_found|does not own/i.test(String(cause))
          )
            throw cause;
          await runtime.activateSession(target.id);
          await runtime.setPermissionMode(input);
        }
      }
      forgetBotLeaseTarget(target.engine, target.id);
    } catch (cause) {
      console.warn('Could not restore Bot permissions after renderer reload', cause);
    }
  }
}

export const botLeaseRecovery = recoverInterruptedLeaseTargets();

interface SessionBinding {
  botKey: string;
  sessionId: string;
  submissionId: string;
  bridge: PermissionBridge;
  active: boolean;
  applied?: string;
  pending?: Promise<void>;
}

// Only the current turn for a Bot may receive its temporary access.
const sessions = new Map<string, SessionBinding>();

function syncSession(binding: SessionBinding) {
  if (binding.pending) return binding.pending;
  binding.pending = Promise.resolve().then(async () => {
    try {
      while (sessions.get(binding.botKey) === binding) {
        const { lease, posture } = getBotPermissionPolicy(binding.botKey);
        const input = {
          sessionId: binding.sessionId,
          ...baseMode(posture),
          ...(binding.active &&
            lease && { botLease: lease, botSubmissionId: binding.submissionId }),
        };
        const desired = JSON.stringify(input);
        if (binding.applied === desired) {
          if (!binding.active) sessions.delete(binding.botKey);
          return;
        }
        if (input.botLease) {
          markBotTaskLeaseInUse(binding.botKey);
          trackBotLeaseTarget({ engine: 'core', botKey: binding.botKey, id: binding.sessionId });
        }
        try {
          await binding.bridge.setPermissionMode(input);
        } catch (cause) {
          if (!input.botLease || !/bot_permission_lease|invalid_params/i.test(String(cause)))
            throw cause;
          const { botLease: _lease, botSubmissionId: _sub, ...baseInput } = input;
          await binding.bridge.setPermissionMode(baseInput);
        }
        if (!input.botLease) forgetBotLeaseTarget('core', binding.sessionId);
        binding.applied = desired;
      }
    } finally {
      binding.pending = undefined;
    }
  });
  return binding.pending;
}

function syncInBackground(binding: SessionBinding) {
  void syncSession(binding).catch((error: unknown) => {
    console.warn('Could not synchronize Bot permissions', error);
  });
}

subscribeBotPermissionPolicies(() => {
  for (const binding of sessions.values()) syncInBackground(binding);
});

export async function bindBotPermissionSession(
  botKey: string,
  sessionId: string,
  bridge: PermissionBridge | undefined,
  submissionId: string
) {
  await botLeaseRecovery;
  if (!bridge?.setPermissionMode) {
    if (getBotPermissionPolicy(botKey).lease)
      throw new Error('This Oria Core runtime does not support temporary Bot permissions.');
    return;
  }
  let binding = sessions.get(botKey);
  if (binding && binding.sessionId !== sessionId) {
    binding.active = false;
    await syncSession(binding);
  }
  binding = sessions.get(botKey);
  if (binding?.sessionId !== sessionId || binding.bridge !== bridge) {
    binding = { botKey, sessionId, submissionId, bridge, active: true };
    sessions.set(botKey, binding);
  } else {
    binding.active = true;
    binding.submissionId = submissionId;
  }
  // Reapply on submission, including after another surface has edited the session mode.
  binding.applied = undefined;
  await syncSession(binding);
}

export function completeBotPermissionSession(sessionId: string, submissionId?: string) {
  for (const binding of sessions.values()) {
    if (
      binding.sessionId !== sessionId ||
      !binding.active ||
      (submissionId && binding.submissionId !== submissionId)
    )
      continue;
    binding.active = false;
    completeBotTaskLeaseIfActive(binding.botKey);
    syncInBackground(binding);
  }
}

export function forgetBotPermissionSession(sessionId?: string) {
  for (const [key, binding] of sessions) {
    if (sessionId && binding.sessionId !== sessionId) continue;
    sessions.delete(key);
    forgetBotLeaseTarget('core', binding.sessionId);
    if (binding.active) completeBotTaskLeaseIfActive(key);
  }
}
