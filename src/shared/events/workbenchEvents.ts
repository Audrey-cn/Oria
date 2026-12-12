/** Session-scoped, user initiated bridges between workbench surfaces. */
export const COMPOSER_DIAGNOSTIC_EVENT = 'oria:workbench-composer-diagnostic';
export const TERMINAL_COMMAND_EVENT = 'oria:workbench-terminal-command';

export interface ComposerDiagnosticDetail {
  sessionId: string;
  summary: string;
  attachmentPaths?: string[];
}

export interface TerminalCommandDetail {
  requestId: string;
  sessionId: string;
  command: string;
  language?: string;
}

export type TerminalCommandInput = Omit<TerminalCommandDetail, 'requestId'>;
const pendingCommands = new Map<string, TerminalCommandDetail>();
let nextCommandId = 0;

export function isTerminalCommandForSession(
  detail: unknown,
  sessionId: string
): detail is TerminalCommandDetail {
  if (!detail || typeof detail !== 'object' || !sessionId) return false;
  const candidate = detail as Partial<TerminalCommandDetail>;
  return (
    candidate.sessionId === sessionId &&
    typeof candidate.requestId === 'string' &&
    Boolean(candidate.requestId) &&
    typeof candidate.command === 'string' &&
    Boolean(candidate.command.trim())
  );
}

export function dispatchComposerDiagnostic(detail: ComposerDiagnosticDetail): boolean {
  if (typeof window === 'undefined' || !detail.sessionId.trim() || !detail.summary.trim())
    return false;
  window.dispatchEvent(
    new CustomEvent<ComposerDiagnosticDetail>(COMPOSER_DIAGNOSTIC_EVENT, { detail })
  );
  return true;
}

/** Queue until the terminal mounts. This bridge never writes to a PTY. */
export function dispatchTerminalCommand(input: TerminalCommandInput): boolean {
  if (typeof window === 'undefined' || !input.sessionId.trim() || !input.command.trim())
    return false;
  const detail: TerminalCommandDetail = {
    ...input,
    requestId: `terminal-command-${++nextCommandId}`,
  };
  pendingCommands.set(detail.sessionId, detail);
  window.dispatchEvent(new CustomEvent<TerminalCommandDetail>(TERMINAL_COMMAND_EVENT, { detail }));
  return true;
}

export function consumePendingTerminalCommand(sessionId: string): TerminalCommandDetail | null {
  const detail = pendingCommands.get(sessionId) ?? null;
  pendingCommands.delete(sessionId);
  return detail;
}

/** Drop a request that the shell rejects because its session is no longer active. */
export function discardPendingTerminalCommand(sessionId: string): void {
  pendingCommands.delete(sessionId);
}
