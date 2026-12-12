import {
  readBotBackendConfig as readBackend,
  writeBotBackendConfig as writeBackend,
  removeBotBackendProfile as removeBackend,
  type BotBackendConfig as SharedBackendConfig,
} from '../../../shared/lib/botBackendStorage';
export { isCliBackedDirectCard } from '../../../shared/lib/botBackendStorage';
export type {
  BotExecutionEngine,
  CliBotPermissionMode,
} from '../../../shared/lib/botBackendStorage';

export type CliPermissionPosture = 'standard' | 'autonomous';
export type BotBackendConfig = SharedBackendConfig & { permissionPosture?: CliPermissionPosture };
const KEY = 'new-cc-bot-cli-permission-postures:v1';
const keyFor = (profile: string | null | undefined) => profile?.trim().toLowerCase() || 'default';

function postures(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Keep the shared backend schema compatible; Bot-only approval posture is separate. */
export function readBotBackendConfig(profile: string | null | undefined): BotBackendConfig {
  const backend = readBackend(profile);
  return backend.engine !== 'oriaCore' && postures()[keyFor(profile)] === 'autonomous'
    ? { ...backend, permissionPosture: 'autonomous' }
    : backend;
}

export function writeBotBackendConfig(
  profile: string | null | undefined,
  config: BotBackendConfig
): boolean {
  if (!writeBackend(profile, config)) return false;
  try {
    const map = postures();
    const key = keyFor(profile);
    if (config.engine !== 'oriaCore' && config.permissionPosture === 'autonomous')
      map[key] = 'autonomous';
    else delete map[key];
    window.localStorage.setItem(KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

export function removeBotBackendProfile(profile: string): void {
  removeBackend(profile);
  try {
    const map = postures();
    delete map[keyFor(profile)];
    window.localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* Storage may be unavailable. */
  }
}
