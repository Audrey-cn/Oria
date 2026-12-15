import type { BotTaskExecutionTarget } from './types';

/** The slice of the engine service needed to learn where a Bot's terminal runs. */
export interface ExecutionTargetSource {
  getTerminalBackends(
    ownerId: number,
    input: { profile: string | null }
  ): Promise<{ active: string }>;
  getOriaCoreWorkspaceConfig(
    ownerId: number,
    input: { profile: string | null }
  ): Promise<{ values: { sshHost?: string | null; deviceAlias?: string | null } }>;
}

const OWNER_ID = 0;

const looksLikeAddress = (value: string) => /^[\d.]+$/.test(value) || value.includes(':');

/** Alias only: the friendly device alias, else an ssh_config-style alias; never an address. */
function aliasOf(values: { sshHost?: string | null; deviceAlias?: string | null }) {
  const device = values.deviceAlias?.trim();
  if (device) return device;
  const host = values.sshHost?.trim();
  return host && !host.includes('@') && !looksLikeAddress(host) ? host : undefined;
}

/**
 * Read the Bot's current terminal backend when a task starts. CLI backends run
 * on this Mac. Returns undefined when it cannot be read; the task then simply
 * carries no target.
 */
export async function resolveBotExecutionTarget(
  source: ExecutionTargetSource | undefined,
  task: { botId: string; backend: string }
): Promise<BotTaskExecutionTarget | undefined> {
  if (task.backend !== 'oriaCore') return { backend: 'local' };
  if (!source) return undefined;
  const slug = task.botId.replace(/^bot:/, '') || 'default';
  const profile = slug === 'default' ? null : slug;
  const { active } = await source.getTerminalBackends(OWNER_ID, { profile });
  const backend = active.trim().toLowerCase();
  if (backend !== 'ssh') return { backend };
  let alias = aliasOf((await source.getOriaCoreWorkspaceConfig(OWNER_ID, { profile })).values);
  if (!alias && profile !== null) {
    alias = aliasOf(
      (await source.getOriaCoreWorkspaceConfig(OWNER_ID, { profile: null }).catch(() => undefined))
        ?.values ?? {}
    );
  }
  return { backend, ...(alias ? { hostAlias: alias } : {}) };
}
