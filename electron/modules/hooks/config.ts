/**
 * Pure parsing/validation + matching for hook config. No I/O.
 */

import { HOOK_EVENTS, type HookConfig, type HookDefinition, type HookEvent } from './types';

function sanitizeDefinition(raw: unknown): HookDefinition | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const command = typeof record.command === 'string' ? record.command.trim() : '';
  if (!command) return null;
  const def: HookDefinition = { command };
  if (typeof record.matcher === 'string' && record.matcher.trim()) {
    def.matcher = record.matcher.trim();
  }
  if (typeof record.timeoutMs === 'number' && record.timeoutMs > 0) {
    def.timeoutMs = record.timeoutMs;
  }
  return def;
}

/**
 * Validate a raw (parsed-JSON) hook config into a clean {@link HookConfig}. Unknown
 * events and malformed entries are dropped rather than throwing.
 */
export function parseHookConfig(raw: unknown): HookConfig {
  const config: HookConfig = {};
  if (!raw || typeof raw !== 'object') return config;
  const record = raw as Record<string, unknown>;
  for (const event of HOOK_EVENTS) {
    const entries = record[event];
    if (!Array.isArray(entries)) continue;
    const defs = entries.map(sanitizeDefinition).filter((d): d is HookDefinition => d !== null);
    if (defs.length > 0) config[event] = defs;
  }
  return config;
}

/** Safe regex test — an invalid matcher pattern never matches (and never throws). */
function matcherMatches(matcher: string | undefined, toolName: string | undefined): boolean {
  if (!matcher) return true; // no matcher = matches all
  if (!toolName) return false;
  try {
    return new RegExp(matcher).test(toolName);
  } catch {
    return false;
  }
}

/**
 * The hooks that fire for an event. For tool events the `matcher` is tested against
 * `toolName`; `UserPromptSubmit` ignores the matcher and returns all its hooks.
 */
export function matchHooks(
  config: HookConfig,
  event: HookEvent,
  toolName?: string
): HookDefinition[] {
  const defs = config[event] ?? [];
  if (event === 'UserPromptSubmit') return defs;
  return defs.filter((def) => matcherMatches(def.matcher, toolName));
}

export function hasAnyHooks(config: HookConfig): boolean {
  return HOOK_EVENTS.some((event) => (config[event]?.length ?? 0) > 0);
}
