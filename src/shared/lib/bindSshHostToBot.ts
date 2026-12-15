/**
 * Bind a Settings-registry SSH host to one Bot's terminal. Writes the same
 * `terminal.ssh_*` keys as the Bot's companion-device modal, through the same
 * workspace-config and terminal-backend IPC, so both entry points agree.
 * The host alias stays the identity (~/.ssh/config remains the source of truth);
 * a key path is written only when the registry entry carries one.
 */

export interface BotHostTarget {
  /** ssh_config alias, hostname or IP used as `terminal.ssh_host`. */
  alias: string;
  /** Friendly name shown to the user; stored as the device alias. */
  label: string;
  user: string;
  port: number;
  keyPath?: string;
}

export type BindSshHostResult =
  { ok: true } | { ok: false; reason: 'unavailable' | 'host-key' | 'save' | 'route' };

const DETACHED_PROFILES_KEY = 'oria.bot-companion-detached.v1';
const BOT_COMPANION_CHANGED_EVENT = 'oria:bot-companion-changed';
const DEFAULT_COMPANION_CHANGED_EVENT = 'oria:default-companion-changed';

function isDefaultProfile(profile: string | null) {
  return (profile?.toLowerCase() ?? 'default') === 'default';
}

function clearDetached(profile: string) {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(DETACHED_PROFILES_KEY) ?? '[]');
    if (!Array.isArray(stored)) return;
    const next = stored.filter((v) => typeof v === 'string' && v !== profile.toLowerCase());
    if (next.length !== stored.length)
      window.localStorage.setItem(DETACHED_PROFILES_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: the explicit own binding still wins over inheritance */
  }
}

export async function bindSshHostToBot(
  profile: string | null,
  target: BotHostTarget
): Promise<BindSshHostResult> {
  const api = window.electronAPI?.oriaCoreRuntime;
  const alias = target.alias.trim();
  if (!api?.saveWorkspaceConfig || !api.selectTerminalBackend || !alias)
    return { ok: false, reason: 'unavailable' };
  const scope = isDefaultProfile(profile) ? null : profile;
  try {
    const terminal = await api.getTerminalBackends?.({ profile: scope });
    if (terminal && !terminal.backends.some((b) => b.name === 'ssh'))
      return { ok: false, reason: 'unavailable' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  // An unknown host key must be confirmed first (Settings "Test connection"),
  // otherwise the Bot's batch-mode SSH would fail on its first command.
  try {
    const probe = await window.electronAPI?.ssh?.test?.({
      name: alias,
      host: alias,
      port: target.port,
      username: target.user,
      authMethod: 'agent',
    });
    if (probe && !probe.ok && probe.errorClass === 'host-key-unknown')
      return { ok: false, reason: 'host-key' };
  } catch {
    /* auth or reachability problems surface when the Bot runs a command */
  }
  let previousHost = '';
  try {
    previousHost = (await api.getWorkspaceConfig?.({ profile: scope }))?.values?.sshHost ?? '';
  } catch {
    /* treat as a different host */
  }
  const label = target.label.trim();
  try {
    const saved = await api.saveWorkspaceConfig({
      profile: scope,
      patch: {
        sshHost: alias,
        sshUser: target.user.trim(),
        sshPort: target.port,
        sshKey: target.keyPath?.trim() ?? '',
        deviceAlias: label && label !== alias ? label : '',
        ...(previousHost.toLowerCase() === alias.toLowerCase() ? {} : { remoteVncPort: 5900 }),
      },
    });
    if (!saved?.ok) return { ok: false, reason: 'save' };
  } catch {
    return { ok: false, reason: 'save' };
  }
  if (scope) clearDetached(scope);
  let routed = false;
  try {
    const selected = await api.selectTerminalBackend({ profile: scope, backend: 'ssh' });
    routed = !!selected?.ok && selected.backend === 'ssh';
  } catch {
    routed = false;
  }
  // Drops the Bot environment card's cached view of this binding, then notifies live readers.
  window.dispatchEvent(new CustomEvent('oria:bot-companion-rebound', { detail: scope }));
  if (scope) {
    window.dispatchEvent(new CustomEvent(BOT_COMPANION_CHANGED_EVENT, { detail: scope }));
  } else {
    window.dispatchEvent(new Event(DEFAULT_COMPANION_CHANGED_EVENT));
  }
  return routed ? { ok: true } : { ok: false, reason: 'route' };
}
