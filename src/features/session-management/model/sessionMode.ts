import type { AgentMode } from '../../../entities/session';

export const VALID_SESSION_MODES = ['auto', 'plan', 'act'] as const;

export function normalizeSessionMode(mode: unknown): AgentMode {
  return typeof mode === 'string' && VALID_SESSION_MODES.includes(mode as AgentMode)
    ? (mode as AgentMode)
    : 'auto';
}
