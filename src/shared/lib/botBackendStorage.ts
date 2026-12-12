export type BotExecutionEngine = 'oriaCore' | 'codex-cli' | 'claude-code';
export type CliBotPermissionMode = 'read-only' | 'workspace-write';

export interface BotBackendConfig {
  engine: BotExecutionEngine;
  cwd?: string;
  permissionMode?: CliBotPermissionMode;
  engineeringStrictMode?: boolean;
}

const STORAGE_KEY = 'new-cc-bot-backend:v1';

function normalizeKey(profile: string | null | undefined): string {
  const trimmed = (profile ?? '').trim().toLowerCase();
  return trimmed || 'default';
}

function readAll(): Record<string, BotBackendConfig> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, BotBackendConfig>;
  } catch {
    return {};
  }
}

function writeAll(map: Record<string, BotBackendConfig>): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function readBotBackendConfig(profile: string | null | undefined): BotBackendConfig {
  const entry = readAll()[normalizeKey(profile)];
  const harness = entry?.engineeringStrictMode === true ? { engineeringStrictMode: true } : {};
  if (!entry || (entry.engine !== 'codex-cli' && entry.engine !== 'claude-code')) {
    return { engine: 'oriaCore', ...harness };
  }
  return {
    engine: entry.engine,
    cwd: typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd.trim() : undefined,
    permissionMode: entry.permissionMode === 'read-only' ? 'read-only' : 'workspace-write',
    ...harness,
  };
}

export function writeBotBackendConfig(
  profile: string | null | undefined,
  config: BotBackendConfig
): boolean {
  const map = readAll();
  const key = normalizeKey(profile);
  const harness = config.engineeringStrictMode === true ? { engineeringStrictMode: true } : {};
  if (config.engine === 'oriaCore') {
    if (config.engineeringStrictMode === true) map[key] = { engine: 'oriaCore', ...harness };
    else delete map[key];
  } else {
    map[key] = {
      engine: config.engine,
      cwd: config.cwd?.trim() || undefined,
      permissionMode: config.permissionMode === 'read-only' ? 'read-only' : 'workspace-write',
      ...harness,
    };
  }
  return writeAll(map);
}

/** Only durable direct Bots use their configured CLI backend. */
export function isCliBackedDirectCard(card: {
  kind: string;
  sessionId?: string | null;
  profile: string | null;
}): boolean {
  return (
    card.kind === 'direct' &&
    !card.sessionId &&
    readBotBackendConfig(card.profile).engine !== 'oriaCore'
  );
}

export function migrateBotBackendProfile(fromProfile: string, toProfile: string): void {
  const fromKey = normalizeKey(fromProfile);
  const toKey = normalizeKey(toProfile);
  if (fromKey === toKey) return;
  const map = readAll();
  if (!(fromKey in map)) return;
  map[toKey] = map[fromKey];
  delete map[fromKey];
  writeAll(map);
}

export function removeBotBackendProfile(profile: string): void {
  const key = normalizeKey(profile);
  const map = readAll();
  if (!(key in map)) return;
  delete map[key];
  writeAll(map);
}

export function resetBotBackendStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}
